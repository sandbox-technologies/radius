/* global require, process, setTimeout, clearTimeout, performance */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron test fixture. */
const assert = require('node:assert/strict')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { app, BrowserWindow } = require('electron')
const dir = process.env.RADIUS_SNAPSHOT_VALUES_RUN_DIR
app.setPath('userData', join(dir, 'profile'))
app.commandLine.appendSwitch('use-mock-keychain')
app.on('window-all-closed', () => {})
const result = { cases: [], versions: process.versions, hiddenWindowsOnly: true }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function wait(check, label) {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) { if (await check()) return; await pause(5) }
  throw Error('Timed out: ' + label)
}
async function run(count) {
  const window = new BrowserWindow({ show: false, webPreferences: { contentviewTag: true },
    browserTabSessionWindow: { version: 3, groups: [], activeTabId: 'tab-0',
      tabs: Array.from({ length: count }, (_, i) => ({ id: 'tab-' + i,
        url: 'data:text/html,<title>Snapshot</title><input value="retained">',
        restoreDisposition: i < 2 ? 'immediate' : 'on-demand' })) },
    browserTabSessionOptions: { maxTabs: count } })
  try {
    const emptyHost = window.webContents.getURL()
    assert.equal(emptyHost, '')
    await wait(() => window.getBrowserTabs().slice(0, 2).every(t => t.webContents && !t.loading), 'live pages')
    const ids = window.getBrowserTabModelSnapshot().ids
    const metadata = { string: 'Quotes " slash \\ newline\n 🚀 漢字', nested: { zero: 0, fraction: .125, large: 9007199254740991, nil: null, yes: true }, list: [1, 'two', { three: false }] }
    assert(window.applyBrowserTabModelTransaction({ operations: [
      { type: 'setTabMetadata', wcId: ids[0], metadata },
    ] }).success)
    const group = window.groupBrowserTabs(ids.slice(0, 2))
    assert(group.id > 0)
    assert(window.updateBrowserTabGroup(group.id, { title: 'Group " 🚀', collapsed: false, metadata: { opaque: metadata } }))
    const layout = { slots: [{ id: 'split-slot', root: { kind: 'split', id: 'split', axis: 'horizontal', sizes: [.3, .7],
      children: ids.slice(0, 2).map((tabId, i) => ({ kind: 'leaf', id: 'pane-' + i, tabId })) } },
      ...ids.slice(2).map(tabId => ({ id: 'slot-' + tabId, root: { kind: 'leaf', id: 'cell-' + tabId, tabId } }))],
      activeSlotId: 'split-slot', focusedCellId: 'pane-0' }
    assert(window.applyBrowserTabModelTransaction({ operations: [
      { type: 'setLayout', anchorWcId: ids[0], layoutJson: JSON.stringify(layout) },
    ] }).success)
    const initial = window.getBrowserTabModelSnapshot()
    assert.deepEqual(initial.states[0].metadata, metadata)
    assert.deepEqual(initial.layout, layout)
    const materialized = initial.states.filter(t => t.materialized).length
    const reads = []
    for (let i = 0; i < 120; i++) {
      const at = performance.now(), snapshot = window.getBrowserTabModelSnapshot()
      reads.push(performance.now() - at)
      assert.deepEqual(snapshot, initial, 'pure reads cannot consume revisions, materialize tabs or mutate layout')
    }
    initial.states[0].metadata.nested.fraction = 999
    initial.groups[0].title = 'mutated client copy'
    initial.layout.slots[0].root.sizes[0] = .9
    const isolated = window.getBrowserTabModelSnapshot()
    assert.deepEqual(isolated.states[0].metadata, metadata)
    assert.equal(isolated.groups[0].title, 'Group " 🚀')
    assert.deepEqual(isolated.layout, layout)
    // The renderer still consumes the existing serialized Mojo path. Compare
    // its wire-visible state with the in-process native-value snapshot.
    await window.loadURL('data:text/html,<body>Snapshot parity</body>')
    const wire = await window.webContents.executeJavaScript(`(() => {
      const s = window.webContents.getCurrentWindowSnapshot();
      return { ids: s.ids, activeTabId: s.activeTabId, layout: s.layout,
        states: s.states.map(t => ({ id: t.id, metadata: t.metadata, pinned: t.pinned, highlighted: t.highlighted, groupId: t.groupId })),
        groups: s.groups.map(g => ({ id: g.id, title: g.title, collapsed: g.collapsed, metadata: g.metadata })) };
    })()`)
    const current = window.getBrowserTabModelSnapshot()
    assert.deepEqual(wire.ids, current.ids)
    assert.equal(wire.activeTabId, current.activeTabId)
    assert.deepEqual(wire.layout, current.layout)
    assert.deepEqual(wire.states, current.states.map(t => ({ id: t.id, metadata: t.metadata, pinned: t.pinned, highlighted: t.highlighted, groupId: t.groupId })))
    assert.deepEqual(wire.groups, current.groups.map(g => ({ id: g.id, title: g.title, collapsed: g.collapsed, metadata: JSON.parse(g.metadataJson) })))
    const guest = window.getBrowserTab(ids[0]).webContents
    await guest.executeJavaScript('document.title="Fresh title after reads"')
    await wait(() => window.getBrowserTabModelSnapshot().states[0].title === 'Fresh title after reads', 'fresh page title')
    const changedMetadata = { ...metadata, nested: { ...metadata.nested, fraction: .25 } }
    assert(window.applyBrowserTabModelTransaction({ operations: [{ type: 'setTabMetadata', wcId: ids[0], metadata: changedMetadata }] }).success)
    assert.deepEqual(window.getBrowserTabModelSnapshot().states[0].metadata, changedMetadata)
    assert.equal(window.getBrowserTabModelSnapshot().states.filter(t => t.materialized).length, materialized)
    result.cases.push({ count, reads, materialized, serializedParity: true, isolatedCopies: true, freshMetadata: true })
  } finally { window.destroy() }
}
const timer = setTimeout(() => finish(Error('timeout')), 35000)
function finish(error) {
  clearTimeout(timer); result.passed = !error
  if (error) result.error = error.stack
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 2))
  app.exit(error ? 1 : 0)
}
app.whenReady().then(async () => { app.dock?.hide(); for (const count of [3, 70]) await run(count) }).then(() => finish(), finish)
