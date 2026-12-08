const assert = require('node:assert/strict')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { app, BrowserWindow, screen } = require('electron')
for (const event of ['uncaughtException', 'unhandledRejection']) process.on(event, error => {
  console.error(error)
  app.exit(1)
})
const dir = process.env.RADIUS_LAZY_TERMINAL_DIR
app.setPath('userData', join(dir, 'profile'))
let runtime
const report = { passed: false, globalInput: false, electron: process.versions.electron,
  executable: process.env.RADIUS_ELECTRON_EXEC_PATH }
const loaded = () => Boolean(require.cache[process.env.RADIUS_LAZY_TERMINAL_PTY])
let window
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(check, name) {
  for (let i = 0; i < 300; i++) { if (await check()) return; await pause(20) }
  throw Error(`Timed out: ${name}`)
}

app.whenReady().then(async () => {
  runtime = await import(join(dir, 'runtime/entry.mjs'))
  runtime.registerTerminalHandlers()
  report.loadedAtBoot = loaded()
  assert.equal(report.loadedAtBoot, false)
  const display = screen.getAllDisplays().find(value => value.id === Number(process.env.CODEX_VIRTUAL_DISPLAY_ID))
  assert(display, 'Exact leased display is required')
  const point = Object.fromEntries(['X', 'Y', 'WIDTH', 'HEIGHT'].map(key =>
    [key.toLowerCase(), Number(process.env[`CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_${key}`])]))
  assert.deepEqual(display.bounds, { x: point.x, y: screen.getPrimaryDisplay().bounds.height - point.y - point.height,
    width: point.width, height: point.height })
  window = new BrowserWindow({ show: false, x: display.bounds.x + 20, y: display.bounds.y + 20,
    width: 800, height: 600, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false,
      preload: join(__dirname, 'lazy-terminal-preload.cjs') } })
  assert.equal(window.isVisible(), false)
  await window.loadURL('data:text/html,<title>Isolated terminal IPC probe</title>')
  const invoke = (command, request) => window.webContents.executeJavaScript(
    `window.terminalProbe.invoke(${JSON.stringify(command)},${JSON.stringify(request)})`)
  const request = { projectPath: dir, scopeId: 'lazy-ipc', conversationId: 'lazy-ipc', ownerId: 'first', cols: 80, rows: 24 }
  const first = await invoke('start', request)
  assert.equal(first.success, true, first.error)
  assert(first.snapshot.pid > 0)
  report.loadedAfterDemand = loaded()
  assert.equal(report.loadedAfterDemand, true)
  const id = first.snapshot.id
  const second = await invoke('start', { ...request, ownerId: 'second' })
  assert.equal(second.snapshot.id, id)
  assert.equal(second.snapshot.pid, first.snapshot.pid)
  report.sharedLease = true
  await window.webContents.executeJavaScript(`window.terminalProbe.subscribe(${JSON.stringify(id)})`)
  assert.equal((await invoke('write', { terminalId: id, ownerId: 'first', data: 'printf "LAZY_%s\\n" real_pty\r' })).success, true)
  await until(async () => (await window.webContents.executeJavaScript('window.terminalProbe.output()')).includes('LAZY_real_pty'), 'real PTY output over event IPC')
  report.realOutput = true
  assert.equal((await invoke('stop', { terminalId: id, ownerId: 'first' })).success, true)
  assert.equal((await invoke('list', { scopeId: request.scopeId })).find(tab => tab.id === id).state, 'running')
  assert.equal((await invoke('stop', { terminalId: id, ownerId: 'second' })).success, true)
  await until(async () => (await invoke('list', { scopeId: request.scopeId })).find(tab => tab.id === id).state === 'exited', 'last lease closes the PTY')
  report.finalState = 'exited'
  report.windowVisible = window.isVisible()
  await runtime.stopLoadedTerminalRuntime()
  window.destroy()
  report.passed = true
  writeFileSync(join(dir, 'result.json'), JSON.stringify(report, null, 2))
  app.quit()
}).catch(async error => {
  report.error = error.stack
  try { await runtime?.stopLoadedTerminalRuntime() } catch {}
  if (window && !window.isDestroyed()) window.destroy()
  writeFileSync(join(dir, 'result.json'), JSON.stringify(report, null, 2))
  console.error(error)
  app.exit(1)
})
