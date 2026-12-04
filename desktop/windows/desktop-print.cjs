const tags = new Set('html head title style body table colgroup col thead tbody tr th td'.split(' '))
const attributes = new Set(['lang', 'class', 'scope', 'colspan', 'data-testid'])
function escape(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}
function serialize(node, depth = 0) {
  if (typeof node === 'string') return escape(node)
  if (!Array.isArray(node) || depth > 12) throw new Error('Invalid print node')
  const [tag, attrs, children] = node
  if (tag === 'meta') return '' // The host supplies charset and policy.
  if (!tags.has(tag) || !Array.isArray(attrs) || !Array.isArray(children)) throw new Error('Invalid print element')
  const props = attrs.map(([key, value]) => {
    if (!attributes.has(key)) throw new Error('Invalid print attribute')
    return ' ' + key + '="' + escape(value) + '"'
  }).join('')
  if (tag === 'style') {
    // HTML treats style as raw text. Check the combined string so split end tags cannot escape it.
    if (!children.every(child => typeof child === 'string')) throw new Error('Invalid print stylesheet')
    const css = children.join('')
    if (/<\/style/i.test(css)) throw new Error('Invalid print stylesheet')
    return '<style' + props + '>' + css + '</style>'
  }
  if (tag === 'col') return '<col' + props + '>'
  const content = children.map(child => serialize(child, depth + 1)).join('')
  return '<' + tag + props + '>' + content + '</' + tag + '>'
}

// Only the owned app main frame can invoke this handler. Never reuse its profile or preload.
function createPrinter(parent, BrowserWindow) {
  let busy = false
  return async tree => {
    if (busy || tree?.[0] !== 'html' || Buffer.byteLength(JSON.stringify(tree)) > 4 * 1024 * 1024) throw new Error('Print unavailable')
    const html = serialize(tree)
    const policy = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
    const meta = '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + policy + '">'
    const source = '<!doctype html>' + meta + html
    const window = new BrowserWindow({
      parent, show: false,
      webPreferences: { partition: 'points-print', sandbox: true, contextIsolation: true,
        nodeIntegration: false, javascript: false, devTools: false, webSecurity: true },
    })
    busy = true
    try {
      const contents = window.webContents
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
        contents.on(event, e => e.preventDefault())
      }
      contents.session.setPermissionRequestHandler((_, __, decide) => decide(false))
      contents.session.setPermissionCheckHandler(() => false)
      contents.session.webRequest.onBeforeRequest((details, reply) => reply({ cancel: !details.url.startsWith('data:') }))
      await window.loadURL('data:text/html;charset=utf-8;base64,' + Buffer.from(source).toString('base64'))
      await new Promise((resolve, reject) => {
        window.once('closed', resolve)
        contents.once('render-process-gone', () => reject(new Error('Print renderer stopped')))
        contents.print({ silent: false, printBackground: true }, (ok, reason) => {
          if (ok || /cancel/i.test(reason)) resolve()
          else reject(new Error('Print failed'))
        })
      })
    } finally {
      if (!window.isDestroyed()) window.destroy()
      busy = false
    }
  }
}
module.exports = { createPrinter }
