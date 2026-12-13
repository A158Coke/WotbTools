const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createPrinter } = require('./desktop-print.cjs')

test('isolated native print closes on success, cancel, close and error and can be reused', async () => {
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname,
    '../../frontend/src/styles/tokens/tournament-print.css'), 'utf8')
  assert.match(css, /"Segoe UI"/)
  let outcome, destroyed = 0
  class Window extends EventEmitter {
    constructor({ webPreferences: prefs }) {
      super()
      assert.equal(prefs.preload, undefined)
      assert.equal(prefs.sandbox, true)
      assert.equal(prefs.javascript, false)
      assert.equal(prefs.nodeIntegration, false)
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler: fn => assert.equal(fn().action, 'deny'),
        session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, webRequest: { onBeforeRequest() {} } },
        print: (options, done) => {
          assert.equal(options.silent, false)
          if (outcome === 'crash') this.webContents.emit('render-process-gone')
          else if (outcome === 'close') this.emit('closed')
          else done(outcome === 'ok', outcome)
        },
      })
    }
    async loadURL(url) {
      const html = Buffer.from(url.split(',')[1], 'base64').toString()
      assert.ok(html.includes('<style>' + css + '</style>'))
      assert.match(html, /default-src 'none'/)
      assert.match(html, /<table>&lt;script&gt;/)
    }
    isDestroyed() { return false }
    destroy() { destroyed++; this.emit('closed') }
  }
  const print = createPrinter({}, Window)
  await assert.rejects(print(['html', [], [['script', [], []]]]))
  await assert.rejects(print(['html', [['onclick', 'bad']], []]))
  await assert.rejects(print(['html', [], [['style', [], ['</St', 'Yle ><script>']]]]), /stylesheet/)
  await assert.rejects(print(['html', [], [['style', [], [['table', [], []]]]]]), /stylesheet/)
  const tree = ['html', [], [['head', [], [['style', [], [css]]]], ['table', [], ['<script>']]]]
  for (outcome of ['cancelled', 'close', 'error', 'crash', 'ok']) {
    const pending = print(tree)
    await assert.rejects(print(tree))
    if (outcome === 'error' || outcome === 'crash') await assert.rejects(pending)
    else await pending
  }
  assert.equal(destroyed, 5)
})
