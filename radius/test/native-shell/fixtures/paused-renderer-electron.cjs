const assert = require('node:assert/strict')
const { app, BrowserWindow } = require('electron')
const { setTimeout: delay } = require('node:timers/promises')
const { withPausedRenderer } = require('./with-paused-renderer.cjs')

app.setPath('userData', process.env.RADIUS_PAUSE_TEST_PROFILE)
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  app.setActivationPolicy('accessory')
  const window = new BrowserWindow({ show: false })
  try {
    await window.loadURL('data:text/html,<title>Idle renderer pause test</title>')
    const webContents = window.webContents, client = webContents.debugger
    // Calibration: observe the former pause-and-wait route on a static page.
    // Whether unrelated startup work happens to trigger it is reported, not
    // relied on for correctness of the replacement.
    client.attach('1.3')
    await client.sendCommand('Debugger.enable')
    await delay(100)
    let oldPauseObserved = false
    const observe = (_event, method) => { if (method === 'Debugger.paused') oldPauseObserved = true }
    client.on('message', observe)
    await client.sendCommand('Debugger.pause')
    await delay(250)
    client.removeListener('message', observe)
    if (oldPauseObserved) await client.sendCommand('Debugger.resume')
    client.detach()

    let queued, operations = 0
    for (let i = 0; i < 20; i++) {
      let completed = false
      const result = await withPausedRenderer(webContents, async () => {
        operations++
        queued = webContents.executeJavaScript(String(i))
        queued.then(() => { completed = true }, () => {})
        await delay(10)
        assert.equal(completed, false, 'Renderer execution must stay blocked during the main-process operation')
        assert.equal(window.isVisible(), false)
        return i
      })
      assert.equal(result, i)
      assert.equal(await queued, i)
      assert.equal(client.isAttached(), false)
      assert.equal(client.listenerCount('message'), 0)
      assert.equal(client.listenerCount('detach'), 0)
    }
    const failure = new Error('native operation failed')
    await assert.rejects(withPausedRenderer(webContents, () => { throw failure }), error => error === failure)
    assert.equal(client.isAttached(), false)
    assert.equal(await webContents.executeJavaScript('1 + 1'), 2, 'An assertion failure must not leave the renderer paused')
    console.log(JSON.stringify({ pausedRenderer: true, oldPauseObserved, operations, hidden: !window.isVisible(), recovered: true }))
  } finally { window.destroy() }
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
