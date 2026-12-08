/* global require, process, setTimeout, clearTimeout, performance */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron test fixture. */
const assert = require('node:assert/strict')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { app, BrowserWindow } = require('electron')
const dir = process.env.RADIUS_TARGET_TAB_READ_RUN_DIR
app.setPath('userData', join(dir, 'profile'))
app.commandLine.appendSwitch('use-mock-keychain')
app.on('window-all-closed', () => {})
const result = { cases: [], versions: process.versions, hiddenWindowsOnly: true,
  boundary: 'Single native getter microbenchmark; not product readiness or input-to-pixels' }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function wait(check, label) {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) { if (await check()) return; await pause(5) }
  throw Error('Timed out: ' + label)
}
function normalized(tab) {
  const { webContents, ...rest } = tab
  return { ...rest, webContentsId: webContents?.id ?? null }
}
async function run(count) {
  const window = new BrowserWindow({ show: false,
    browserTabSessionWindow: { version: 3, groups: [], activeTabId: 'tab-0',
      tabs: Array.from({ length: count }, (_, i) => ({ id: 'tab-' + i,
        url: 'data:text/html,<title>Target read</title><input value="retained">',
        restoreDisposition: i < 2 ? 'immediate' : 'on-demand' })) },
    browserTabSessionOptions: { maxTabs: count } })
  const other = new BrowserWindow({ show: false })
  try {
    await wait(() => window.getBrowserTabs().slice(0, 2).every(t => t.webContents && !t.loading), 'live pages')
    const ids = window.getBrowserTabModelSnapshot().ids
    const [a, b, c] = ids
    const metadata = { title: 'Fresh " 🚀', nested: { flag: true, value: 1 }, list: [null, 4] }
    assert(window.applyBrowserTabModelTransaction({ operations: [{ type: 'setTabMetadata', wcId: b, metadata }] }).success)
    const group = window.groupBrowserTabs([a, b]); assert(group.id > 0)
    const layout = { slots: [{ id: 'split-slot', root: { kind: 'split', id: 'split', axis: 'horizontal', sizes: [.4, .6],
      children: [a, b].map((tabId, i) => ({ kind: 'leaf', id: 'cell-' + i, tabId })) } },
      ...ids.slice(2).map(tabId => ({ id: 'slot-' + tabId, root: { kind: 'leaf', id: 'cell-' + tabId, tabId } }))],
      activeSlotId: 'split-slot', focusedCellId: 'cell-0' }
    assert(window.applyBrowserTabModelTransaction({ operations: [{ type: 'setLayout', anchorWcId: a, layoutJson: JSON.stringify(layout) }] }).success)
    assert(window.selectBrowserTab({ kind: 'tab', tabId: b }).success)
    await pause(50)
    const initial = window.getBrowserTabModelSnapshot()
    let events = 0
    window.on('browser-tab-model-changed', () => events++)
    const samples = []
    for (let i = 0; i < 160; i++) {
      const id = ids[(i * 13) % ids.length], start = performance.now()
      const tab = window.getBrowserTab(id)
      samples.push(performance.now() - start)
      assert.equal(tab.id, id)
    }
    assert.equal(events, 0, 'reading never publishes synchronously')
    assert.deepEqual(window.getBrowserTabModelSnapshot(), initial, 'reads preserve revisions, lazy state and selection')
    const parity = label => {
      const all = window.getBrowserTabs()
      for (const tab of all) {
        assert.deepEqual(normalized(window.getBrowserTab(tab.id)), normalized(tab), label + ': all fields and index')
        assert.equal(other.getBrowserTab(tab.id), null, label + ': no foreign-window fallback')
      }
      assert.equal(window.getBrowserTab(-1), null)
      assert.equal(window.getBrowserTab(2147483647), null)
      return all.length
    }
    parity('grouped split')
    assert.equal(window.getBrowserTab(a).selected, true)
    assert.equal(window.getBrowserTab(a).focused, false)
    assert.equal(window.getBrowserTab(b).selected, true)
    assert.equal(window.getBrowserTab(b).focused, true)
    const copy = window.getBrowserTab(b)
    copy.metadata.nested.value = 999
    assert.deepEqual(window.getBrowserTab(b).metadata, metadata)
    const fresh = { ...metadata, nested: { flag: false, value: 2 } }
    assert(window.applyBrowserTabModelTransaction({ operations: [{ type: 'setTabMetadata', wcId: b, metadata: fresh }] }).success)
    assert.deepEqual(window.getBrowserTab(b).metadata, fresh)
    await window.getBrowserTab(b).webContents.executeJavaScript('document.title="Latest target title"')
    await wait(() => window.getBrowserTab(b).title === 'Latest target title', 'fresh title')
    window.setBrowserTabPinned(c, true)
    assert.equal(window.getBrowserTab(c).pinned, true)
    assert.equal(window.getBrowserTab(c).index, 0)
    parity('pinned reorder')
    assert(await window.requestCloseBrowserTab(b, (_reload, reply) => reply(true)))
    assert.equal(window.getBrowserTab(b), null, 'live undo stash is not a live tab')
    assert.equal(parity('split close'), count - 1)
    assert.equal(window.getBrowserTab(window.getActiveBrowserTabId()).focused, true)
    result.cases.push({ count, samples, completeFieldParity: true, windowIsolation: true,
      freshMetadata: true, pureReads: true, pinnedIndex: true, splitClose: true })
  } finally { window.destroy(); other.destroy() }
}
const timer = setTimeout(() => finish(Error('timeout')), 50000)
function finish(error) {
  clearTimeout(timer); result.passed = !error
  if (error) result.error = error.stack
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 2))
  app.exit(error ? 1 : 0)
}
app.whenReady().then(async () => { app.dock?.hide(); for (const count of [3, 70, 210]) await run(count) }).then(() => finish(), finish)
