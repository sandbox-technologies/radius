/* global require, process, setTimeout, clearTimeout */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron fixture. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { join } = require('node:path')
const { app, BrowserWindow } = require('electron')
const dir = process.env.RADIUS_DETACH_FOCUS_RUN_DIR
const probe = require(join(dir, 'probe.node'))
app.setPath('userData', join(dir, 'profile'))
app.commandLine.appendSwitch('use-mock-keychain')
app.on('window-all-closed', () => {})
const result = { cases: [], versions: process.versions }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function wait(fn, label) {
  const until = Date.now() + 5000
  while (Date.now() < until) { if (await fn()) return; await pause(5) }
  throw Error('Timed out: ' + label)
}
async function run(mode) {
  const window = new BrowserWindow({ show: false, width: 800, height: 600,
    webPreferences: { contentviewTag: true },
    browserTabSessionWindow: { version: 3, groups: [], activeTabId: 'left',
      tabs: ['left', 'right'].map(id => ({ id, url: `data:text/html,<input id="a"><input id="b"><title>${id}</title>` })) },
    browserTabSessionOptions: { maxTabs: 2 } })
  try {
    await window.loadURL('data:text/html,<body>Hidden detach regression</body>')
    await wait(() => window.getBrowserTabs().length === 2 && window.getBrowserTabs().every(t => t.webContents && !t.loading), 'pages')
    const [left, right] = window.getBrowserTabs()
    const viewport = (tab, x) => ({ webContentsHandleId: tab.webContentsHandleId, visible: true,
      bounds: { x, y: 40, width: 390, height: 500 } })
    assert(window.setBrowserTabViewports([viewport(left, 0), viewport(right, 400)]))
    assert(window.focusBrowserTabViewport(left.webContentsHandleId, { preserveWindowActivation: true }))
    probe.arm(window.getNativeWindowHandle())
    assert(JSON.parse(probe.read()).originalFocused)
    if (mode === 'chrome') assert(probe.focusChrome())
    if (mode === 'survivor') assert(window.focusBrowserTabViewport(right.webContentsHandleId, { preserveWindowActivation: true }))
    probe.rememberFocus()
    const before = JSON.parse(probe.read())
    assert(window.setBrowserTabViewports([viewport(right, 0)]))
    const after = JSON.parse(probe.read())
    result.cases.push({ mode, before, after })
    assert.equal(after.replacementSearchCount, before.replacementSearchCount, 'detach must not scan the window key-view loop for an automatic focus replacement')
    assert.equal(after.replacementFocusCount, before.replacementFocusCount, 'detach must not ask unrelated chrome to become the replacement responder')
    assert.equal(after.keyWindow, before.keyWindow, 'detaching must not activate the window')
    assert.equal(after.expectedResponderFocused, mode !== 'outgoing', 'only the outgoing pane may lose native focus')
    if (mode === 'chrome') assert(after.replacementFocused, 'existing chrome focus must survive')
    else {
      assert(!after.replacementFocused)
      assert(window.focusBrowserTabViewport(right.webContentsHandleId, { preserveWindowActivation: true }))
      await right.webContents.executeJavaScript('document.querySelector("#a").focus()')
      right.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' })
      right.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' })
      await wait(() => right.webContents.executeJavaScript('document.activeElement.id === "b"'), 'forward Tab')
      right.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers: ['shift'] })
      right.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab', modifiers: ['shift'] })
      await wait(() => right.webContents.executeJavaScript('document.activeElement.id === "a"'), 'reverse Tab')
    }
  } finally { window.destroy() }
}
const timer = setTimeout(() => finish(Error('timeout')), 25000)
function finish(error) {
  clearTimeout(timer); result.passed = !error
  if (error) result.error = error.stack
  fs.writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 2))
  app.exit(error ? 1 : 0)
}
app.whenReady().then(async () => {
  app.dock?.hide()
  for (const mode of ['outgoing', 'chrome', 'survivor']) await run(mode)
}).then(() => finish(), finish)
