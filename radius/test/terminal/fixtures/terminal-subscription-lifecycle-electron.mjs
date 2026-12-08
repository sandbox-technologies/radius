import assert from 'node:assert/strict'
import console from 'node:console'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import process from 'node:process'
import { setImmediate } from 'node:timers'
import { app, BrowserWindow } from 'electron'

const require = createRequire(import.meta.url)
const runDir = process.env.RADIUS_LISTENER_TEST_DIR
app.setPath('userData', join(runDir, 'profile'))
app.on('window-all-closed', () => {})
const warnings = []
process.on('warning', warning => {
  if (warning.name === 'MaxListenersExceededWarning') warnings.push(String(warning))
})
const { getAllTrackedWebContents, retainedPageCount, getBrowserPageSession, releaseBrowserPageSession } = require(join(runDir, 'lifecycle.cjs'))
const { subscribeTerminalEvent, unsubscribeTerminalEvent, broadcast, terminalEventSubscribers } = require(join(runDir, 'terminal-api.cjs'))

async function run() {
  await app.whenReady()
  app.dock?.hide()
  getAllTrackedWebContents()
  let pendingResponse
  let pendingStarted
  const pendingRequest = new Promise(resolve => { pendingStarted = resolve })
  const server = createServer((request, response) => {
    if (request.url === '/pending') {
      pendingResponse = response
      pendingStarted()
      return
    }
    response.setHeader('Content-Type', 'text/html')
    response.end('<!doctype html><title>Listener lifecycle test</title>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}/`
  const baselinePages = retainedPageCount()
  const window = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false } })
  const wc = window.webContents
  await wc.loadURL(url)
  console.log('loaded')
  const baseline = wc.listenerCount('destroyed')
  const navigationBaseline = wc.listenerCount('did-navigate')
  const crashBaseline = wc.listenerCount('render-process-gone')
  for (let i = 0; i < 10_000; i++) {
    for (const channel of [`data:${i}`, `state:${i}`]) subscribeTerminalEvent(channel, wc)
    assert.equal(wc.listenerCount('destroyed'), baseline + 1)
    for (const channel of [`data:${i}`, `state:${i}`]) unsubscribeTerminalEvent(channel, wc)
    assert.equal(wc.listenerCount('destroyed'), baseline)
    assert.equal(wc.listenerCount('did-navigate'), navigationBaseline)
    assert.equal(wc.listenerCount('render-process-gone'), crashBaseline)
  }
  console.log('terminal-cycles-complete')
  // Exercise production delivery on an actual renderer, not just map counts.
  const delivery = 'browser-shell:terminal:data:test'
  await wc.executeJavaScript(`globalThis.received = []; require('electron').ipcRenderer.on('${delivery}', (_event, payload) => received.push(payload)); true`)
  subscribeTerminalEvent(delivery, wc)
  broadcast(delivery, { data: 'still receiving PTY output' })
  const received = await wc.executeJavaScript('received')
  assert.deepEqual(received, [{ data: 'still receiving PTY output' }])
  console.log('delivery-complete')
  // Real same-document navigation must retain the active subscriber.
  const sameDocument = once(wc, 'did-navigate-in-page')
  await wc.executeJavaScript("location.hash = 'anchor'")
  await sameDocument
  console.log('same-document-complete')
  assert.equal(terminalEventSubscribers.get(delivery)?.has(wc), true)
  // A real provisional navigation can be stopped without replacing the page.
  // The surviving document must still receive output from its live PTY.
  const cancelledLoad = wc.loadURL(`${url}pending`).then(() => null, error => error)
  await pendingRequest
  wc.stop()
  const cancelled = await cancelledLoad
  pendingResponse.destroy()
  // loadURL may normalize an explicit stop to ERR_FAILED on this fork.
  assert.ok(['ERR_ABORTED', 'ERR_FAILED'].includes(cancelled?.code))
  assert.equal(wc.getURL(), `${url}#anchor`)
  assert.equal(terminalEventSubscribers.get(delivery)?.has(wc), true)
  broadcast(delivery, { data: 'output after aborted navigation' })
  assert.deepEqual(await wc.executeJavaScript('received'), [
    { data: 'still receiving PTY output' },
    { data: 'output after aborted navigation' },
  ])
  console.log('aborted-navigation-delivery-complete')
  const reloaded = once(wc, 'did-finish-load')
  wc.reload()
  await reloaded
  console.log('reload-complete')
  assert.equal(terminalEventSubscribers.get(delivery), undefined)
  assert.equal(wc.listenerCount('destroyed'), baseline)
  const debuggerMessageBaseline = wc.debugger.listenerCount('message')
  const debuggerDetachBaseline = wc.debugger.listenerCount('detach')
  for (let i = 0; i < 25; i++) {
    const session = getBrowserPageSession(wc)
    await session.attach()
    if (i % 2 === 0) wc.debugger.detach()
    await releaseBrowserPageSession(wc)
    assert.equal(wc.listenerCount('destroyed'), baseline)
    assert.equal(wc.debugger.listenerCount('message'), debuggerMessageBaseline)
    assert.equal(wc.debugger.listenerCount('detach'), debuggerDetachBaseline)
  }
  console.log('session-cycles-complete')
  subscribeTerminalEvent(delivery, wc)
  const crashed = once(wc, 'render-process-gone')
  wc.forcefullyCrashRenderer()
  await crashed
  assert.equal(wc.isDestroyed(), false)
  assert.equal(terminalEventSubscribers.get(delivery), undefined)
  assert.equal(wc.listenerCount('destroyed'), baseline)
  assert.equal(wc.listenerCount('did-navigate'), navigationBaseline)
  assert.equal(wc.listenerCount('render-process-gone'), crashBaseline)
  await wc.loadURL(url)
  await wc.executeJavaScript(`globalThis.received = []; require('electron').ipcRenderer.on('${delivery}', (_event, payload) => received.push(payload)); true`)
  subscribeTerminalEvent(delivery, wc)
  broadcast(delivery, { data: 'output after crash recovery' })
  assert.deepEqual(await wc.executeJavaScript('received'), [{ data: 'output after crash recovery' }])
  console.log('crash-recovery-delivery-complete')
  const closed = once(wc, 'destroyed')
  window.destroy()
  await closed
  assert.equal(retainedPageCount(), baselinePages)
  for (let i = 0; i < 40; i++) {
    const transient = new BrowserWindow({ show: false })
    const target = transient.webContents
    subscribeTerminalEvent('data:transient', target)
    subscribeTerminalEvent('state:transient', target)
    const destroyed = once(target, 'destroyed')
    transient.destroy()
    await destroyed
    assert.equal(retainedPageCount(), baselinePages)
    assert.equal(terminalEventSubscribers.get('data:transient'), undefined)
    assert.equal(terminalEventSubscribers.get('state:transient'), undefined)
  }
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(warnings.length, 0, warnings.join('\n'))
  await new Promise(resolve => server.close(resolve))
  writeFileSync(join(runDir, 'result.json'), JSON.stringify({
    passed: true,
    terminalCycles: 10_000,
    pageSessionCycles: 25,
    closedWindows: 41,
    extraDestroyedListeners: 0,
    extraRetainedPages: retainedPageCount() - baselinePages,
    warningCount: warnings.length,
    abortedNavigationDelivery: true,
    crashRecoveryDelivery: true,
    versions: process.versions,
  }, null, 2))
  app.exit(0)
}

run().catch(error => {
  writeFileSync(join(runDir, 'result.json'), JSON.stringify({ passed: false, error: error.stack, warnings }, null, 2))
  console.error(error)
  app.exit(1)
})
