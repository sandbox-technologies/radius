/* global require, process, setTimeout, clearTimeout, performance */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron test fixture. */
const assert = require('node:assert/strict')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { app, BrowserWindow } = require('electron')
const dir = process.env.RADIUS_ACTIVE_IDENTITY_RUN_DIR
app.setPath('userData', join(dir, 'profile'))
app.commandLine.appendSwitch('use-mock-keychain')
app.on('window-all-closed', () => {})
const result = { cases: [], versions: process.versions, hiddenWindowsOnly: true }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function run(count) {
  const window = new BrowserWindow({ show: false,
    browserTabSessionWindow: { version: 3, groups: [], activeTabId: count ? 'tab-0' : null,
      tabs: Array.from({ length: count }, (_, i) => ({ id: 'tab-' + i,
        url: 'data:text/html,<title>Native identity</title><input value="retained">',
        restoreDisposition: i < 2 ? 'immediate' : 'on-demand' })) },
    browserTabSessionOptions: { maxTabs: Math.max(1, count) } })
  const other = new BrowserWindow({ show: false })
  try {
    assert.equal(window.webContents.getURL(), '')
    assert.equal(other.getActiveBrowserTabId(), null)
    // Retire restore publications before taking the reference revisions; a
    // startup title/load update is not a mutation caused by the identity read.
    await pause(50)
    const initial = window.getBrowserTabModelSnapshot()
    assert.equal(window.getActiveBrowserTabId(), initial.activeTabId)
    const reads = { full: [], identity: [] }
    let events = 0
    window.on('browser-tab-model-changed', () => events++)
    for (let i = 0; i < 120; i++) {
      // Alternate order so neither path is consistently the first warm read.
      for (const kind of i % 2 ? ['identity', 'full'] : ['full', 'identity']) {
        const at = performance.now()
        const id = kind === 'full' ? window.getBrowserTabModelSnapshot().activeTabId : window.getActiveBrowserTabId()
        reads[kind].push(performance.now() - at)
        assert.equal(id, initial.activeTabId)
      }
    }
    assert.equal(events, 0, 'identity reads must not synchronously publish')
    let current = window.getBrowserTabModelSnapshot()
    assert.equal(current.revision, initial.revision)
    assert.equal(current.layoutRevision, initial.layoutRevision)
    assert.deepEqual(current.states.map(t => t.materialized), initial.states.map(t => t.materialized))
    const selected = []
    if (count) {
      const [a, b] = current.ids
      const grouped = window.groupBrowserTabs([a, b])
      assert(grouped.id > 0)
      const layout = { slots: [{ id: 'split-slot', root: { kind: 'split', id: 'split', axis: 'horizontal', sizes: [.4, .6],
        children: [a, b].map((tabId, i) => ({ kind: 'leaf', id: 'cell-' + i, tabId })) } },
        ...current.ids.slice(2).map(tabId => ({ id: 'slot-' + tabId, root: { kind: 'leaf', id: 'cell-' + tabId, tabId } }))],
        activeSlotId: 'split-slot', focusedCellId: 'cell-0' }
      assert(window.applyBrowserTabModelTransaction({ operations: [{ type: 'setLayout', anchorWcId: a, layoutJson: JSON.stringify(layout) }] }).success)
      for (const id of [b, a, b, current.ids.at(-1), a]) {
        assert(window.selectBrowserTab({ kind: 'tab', tabId: id }).success)
        assert.equal(window.getActiveBrowserTabId(), id)
        assert.equal(window.getActiveBrowserTabId(), window.getBrowserTabModelSnapshot().activeTabId)
        assert.equal(other.getActiveBrowserTabId(), null, 'no global/other-window selection fallback')
        selected.push(id)
      }
      assert(await window.requestCloseBrowserTab(a, (_reload, reply) => reply(true)))
      current = window.getBrowserTabModelSnapshot()
      assert.equal(window.getActiveBrowserTabId(), current.activeTabId)
      assert.notEqual(window.getActiveBrowserTabId(), a)
    }
    result.cases.push({ count, reads, selected, nativeParity: true, pureReads: true, windowIsolation: true })
  } finally { window.destroy(); other.destroy() }
}
const timer = setTimeout(() => finish(Error('timeout')), 35000)
function finish(error) {
  clearTimeout(timer); result.passed = !error
  if (error) result.error = error.stack
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 2))
  app.exit(error ? 1 : 0)
}
app.whenReady().then(async () => { app.dock?.hide(); for (const count of [0, 3, 70]) await run(count) }).then(() => finish(), finish)
