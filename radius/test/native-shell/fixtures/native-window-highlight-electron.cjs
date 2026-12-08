/* global require, process, setTimeout, clearTimeout, performance, __dirname */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron test fixture. */
const assert = require('node:assert/strict')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { app, BrowserWindow, session } = require('electron')
const dir = process.env.RADIUS_WINDOW_HIGHLIGHT_RUN_DIR
app.setPath('userData', join(dir, 'profile'))
app.commandLine.appendSwitch('use-mock-keychain')
app.on('window-all-closed', () => {})
const result = { cases: [], versions: process.versions, hiddenWindowsOnly: true }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function run() {
  const partition = 'persist:highlight-shared'
  const ses = session.fromPartition(partition)
  const extension = await ses.extensions.loadExtension(join(__dirname, 'window-highlight-extension'))
  const observer = new BrowserWindow({ show: false, webPreferences: { partition } })
  await observer.loadURL(`chrome-extension://${extension.id}/index.html`)
  await observer.webContents.executeJavaScript(`
    window.events = [];
    window.legacyEvents = [];
    chrome.tabs.onHighlighted.addListener(info => window.events.push(info));
    chrome.tabs.onHighlightChanged.addListener(info => window.legacyEvents.push(info));
    true
  `)
  const query = details => observer.webContents.executeJavaScript(`chrome.tabs.query(${JSON.stringify(details)})`)
  const windows = []
  try {
    for (let i = 0; i < 4; i++) {
      const window = new BrowserWindow({ show: false,
        webPreferences: { partition: i === 3 ? 'persist:highlight-isolated' : partition, contentviewTag: true },
        browserTabSessionWindow: { version: 3, groups: [], activeTabId: 'tab-0',
          tabs: Array.from({ length: i === 0 ? 4 : 70 }, (_, j) => ({ id: 'tab-' + j,
            url: `about:blank#window-${i}-tab-${j}`, restoreDisposition: j < 2 ? 'immediate' : 'on-demand' })) },
        browserTabSessionOptions: { maxTabs: 70 } })
      windows.push(window)
      await window.loadURL('data:text/html,<title>Native tab host</title>')
    }
    const target = windows[0]
    const initial = target.getBrowserTabModelSnapshot()
    const [a, b, c, d] = initial.ids
    const layout = { slots: [
      { id: 'split-slot', root: { kind: 'split', id: 'split', axis: 'horizontal', sizes: [.4, .6],
        children: [a, b].map((tabId, i) => ({ kind: 'leaf', id: 'cell-' + i, tabId })) } },
      ...[c, d].map(tabId => ({ id: 'slot-' + tabId, root: { kind: 'leaf', id: 'cell-' + tabId, tabId } }))],
      activeSlotId: 'split-slot', focusedCellId: 'cell-0' }
    assert(target.applyBrowserTabModelTransaction({ operations: [{ type: 'setLayout', anchorWcId: a, layoutJson: JSON.stringify(layout) }] }).success)
    await pause(100)
    // Full-context queries must retain other windows and exclude other profiles.
    const all = await query({})
    for (const window of windows.slice(0, 3)) {
      assert.deepEqual(all.filter(t => t.windowId === window.browserWindowId).map(t => t.id), window.getBrowserTabModelSnapshot().ids)
    }
    assert(!all.some(t => t.windowId === windows[3].browserWindowId))
    const foreign = windows.slice(1).map(w => w.getBrowserTabModelSnapshot())
    const commands = [
      ['main-single', () => target.selectBrowserTab({ kind: 'tab', tabId: c })],
      ['main-split', () => target.selectBrowserTab({ kind: 'tab', tabId: b })],
      ['renderer-adjacent', () => target.webContents.executeJavaScript("({ success: window.webContents.activateAdjacentTabSlot('next').success })")],
      ['renderer-indexed', () => target.webContents.executeJavaScript('({ success: window.webContents.activateTabSlot(0).success })')],
    ]
    for (const [name, command] of commands) {
      await observer.webContents.executeJavaScript('window.events.length = window.legacyEvents.length = 0')
      const at = performance.now()
      const reply = await command()
      const commandMs = performance.now() - at
      assert(reply.success, JSON.stringify(reply))
      let events = []
      for (let i = 0; i < 200; i++) {
        events = await observer.webContents.executeJavaScript('window.events')
        if (events.length) break
        await pause(10)
      }
      assert(events.length, name + ': missing highlight event')
      const selected = await query({ windowId: target.browserWindowId, highlighted: true })
      const expected = selected.map(t => t.id)
      assert(expected.length > 0)
      for (const event of events) {
        assert.equal(event.windowId, target.browserWindowId, name + ': foreign window event')
        assert.deepEqual(event.tabIds, expected, name + ': event/query selection mismatch')
      }
      const legacyEvents = await observer.webContents.executeJavaScript('window.legacyEvents')
      assert.deepEqual(legacyEvents, events, name + ': legacy highlight event parity')
      assert(expected.includes(target.getActiveBrowserTabId()))
      for (let i = 1; i < windows.length; i++) {
        const current = windows[i].getBrowserTabModelSnapshot()
        assert.equal(current.activeTabId, foreign[i - 1].activeTabId)
        assert.deepEqual(current.states.map(t => t.materialized), foreign[i - 1].states.map(t => t.materialized))
      }
      result.cases.push({ name, commandMs, expected, events, legacyEvents, queryParity: true, foreignWindowsUnchanged: true })
    }
    // Closing a selected split pane must not leave it in extension selection.
    assert(await target.requestCloseBrowserTab(b, (_reload, reply) => reply(true)))
    assert(!(await query({ windowId: target.browserWindowId })).some(t => t.id === b))
    const remaining = await query({ windowId: target.browserWindowId, highlighted: true })
    assert(remaining.some(t => t.id === target.getActiveBrowserTabId()))
    const closedWindowId = windows[1].browserWindowId
    windows[1].destroy()
    assert(!(await query({})).some(t => t.windowId === closedWindowId))
    result.closeParity = true
    result.profileIsolation = true
  } finally {
    for (const window of windows) if (!window.isDestroyed()) window.destroy()
    observer.destroy()
  }
}
const timer = setTimeout(() => finish(Error('timeout')), 50000)
function finish(error) {
  clearTimeout(timer); result.passed = !error
  if (error) result.error = error.stack
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 2))
  app.exit(error ? 1 : 0)
}
app.whenReady().then(async () => { app.dock?.hide(); await run() }).then(() => finish(), finish)
