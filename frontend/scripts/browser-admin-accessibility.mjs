const controls = new Set([
  'button', 'link', 'textbox', 'combobox', 'spinbutton', 'searchbox', 'DateTime', 'checkbox',
  'radio', 'radiogroup', 'switch', 'tab', 'slider', 'listbox', 'DisclosureTriangle', 'toggleButton',
])
const fields = new Set(['textbox', 'combobox', 'spinbutton', 'searchbox', 'DateTime'])

function controlNames(nodes, surface, rootRole) {
  const byId = new Map(nodes.map(node => [node.nodeId, node]))
  const pending = nodes.filter(node => !node.ignored && node.role?.value === rootRole)
  const seen = new Set()
  const errors = []
  let checked = 0
  while (pending.length) {
    const node = pending.pop()
    if (!node || seen.has(node.nodeId)) continue
    seen.add(node.nodeId)
    for (const id of node.childIds ?? []) pending.push(byId.get(id))
    const role = node.role?.value
    if (node.ignored || !controls.has(role)) continue
    checked++
    const sources = node.name?.sources?.filter(source => !source.superseded && source.value?.value) ?? []
    const placeholderOnly = fields.has(role) && sources.length > 0 &&
      sources.every(source => ['placeholder', 'title'].includes(source.attribute))
    if (!node.name?.value?.trim() || placeholderOnly) {
      errors.push(`${surface}: ${role} #${node.backendDOMNodeId} ${placeholderOnly ? 'uses only a hint' : 'has no accessible name'}`)
    }
  }
  return { surface, checked, errors }
}

async function inspectNames(page, surface, rootRole) {
  // Chromium updates the accessibility tree after mounting a teleported drawer.
  const deadline = Date.now() + 4000
  do {
    const { nodes } = await page.client.send('Accessibility.getFullAXTree', {}, page.sessionId)
    const sample = controlNames(nodes, surface, rootRole)
    if (sample.checked) return sample
    await page.evaluate('new Promise(resolve => requestAnimationFrame(resolve))')
  } while (Date.now() < deadline)
  throw new Error(`${surface}: no accessible controls found in ${rootRole}`)
}

// The caller already has the authenticated route and viewport open for its layout scan.
export async function auditAdminNames(page, view, rowSelector, { width, touch }) {
  const samples = [await inspectNames(page, 'root', 'main')]
  const tap = selector => page.tapSelector(selector, touch)
  const visible = selector => page.waitForValue(
    `!!document.querySelector(${JSON.stringify(selector)})?.getClientRects().length`, Boolean, { label: selector })
  if (['admin-users', 'admin-battle-data', 'admin-ai-review-feedback', 'admin-site-feedback'].includes(view)) {
    if (width < 768) {
      await tap('[data-testid=filter-toggle]')
      await visible('[data-testid=admin-filter-sheet]')
      samples.push(await inspectNames(page, 'filters', 'dialog'))
      for (const type of ['keyDown', 'keyUp']) {
        await page.client.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, page.sessionId)
      }
      await page.waitForValue('!document.querySelector("[data-testid=admin-filter-sheet]")', Boolean)
    }
    await tap(rowSelector)
    await visible('[data-testid=admin-detail-drawer]')
    await page.animationsSettled()
    samples.push(await inspectNames(page, 'detail', 'dialog'))
  }
  if (view === 'hof-admin') {
    for (const [tab, domain] of [[3, 'hundred'], [4, 'mark3']]) {
      await tap(`.hof-admin-tabs button:nth-child(${tab})`)
      await visible('.hof-queue-item input')
      await tap('.hof-queue-item input')
      await tap('.hof-bulk-bar .danger')
      await visible('.bulk-delete-modal textarea')
      samples.push(await inspectNames(page, domain + '-bulk', 'dialog'))
      await tap('.bulk-delete-modal .modal-actions button:not(.danger)')
    }
  }
  return samples
}
