/* global require, process, setTimeout, clearTimeout */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron main-process fixture is CommonJS. */
const assert = require('node:assert/strict')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { app, BrowserWindow } = require('electron')

const runDir = process.env.RADIUS_VIEWPORT_FOCUS_RUN_DIR
const { nativeActiveTabForClose } = require(join(runDir, 'close-target.cjs'))
app.setPath('userData', join(runDir, 'profile'))
app.commandLine.appendSwitch('use-mock-keychain')
// Each case owns and destroys a window; the harness owns application shutdown.
app.on('window-all-closed', () => {})
const result = { cases: [], versions: process.versions, hiddenWindowsOnly: true }
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(check, label) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) return
    await pause(10)
  }
  throw Error(`Timed out: ${label}`)
}

async function runCase(direction, closeIndex) {
  const window = new BrowserWindow({
    show: false, width: 800, height: 600,
    webPreferences: { contentviewTag: true, nodeIntegration: true, contextIsolation: false },
    browserTabSessionWindow: {
      version: 3, groups: [], activeTabId: 'left',
      tabs: ['left', 'right'].map((id) => ({
        id, url: `data:text/html,<input id="editor" value="${id}">`,
      })),
    },
    browserTabSessionOptions: { maxTabs: 2 },
  })
  const controller = window.tabs
  try {
    await window.loadURL('data:text/html,<body>Isolated split focus regression</body>')
    await waitFor(() => {
      const tabs = window.getBrowserTabs()
      return tabs.length === 2 && tabs.every((tab) => tab.webContents && !tab.loading)
    }, 'two live pages')
    const tabs = window.getBrowserTabs()
    await window.webContents.executeJavaScript(`(() => {
      window.webContents.getAll({adopt: true});
      return window.webContents.splitTabs(${tabs[0].webContentsHandleId}, ${tabs[1].webContentsHandleId}, {direction: '${direction}'});
    })()`)
    const viewports = tabs.map((tab, index) => ({
      webContentsHandleId: tab.webContentsHandleId, visible: true,
      bounds: direction === 'right'
        ? { x: index * 400, y: 40, width: 390, height: 500 }
        : { x: 0, y: 40 + index * 270, width: 790, height: 260 },
    }))
    assert.equal(controller.setViewports(viewports), true)
    window.setBrowserTabHighlighted(tabs[0].id, true)
    const stages = []
    for (let step = 0; step < 12; step++) {
      const target = tabs[step % 2 === 0 ? 1 : 0]
      let activeAtFocus = null
      target.webContents.once('focus', () => {
        activeAtFocus = nativeActiveTabForClose(window.getBrowserTabs())?.webContentsHandleId
      })
      // Exercise both explicit viewport focus and page-originated mouse input.
      if (step % 3 === 0) window.focusBrowserTabViewport(target.webContentsHandleId)
      else {
        target.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, x: 20, y: 15 })
        target.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: 20, y: 15 })
      }
      await waitFor(() => activeAtFocus !== null, 'native focus event')
      assert.equal(activeAtFocus, target.webContentsHandleId, 'selection must commit inside native focus dispatch')
      const snapshot = await window.webContents.executeJavaScript(`(() => {
        const ns = window.webContents;
        const snapshot = ns.getCurrentWindowSnapshot();
        const flatten = (node) => node.kind === 'leaf' ? [node] : node.children.flatMap(flatten);
        const layout = ns.getTabLayout();
        return { activeTabId: snapshot.activeTabId,
          focusedTabId: layout.slots.flatMap((slot) => flatten(slot.root)).find((leaf) => leaf.id === layout.focusedCellId)?.tabId };
      })()`)
      assert.equal(snapshot.activeTabId, target.webContentsHandleId)
      assert.equal(snapshot.focusedTabId, target.webContentsHandleId)
      assert.equal(await target.webContents.executeJavaScript('document.hasFocus()'), true)
      stages.push({ activeAtFocus, ...snapshot })
      assert.equal(controller.setViewports(viewports), true, 'geometry updates keep subscriptions stable')
    }
    const expected = tabs[closeIndex]
    window.focusBrowserTabViewport(expected.webContentsHandleId)
    await waitFor(() => nativeActiveTabForClose(window.getBrowserTabs())?.webContentsHandleId === expected.webContentsHandleId, 'close target')
    // Same selection policy and fork primitive as main's Cmd+W fast path.
    const selected = nativeActiveTabForClose(window.getBrowserTabs())
    const survivor = tabs[1 - closeIndex]
    const closed = window.closeBrowserTabFastIfNoBeforeUnload(selected.webContentsHandleId, {
      activateTabId: survivor.webContentsHandleId,
      causeJson: JSON.stringify({ source: 'radius', label: 'test.split-native-focus-close' }),
    })
    assert.equal(closed.closed, true)
    assert.deepEqual(window.getBrowserTabs().map((tab) => tab.webContentsHandleId), [survivor.webContentsHandleId])
    assert.equal(nativeActiveTabForClose(window.getBrowserTabs())?.webContentsHandleId, survivor.webContentsHandleId)
    result.cases.push({ direction, closeIndex, stages, closedTabId: selected.webContentsHandleId,
      remainingTabId: survivor.webContentsHandleId, closed })
  } finally {
    controller.releaseViewports()
    window.destroy()
  }
}

const timeout = setTimeout(() => { result.error = 'test timeout'; finish(1) }, 30_000)
function finish(code) {
  clearTimeout(timeout)
  writeFileSync(join(runDir, 'result.json'), JSON.stringify(result, null, 2))
  app.exit(code)
}
app.whenReady().then(async () => {
  app.dock?.hide()
  for (const direction of ['right', 'down']) {
    for (const closeIndex of [0, 1]) await runCase(direction, closeIndex)
  }
  result.passed = true
  finish(0)
}).catch((error) => { result.error = error.stack; finish(1) })
