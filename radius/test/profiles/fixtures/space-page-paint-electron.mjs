import { app, BrowserWindow, screen, session, nativeImage, webContents } from 'electron'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import console from 'node:console'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import Module, { createRequire, registerHooks } from 'node:module'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL, URL } from 'node:url'
import { SpacePaintBaselines, spacePaintStartupSnapshot, spacePaintSwitchSchedule } from './space-page-paint-assertions.mjs'

const root = process.env.RADIUS_SPACE_PAINT_ROOT
const dir = process.env.RADIUS_SPACES_TEST_DIR
const spaceCount = Number(process.env.RADIUS_SPACE_PAINT_SPACES ?? 3)
const tabCount = Number(process.env.RADIUS_SPACE_PAINT_TABS ?? 6)
const cycles = Number(process.env.RADIUS_SPACE_PAINT_CYCLES ?? 36)
assert(Number.isInteger(spaceCount) && spaceCount >= 3 && spaceCount <= 12)
assert(Number.isInteger(tabCount) && tabCount >= 3 && tabCount <= 40)
assert(Number.isInteger(cycles) && cycles >= 1 && cycles <= 120)
const report = { passed: false, spaceCount, tabCount, cycles, completedSwitches: 0,
  samples: [], switches: [], crashes: [], presentationRequests: [], electron: process.versions.electron }
const startedAt = performance.now()
const surface = () => {
  assert(globalThis.__radiusSpacePaint, 'The test-owned main bundle must expose real Space registration')
  return globalThis.__radiusSpacePaint
}
for (const method of ['show', 'showInactive']) {
  const original = BrowserWindow.prototype[method]
  BrowserWindow.prototype[method] = function(...args) {
    report.firstShow ??= { milliseconds: performance.now() - startedAt,
      ...spacePaintStartupSnapshot(surface(), this, id => BrowserWindow.fromId(id)) }
    return original.apply(this, args)
  }
}

// An explicit addon path allows testing the *installed* native library without
// changing the user's application or loading any of their profile data.
if (process.env.RADIUS_SPACE_PAINT_NATIVE_ADDON) {
  const load = Module._load
  Module._load = function(request, ...args) {
    if (request === join(root, 'native/macos-native-browser-shell/build/Release/native_browser_shell_bridge.node')) {
      request = process.env.RADIUS_SPACE_PAINT_NATIVE_ADDON
      report.nativeAddon = request
      report.nativeAddonLoads = (report.nativeAddonLoads ?? 0) + 1
    }
    return load.call(this, request, ...args)
  }
}
for (const name of ['home', 'profile', 'system-home', 'codex', 'pi']) mkdirSync(join(dir, name))
mkdirSync(join(dir, 'profile/agent-runtimes'))
writeFileSync(join(dir, 'profile/agent-runtimes/.radius-provisioning.json'), JSON.stringify({ schemaVersion: 1,
  agents: { codex: { retention: 'evicted' }, 'claude-code': { retention: 'evicted' } } }))
Object.assign(process.env, {
  HOME: join(dir, 'system-home'), CODEX_HOME: join(dir, 'codex'), PI_CODING_AGENT_DIR: join(dir, 'pi'),
  RADIUS_HOME: join(dir, 'home'), BROWSER_SHELL_USER_DATA_DIR: join(dir, 'profile'),
  RADIUS_SPACES_STABLE_HOST: '1', BROWSER_SHELL_SKIP_STARTUP_NUX: '1', RADIUS_AUTH_BYPASS: '1',
  BROWSER_SHELL_SUPPRESS_WINDOW_ACTIVATION: '1', RADIUS_AUTOMATION_PORT: '0',
  RADIUS_DISABLE_WARM_NEWTAB_SURFACE: '1', RADIUS_ENABLE_WARM_NEWTAB_SURFACE: '0',
  RADIUS_NATIVE_SHELL_TRACE: '1', RELEASE_KIT_UPDATE_CHECKS_ENABLED: '0',
})
delete process.env.BSHELL_TEST_BRIDGE
delete process.env.BROWSER_SHELL_KEEP_WINDOWS_HIDDEN
const guard = createRequire(import.meta.url)(join(dir, 'activation-guard.node'))
const wait = BrowserWindow.prototype.waitForBrowserTabViewportPresentation
BrowserWindow.prototype.waitForBrowserTabViewportPresentation = function(id, options) {
  const request = { window: this.id, id, started: Date.now() }
  report.presentationRequests.push(request)
  return wait.call(this, id, options).then(presented => {
    Object.assign(request, { presented, finished: Date.now() })
    return presented
  })
}
const colors = ['#d72777', '#167fbd', '#278447']
const server = createServer((request, response) => {
  const index = Number(new URL(request.url, 'http://localhost').searchParams.get('space'))
  response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
  response.end(`<title>Paint Space ${index}</title><body style="margin:0;background:${colors[index % 3]};color:white;font:32px sans-serif">
    <h1>Paint Space ${index}</h1><input id="draft" value="initial"><script>window.documentId=crypto.randomUUID()</script>`)
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const ids = Array.from({ length: spaceCount }, (_, i) => i ? `paint-${i}` : 'default')
writeFileSync(join(dir, 'home/config.toml'), 'version = 1\n[browser]\ndefault_profile = "default"\n'
  + ids.map((id, i) => `[profiles.${id}]\nname = "Paint ${i}"\ncolor = "blue"\n`).join(''))
writeFileSync(join(dir, 'profile/browser-shell-profiles.json'), JSON.stringify({ version: 1,
  profiles: ids.map((id, i) => ({ id, partition: `persist:profile-${id}`, createdAtMs: i + 1 })) }))
writeFileSync(join(dir, 'profile/browser-shell-spaces.json'), JSON.stringify({ version: 2, activeSpaceId: 'default' }))
app.setAppPath(root)
app.setAsDefaultProtocolClient = () => false
app.on('web-contents-created', (_event, contents) => {
  contents.on('render-process-gone', (_event, details) => report.crashes.push({ id: contents.id, ...details }))
})
app.on('ready', () => {
  // Electron's default-app bootstrap can reset getAppPath while evaluating an
  // ESM fixture. Establish the resource root at readiness, before Radius's
  // startup listener loads its native addons, as well as before importing it.
  app.setAppPath(root)
  app.setActivationPolicy('accessory')
  guard.install()
  const display = screen.getAllDisplays().find(d => d.id === Number(process.env.CODEX_VIRTUAL_DISPLAY_ID))
  assert(display, 'Requires a leased virtual display')
  const observed = JSON.parse(execFileSync(join(root, '../.agents/skills/macos-virtual-display-lab/scripts/virtual-display-run'),
    ['--inspect-display', String(display.id)], { encoding: 'utf8' }))
  assert.deepEqual(display.bounds, observed.bounds)
  assert(display.bounds.width >= 1220 && display.bounds.height >= 860)
  process.env.BROWSER_SHELL_INITIAL_WINDOW_BOUNDS = `${display.bounds.x + 60},${display.bounds.y + 50},1100,760`
  ids.forEach((id, index) => {
    const tabs = Array.from({ length: tabCount }, (_, t) => ({ id: `${id}-tab-${t}`,
      browserTabId: 10000000 + index * 100 + t, title: `Paint ${index} Tab ${t}`, pinned: t < 2,
      url: `http://127.0.0.1:${server.address().port}/?space=${index}&tab=${t}`,
      restoreDisposition: t === 2 ? 'immediate' : 'on-demand',
    }))
    const windowId = `paint-window-${id}`
    session.fromPartition(`persist:profile-${id}`).setBrowserTabSession({ version: 3,
      windows: [{ id: windowId, updatedAt: Date.now(), tabs, groups: [], activeTabId: tabs[2].id }], lastActiveWindowId: windowId })
  })
})
try {
  assert(process.env.RADIUS_SPACE_PAINT_MAIN, 'Run via the parent acceptance test')
  // Lazy chunks import ../main.js. Loading an instrumented sibling runs the
  // application twice, including a second, too-late scheme registration.
  const entry = pathToFileURL(process.env.RADIUS_SPACE_PAINT_MAIN).href
  const hook = registerHooks({
    load(url, context, next) {
      const result = next(url, context)
      if (url !== entry) return result
      const source = Buffer.from(result.source).toString('utf8')
      assert(source.includes('spaceIdsByWindow'), 'Build Radius with its Space registration map')
      return { ...result, source: source + `\nglobalThis.__radiusSpacePaint = {
        runtimeIds: () => [...spaceIdsByWindow.keys()], host: profileSpaceHost, active: activeProfileSpaceWindow,
      };\n` }
    },
  })
  try { await import(entry) } finally { hook.deregister() }
} catch (error) {
  // Report build/dependency failures instead of hanging in Electron's fatal
  // startup alert before the assertion runner has been installed.
  report.error = error.stack
  writeFileSync(join(dir, 'result.json'), JSON.stringify(report, null, 2))
  app.exit(1)
}
app.whenReady().then(async () => {
  let current
  let host
  let ready = false
  for (let attempt = 0; attempt < 240; attempt++) {
    host = BrowserWindow.getAllWindows().find(w => w.isVisible())
    current = host ? surface().active(host) : null
    if (current && await current.webContents.executeJavaScript(`Boolean(window.browserShell?.profiles?.switchSpace
      && document.querySelector('.window-frame[data-native-sidebar-mode="native"]'))`).catch(() => false)) {
      ready = true
      break
    }
    await delay(250)
  }
  assert(current && ready, 'Radius must show its native host; the test must not repair startup')
  // Startup restores the selected Space; idle neighbours can still be cold.
  report.startupRuntimeCount = report.firstShow.runtimes.length
  report.selectedAtStartup = current.id
  const selected = report.firstShow.runtimes.find(runtime => runtime.id === current.id)
  assert(selected && selected.tabs === tabCount && selected.viewports > 0,
    'The selected Space must own its restored tabs and native viewport at first show')
  assert.equal(report.firstShow.host.id, host.id, 'First show must reveal the same physical host')
  assert.equal(report.firstShow.host.registered, false, 'The neutral host owns no Space session')
  assert.equal(report.firstShow.host.tabs, 0)
  assert(!report.firstShow.runtimes.some(runtime => runtime.id === host.id))
  const baselines = new SpacePaintBaselines()
  const retained = new Map([[0, current.id]])
  let selectedIndex = 0
  async function select(index, settle) {
    const fromIndex = selectedIndex
    const fromWindowId = current.id
    const selected = await current.webContents.executeJavaScript(`window.browserShell.profiles.switchSpace(${JSON.stringify(ids[index])})`)
    current = BrowserWindow.fromId(selected.windowId)
    assert(current)
    if (retained.has(index)) assert.equal(current.id, retained.get(index), 'A visited Space cannot replace its runtime')
    else retained.set(index, current.id)
    if (fromIndex !== index) assert.notEqual(current.id, fromWindowId, 'A different Space must select a different retained runtime')
    selectedIndex = index
    await delay(settle)
    return { fromIndex, toIndex: index, fromWindowId, toWindowId: current.id }
  }
  async function inspect(index, label) {
    const tab = current.getBrowserTabs().find(t => t.active)
    assert(tab?.webContents, 'Selected page must be materialized')
    assert.equal(current.getBrowserTabs().length, tabCount)
    const state = await tab.webContents.executeJavaScript(`({id:window.documentId, ready:document.readyState,
      visibility:document.visibilityState, draft:document.querySelector('#draft')?.value})`)
    const path = join(dir, `${label}.png`)
    execFileSync('/usr/sbin/screencapture', ['-x', '-l', String(guard.windowNumber(host.getNativeWindowHandle())), path])
    const bitmap = nativeImage.createFromPath(path).toBitmap()
    const rgb = colors[index % 3].slice(1).match(/../g).map(v => parseInt(v, 16))
    let painted = 0
    for (let i = 0; i < bitmap.length; i += 4) {
      if (Math.abs(bitmap[i] - rgb[2]) < 8 && Math.abs(bitmap[i + 1] - rgb[1]) < 8 && Math.abs(bitmap[i + 2] - rgb[0]) < 8) painted++
    }
    const identity = { windowId: current.id, tabId: tab.id, handleId: tab.webContentsHandleId,
      documentId: state.id, draft: state.draft }
    baselines.verify(ids[index], identity)
    const sample = { index, label, state, identity, paintedFraction: painted / (bitmap.length / 4),
      topology: webContents._getContentViewHandleDevToolsTopologyForTest?.(tab.webContentsHandleId) }
    report.samples.push(sample)
    assert.equal(sample.topology?.viewportOwner, 'browser-window', 'Native sidebar must own the page viewport')
    assert.deepEqual(BrowserWindow.getAllWindows().filter(w => w.isVisible()).map(w => w.id), [host.id])
    assert.notEqual(guard.foreground(), process.pid, 'The fixture must not steal activation')
    assert.equal(state.ready, 'complete')
    assert.equal(state.visibility, 'visible')
    assert.equal(state.draft, `unsent-${index}`)
    assert(state.id)
    assert(sample.paintedFraction > 0.2, `Space ${index} is unpainted: ${sample.paintedFraction}; ${path}`)
    assert.equal(report.crashes.length, 0)
  }
  for (let i = 0; i < spaceCount; i++) {
    await select(i, 700)
    const tab = current.getBrowserTabs().find(t => t.active)
    assert(tab?.webContents, 'Warmup requires the original selected tab')
    const state = await tab.webContents.executeJavaScript(`(() => {
      document.querySelector('#draft').value = 'unsent-${i}'
      return { documentId: window.documentId, draft: document.querySelector('#draft').value }
    })()`)
    baselines.record(ids[i], { windowId: current.id, tabId: tab.id, handleId: tab.webContentsHandleId, ...state })
    await inspect(i, `warm-${i}`)
  }
  report.warmedRuntimes = spacePaintStartupSnapshot(surface(), host, id => BrowserWindow.fromId(id)).runtimes
  assert.equal(report.warmedRuntimes.length, spaceCount, 'Every visited Space must retain its runtime')
  assert(report.warmedRuntimes.every(runtime => runtime.tabs === tabCount && runtime.viewports > 0))
  const schedule = spacePaintSwitchSchedule(spaceCount, cycles)
  for (const [i, index] of schedule.entries()) {
    assert.notEqual(index, selectedIndex, 'Every rapid-switch iteration must change Spaces')
    report.switches.push(await select(index, i % 5 === 0 ? 200 : 10))
    if (i % 5 === 0) await inspect(index, `switch-${i}`)
    report.completedSwitches++
  }
  for (let i = 0; i < spaceCount; i++) { await select(i, 200); await inspect(i, `final-${i}`) }
  report.passed = true
}).catch(error => { report.error = error.stack; console.error(error) }).finally(() => {
  writeFileSync(join(dir, 'result.json'), JSON.stringify(report, null, 2))
  server.close()
  app.exit(report.passed ? 0 : 1)
})
