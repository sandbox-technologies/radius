/* global AbortSignal, Buffer, WebSocket, clearTimeout, console, fetch, process, setTimeout, structuredClone */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, readdir, writeFile, appendFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readExpectedElectronVersion, assertElectronRuntimeVersion } from './electron-runtime-version.mjs'

// Opt-in full built Radius acceptance. No virtual display, real account, or user input.
// RADIUS_SPACE_DELETION_E2E=1 RADIUS_ELECTRON_EXEC_PATH=/exact/Electron \\
//   node --test test/profiles/space-deletion-radius-e2e.test.mjs
// Records native snapshots, process exits and build fingerprints under repo tmp/.
const radiusRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const repoRoot = resolve(radiusRoot, '..')
const expectedElectron = await readExpectedElectronVersion(radiusRoot)
const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms))

async function json(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`)
}

export function assertStableDisplayTopology(before, after) {
  assert.deepEqual(after, before, 'Display topology changed during Space deletion; rerun on stable displays')
}

async function until(label, read, timeout = 60_000) {
  const deadline = Date.now() + timeout
  let lastError
  while (Date.now() < deadline) {
    try {
      const result = await read()
      if (result) return result
    } catch (error) { lastError = error }
    await sleep(100)
  }
  throw new Error(`Timed out: ${label}${lastError ? ` (${lastError.message})` : ''}`)
}

async function allocatePorts() {
  const servers = []
  try {
    for (let i = 0; i < 2; i++) {
      const server = createServer()
      servers.push(server)
      await new Promise((accept, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', accept)
      })
    }
    const ports = servers.map(server => server.address().port)
    assert(ports.every(port => port !== 9341 && port !== 9441))
    assert.notEqual(ports[0], ports[1])
    return { inspector: ports[0], cdp: ports[1] }
  } finally {
    await Promise.all(servers.map(server => new Promise(resolveClose => server.close(resolveClose))))
  }
}

async function buildFingerprint() {
  const paths = ['package.json', 'out/main/main.js', 'out/renderer/index.html']
  for (const entry of await readdir(join(radiusRoot, 'out/preload'))) {
    if (/\.(?:c?js|mjs)$/.test(entry)) paths.push(`out/preload/${entry}`)
  }
  const hashes = {}
  for (const path of paths.sort()) {
    hashes[path] = createHash('sha256').update(await readFile(join(radiusRoot, path))).digest('hex')
  }
  return hashes
}

export async function makeFixture(runDir, { stableHost = true } = {}) {
  const profile = join(runDir, 'profile')
  const home = join(runDir, 'home')
  const radiusHome = join(runDir, 'radius-home')
  const codexHome = join(runDir, 'codex-home')
  await Promise.all([profile, home, radiusHome, codexHome].map(path => mkdir(path, { recursive: true })))
  // This is the user preference read by settings-preferences-store, not a
  // runtime monkeypatch of dialog APIs. The separate warning/Cancel lane is
  // intentionally not automated here: a native NSAlert would be modal.
  await writeFile(join(radiusHome, 'config.toml'), 'version = 1\n[preferences]\nwarn_before_quitting = false\nupdate_automatically = false\nshare_chat_telemetry = false\n')
  const now = Date.now()
  await json(join(profile, 'native-nux-startup-state.json'), {
    version: 1, startedAtMs: now - 10_000, completedAtMs: now - 9_000,
  })
  // Deliberately fabricated local fixture. Never load/copy real login state.
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const sessionId = 'sess_last_surface_e2e_fixture'
  await json(join(profile, 'workos-auth-session.json'), { session: {
    accessToken: [encode({ alg: 'none', typ: 'JWT' }), encode({ exp: Math.floor(now / 1000) + 86400, sid: sessionId }), 'fixture-signature'].join('.'),
    refreshToken: 'local-fixture-only', sessionId, expiresAt: now + 86400000,
    user: { id: 'user_last_surface_e2e', email: 'last-surface@example.test', firstName: 'Last', lastName: 'Surface' },
  }, pkce: null })
  // Expose the private production transaction only in a test-owned copy of the
  // compiled module. Keep its directory for relative native/preload resources;
  // never alter the production bundle or add a shipped debug IPC endpoint.
  const mainPath=join(radiusRoot,'out/main/main.js')
  const compiled=await readFile(mainPath,'utf8')
  assert(compiled.includes('function deleteBrowserSpace('),'Build Radius before running this test')
  const instrumented=join(dirname(mainPath),'.space-deletion-e2e-'+runDir.split('/').at(-1)+'.mjs')
  const seam = `\nglobalThis.__radiusBugBashLifecycle = {
    async deleteSpace(id) { await deleteBrowserSpace(id); refreshNativeProfileSpaces(); return spaceRegistry.list(); },
    windows() { return BrowserWindow.getAllWindows().map(window => ({ id:window.id,
      hostId:profileSpaceHost(window).id,activeId:activeProfileSpaceWindow(window).id,
      space:spaceForWindow(window),visible:window.isVisible(),bounds:window.getBounds() })); }
  };\n`
  await writeFile(instrumented,compiled+seam,{flag:'wx'})
  const bootstrap=join(runDir,'bootstrap.mjs')
  await writeFile(bootstrap,`import {app} from 'electron'; app.setAppPath(${JSON.stringify(radiusRoot)}); await import(${JSON.stringify(instrumented)});\n`)
  await json(join(runDir,'instrumentation.json'),{mainPath,instrumented,sha256:createHash('sha256').update(compiled+seam).digest('hex'),seam})
  return { profile, home, radiusHome, codexHome, stableHost, bootstrap }
}

function appEnvironment(fixture, electron, runDir, generation) {
  // Do not inherit real credentials, other workers' debugging ports, HOME,
  // display overrides, dev-server URLs, or NODE_OPTIONS into the test app.
  const env = Object.fromEntries(['PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ', 'SYSTEMROOT']
    .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]))
  return { ...env,
    HOME: fixture.home, CFFIXED_USER_HOME: fixture.home, CODEX_HOME: fixture.codexHome,
    RADIUS_HOME: fixture.radiusHome, BROWSER_SHELL_USER_DATA_DIR: fixture.profile,
    RADIUS_BUG_BASH_LIFECYCLE: '1',
    RADIUS_AGENT_RUNTIME_ROOT: join(repoRoot, 'tmp/shared-test-agent-runtimes'),
    RADIUS_ELECTRON_EXEC_PATH: electron, ELECTRON_EXEC_PATH: electron,
    BSHELL_TEST_BRIDGE: '1', RADIUS_TELEMETRY_DISABLED: '1', RADIUS_AUTH_BYPASS: '1', BROWSER_SHELL_SKIP_STARTUP_NUX: '1',
    RADIUS_SPACES_STABLE_HOST: fixture.stableHost ? '1' : '0',
    BROWSER_SHELL_SUPPRESS_WINDOW_ACTIVATION: '1', BROWSER_SHELL_KEEP_WINDOWS_HIDDEN: '1',
    ELECTRON_OS_CRYPT_APP_NAME: 'Radius Last Surface E2E', ELECTRON_ENABLE_LOGGING: '1',
    ELECTRON_EARLY_REGISTER_SCHEMES: JSON.stringify([{ scheme: 'radius', privileges: {
      standard: true, secure: true, supportFetchAPI: true, corsEnabled: true,
    } }]),
    NODE_PATH: join(radiusRoot, 'node_modules'), RADIUS_STARTUP_DEBUG: '1',
    RADIUS_DEBUG_LOG_PATH: join(runDir, `events-${generation}.jsonl`),
    INSPECTOR_API_BASE_URL: 'http://127.0.0.1:1',
    MAIN_VITE_INSPECTOR_API_BASE_URL: 'http://127.0.0.1:1',
  }
}

export class RadiusProcess {
  constructor({ electron, fixture, runDir, generation, environment }) {
    Object.assign(this, { electron, fixture, runDir, generation, environment })
    this.exit = null
    this.forcedCleanup = false
    this.activeRuntimeByRoot = new Map()
    this.startupPid = null
    this.startupModuleLoaded = false
    this.launcherReady = false
  }

  async start() {
    this.ports = await allocatePorts()
    const args = [this.fixture.bootstrap, `--inspect=127.0.0.1:${this.ports.inspector}`,
      `--remote-debugging-port=${this.ports.cdp}`, '--remote-debugging-address=127.0.0.1',
      '--use-mock-keychain', '--disable-background-networking']
    const env = this.environment ?? appEnvironment(this.fixture, this.electron, this.runDir, this.generation)
    this.log = createWriteStream(join(this.runDir, `app-${this.generation}.log`))
    this.child = spawn(this.electron, args, { cwd: radiusRoot, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    this.observeStartupOutput()
    this.child.stdout.pipe(this.log, { end: false })
    this.child.stderr.pipe(this.log, { end: false })
    this.exitPromise = new Promise(resolveExit => {
      this.child.once('error', error => {
        this.exit = { error: error.message, code: null, signal: null }
        resolveExit(this.exit)
      })
      this.child.once('exit', (code, signal) => {
        this.exit = { code, signal, pid: this.child.pid, time: new Date().toISOString() }
        resolveExit(this.exit)
      })
    })
    this.logClosed = new Promise(resolveClose => {
      this.child.once('close', () => this.log.end(resolveClose))
    })
    await json(join(this.runDir, `launch-${this.generation}.json`), {
      executable: this.electron, args, cwd: radiusRoot, env, pid: this.child.pid, ports: this.ports,
    })
    console.log(`[last-surface-e2e] LAUNCH generation=${this.generation} pid=${this.child.pid} inspector=${this.ports.inspector} cdp=${this.ports.cdp} artifacts=${this.runDir}`)
    await until('full Radius shell and benchmark bridge', async () => {
      assert.equal(this.exit, null, 'Radius exited during startup')
      const rows = await this.shells()
      return rows.length && rows.every(row => row.ready) ? rows : null
    }, 90_000)
    await this.assertHidden()
    const identity = await this.main('return { electron: process.versions.electron, userData: e.app.getPath("userData"), home: process.env.HOME, radiusHome: process.env.RADIUS_HOME, codexHome: process.env.CODEX_HOME, stableHost: process.env.RADIUS_SPACES_STABLE_HOST }')
    assertElectronRuntimeVersion(identity.electron, expectedElectron)
    assert.equal(identity.userData, this.fixture.profile)
    assert.equal(identity.home, this.fixture.home)
    assert.equal(identity.radiusHome, this.fixture.radiusHome)
    assert.equal(identity.codexHome, this.fixture.codexHome)
    assert.equal(identity.stableHost, this.fixture.stableHost ? '1' : '0')
    await json(join(this.runDir, `identity-${this.generation}.json`), identity)
    return this
  }

  async evaluate(expression, timeoutMs = 20_000) {
    assert.equal(this.exit, null, 'Cannot evaluate a stopped Radius process')
    await appendFile(join(this.runDir, `protocol-${this.generation}.jsonl`), `${JSON.stringify({ time: Date.now(), expression })}\n`)
    const response = await fetch(`http://127.0.0.1:${this.ports.inspector}/json/list`, { signal: AbortSignal.timeout(2_000) })
    const targets = await response.json()
    const target = targets.find(item => item.type === 'node' || item.url?.startsWith('file://'))
    assert(target?.webSocketDebuggerUrl, 'Main-process inspector target is required')
    return new Promise((accept, reject) => {
      const ws = new WebSocket(target.webSocketDebuggerUrl)
      let settled = false
      const finish = (error, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        ws.close()
        if (error) reject(error)
        else accept(value)
      }
      const timer = setTimeout(() => finish(new Error('Main inspector evaluation timed out')), timeoutMs)
      ws.addEventListener('error', () => finish(new Error('Main inspector socket failed')))
      ws.addEventListener('close', () => finish(new Error('Main inspector closed before its reply')))
      ws.addEventListener('open', () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: {
        expression, awaitPromise: true, returnByValue: true,
      } })), { once: true })
      ws.addEventListener('message', event => {
        const reply = JSON.parse(event.data)
        if (reply.id !== 1) return
        if (reply.error || reply.result?.exceptionDetails) {
          finish(new Error(JSON.stringify(reply.error ?? reply.result.exceptionDetails)))
        } else finish(null, reply.result?.result?.value)
      })
    })
  }

  observeStartupOutput() {
    const child = this.child
    this.startupPid = child.pid
    this.startupModuleLoaded = false
    this.launcherReady = false
    // Cache/alias registration precedes lazy Electron API initialization.
    // Observe only this owned process's output; do not probe its inspector yet.
    for (const stream of [child.stdout, child.stderr]) {
      let pending = ''
      stream.on('data', data => {
        if (this.child !== child) return
        pending += data.toString()
        const lines = pending.split('\n')
        pending = lines.pop().slice(-16384)
        for (const line of lines) this.observeStartupLine(line)
      })
    }
  }

  observeStartupLine(line) {
    if (!line.startsWith('[browser-shell:startup] ')) return
    if (!Number.isSafeInteger(this.startupPid) || this.startupPid <= 0 ||
      this.startupPid !== this.child?.pid) return
    try {
      const event = JSON.parse(line.slice('[browser-shell:startup] '.length))
      if (event?.pid !== this.startupPid) return
      if (event.event === 'main:module-loaded') this.startupModuleLoaded = true
      if (this.startupModuleLoaded && event.event === 'main:nux-browser-import-discovery:start' &&
        event.appReady === true) this.launcherReady = true
    } catch { /* Incomplete or unrelated output is not a readiness signal. */ }
  }

  main(body, timeoutMs) {
    if (!this.launcherReady || this.startupPid !== this.child?.pid) {
      return Promise.reject(new Error('Radius main bootstrap pending: owned imported-main/app-ready signals absent'))
    }
    // Match isolated-restore-radius-app: inspector requests may precede both
    // Electron's fully loaded CJS cache entry and its builtin alias. Never
    // require the npm fallback or touch lazy exports while either is pending.
    return this.evaluate(`(async()=>{
      let Module, ready = false;
      try {
        Module = process.getBuiltinModule?.('module');
        const cached = Module?._cache?.electron;
        ready = cached?.id === 'electron' && cached?.filename === 'electron' && cached?.loaded === true &&
          typeof Module._resolveFilename === 'function' && Module._resolveFilename('electron') === 'electron';
      } catch { /* Bootstrap is pending; never try the npm fallback. */ }
      if (!ready) throw Error('Radius main bootstrap pending');
      const require = Module.createRequire(process.cwd()+'/package.json');
      const e = require('electron');
      if (!e.app.isReady()) throw Error('Electron app readiness pending');
      ${body}
    })()`, timeoutMs)
  }

  renderer(windowId, expression) {
    return this.main(`const w = e.BrowserWindow.fromId(${Number(windowId)}); if (!w || w.isDestroyed()) throw new Error('Missing shell'); return w.webContents.executeJavaScript(${JSON.stringify(expression)})`)
  }

  displayTopology() {
    return this.main(`return e.screen.getAllDisplays().map(({id,bounds,scaleFactor,rotation}) =>
      ({id,bounds,scaleFactor,rotation})).sort((a,b)=>a.id-b.id)`)
  }

  shells() {
    return this.main(`return Promise.all(e.BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && w.webContents.getURL().includes('/out/renderer/')).map(async w => ({ id: w.id, visible: w.isVisible(), ready: await w.webContents.executeJavaScript('Boolean(window.__browserShellBenchmark && window.browserShell?.profiles && window.webContents)') })))`)
  }

  async assertHidden() {
    const visible = await this.main('return e.BrowserWindow.getAllWindows().filter(w => w.isVisible()).map(w => w.id)')
    assert.deepEqual(visible, [], 'Test windows must never paint on the desktop')
  }

  async switchSpace(sourceWindowId, spaceId) {
    // A surface's original BrowserWindow can be a retained inactive runtime.
    // The real Spaces IPC requires the currently selected runtime as sender.
    const active = this.activeRuntimeByRoot.get(sourceWindowId) ?? sourceWindowId
    const switched = await this.renderer(active, `window.browserShell.profiles.switchSpace(${JSON.stringify(spaceId)})`)
    this.activeRuntimeByRoot.set(sourceWindowId, switched.windowId)
    await until(`Space ${spaceId} renderer ready`, () => this.renderer(switched.windowId,
      'Boolean(window.__browserShellBenchmark && window.webContents?.getCurrentWindowSnapshot().membershipComplete)'))
    await this.assertHidden()
    return switched.windowId
  }

  async createSpace(rootId, input) {
    const existing = new Set((await this.shells()).map(row => row.id))
    const active = this.activeRuntimeByRoot.get(rootId) ?? rootId
    const space = await this.renderer(active, `window.browserShell.profiles.createSpace(${JSON.stringify(input)},crypto.randomUUID())`)
    // createSpace selects the newly created runtime before returning. In this
    // fixture there is one surface while Spaces are created, so exactly one
    // new shell must exist; do not infer selection from native visibility
    // (all test windows are deliberately hidden).
    const newRuntime = await until('created Space runtime', async () => {
      const added = (await this.shells()).filter(row => !existing.has(row.id))
      return added.length === 1 && added[0].ready ? added[0] : null
    })
    this.activeRuntimeByRoot.set(rootId, newRuntime.id)
    await this.assertHidden()
    return space
  }

  async nativeSnapshot(windowId) {
    return this.renderer(windowId, `(()=>{ const s = window.webContents.getCurrentWindowSnapshot(); return {
      ids:s.ids, activeTabId:s.activeTabId, states:s.states, groups:s.groups, layout:s.layout,
      membershipComplete:s.membershipComplete, validation:s.validation,
      projectedCount:window.__browserShellBenchmark.snapshot().length,
    } })()`)
  }

  async closeSurface(windowId) {
    // Reply and disconnect the debugger before normal native close/quit begins.
    await this.main(`const w = e.BrowserWindow.fromId(${windowId}); if (!w) throw new Error('Missing physical surface'); setTimeout(()=>w.close(),100); return {closing:w.id}`)
  }

  async waitForCleanExit() {
    await until('natural Radius exit after close', () => this.exit, 30_000)
    await json(join(this.runDir, `exit-${this.generation}.json`), { ...this.exit, forcedCleanup: this.forcedCleanup })
    assert.equal(this.forcedCleanup, false, 'Forced cleanup cannot count as a pass')
    assert.equal(this.exit.signal, null, 'Radius must exit without a process signal')
    assert.equal(this.exit.code, 0, 'Radius must exit normally')
    await this.logClosed
  }

  async cleanupFailure() {
    if (!this.child) return
    if (!this.exit) {
      try {
        await this.main('setTimeout(()=>e.app.quit(),100); return true')
        await until('graceful failure cleanup', () => this.exit, 8_000)
      } catch { /* Escalate only for this failed test's owned process group. */ }
    }
    if (!this.exit) {
      this.forcedCleanup = true
      try { process.kill(-this.child.pid, 'SIGTERM') } catch { /* Owned process may already have exited. */ }
      await Promise.race([this.exitPromise, sleep(3_000)])
      if (!this.exit) {
        try { process.kill(-this.child.pid, 'SIGKILL') } catch { /* Owned process may already have exited. */ }
        await Promise.race([this.exitPromise, sleep(3_000)])
      }
    }
    await json(join(this.runDir, `exit-${this.generation}.json`), { ...this.exit, forcedCleanup: this.forcedCleanup, failureCleanup: true })
  }
}

export function canonicalSnapshot(snapshot) {
  assert.equal(snapshot.membershipComplete, true)
  assert.equal(snapshot.validation?.valid, true, JSON.stringify(snapshot.validation))
  assert.equal(snapshot.projectedCount, snapshot.ids.length, 'Full renderer projection must contain every native tab')
  assert.deepEqual(snapshot.states.map(state => state.id), snapshot.ids)
  const stableId = new Map(snapshot.states.map(state => {
    assert(Number.isSafeInteger(state.browserTabId) && state.browserTabId > 0, 'Stable native browser tab ID required')
    return [state.id, state.browserTabId]
  }))
  const groupKeys = new Map(snapshot.groups.map(group => {
    const key = group.metadata?.radius?.group?.id
    assert.equal(typeof key, 'string', 'Seeded group must keep its stable metadata ID')
    return [group.id, key]
  }))
  assert.equal(new Set(stableId.values()).size, snapshot.ids.length, 'Stable tab IDs must be unique')
  assert(stableId.has(snapshot.activeTabId), 'Active ID must identify a native tab')
  for (const state of snapshot.states) {
    if (state.groupId > 0) assert(groupKeys.has(state.groupId), 'Tab references a missing native group')
  }
  const layout = structuredClone(snapshot.layout)
  const visit = node => {
    if (node.kind === 'leaf') {
      assert(stableId.has(node.tabId), 'Layout references a missing native tab')
      node.tabId = stableId.get(node.tabId)
    } else node.children.forEach(visit)
  }
  layout.slots.forEach(slot => visit(slot.root))
  return {
    tabs: snapshot.states.map(state => ({ id: stableId.get(state.id), url: state.url,
      pinned: state.pinned === true,
      group: state.groupId > 0 ? groupKeys.get(state.groupId) : null,
    })),
    groups: snapshot.groups.map(group => ({ key: groupKeys.get(group.id), title: group.title,
      color: group.color, collapsed: group.collapsed, metadata: group.metadata,
      members: snapshot.states.filter(state => state.groupId === group.id).map(state => stableId.get(state.id)),
    })),
    activeTabId: stableId.get(snapshot.activeTabId), layout,
  }
}

export async function seedSpace(app, windowId, count, label) {
  const activeUrl = `about:blank#last-surface-${label}-active`
  await app.renderer(windowId, `window.__browserShellBenchmark.openTabSet(${JSON.stringify({ activeUrl, forceNewActive: false, timeoutMs: 10_000 })})`)
  if (count > 1) {
    // Native dormant tabs keep the 50-tab case cheap; no web network or chat
    // renderers are needed. Their real IDs/order remain in the native model.
    const { profile } = await app.renderer(windowId, 'window.browserShell.profiles.getCurrentProfile()')
    assert.equal(typeof profile?.partition, 'string', 'Use the owning Space profile partition')
    const created = await app.main(`const w=e.BrowserWindow.fromId(${windowId}); return w.createBrowserTabs({ count:${count - 1}, active:false, activeIndex:-1, highlighted:false, lazyBrowserTabs:true,
      url:${JSON.stringify(`about:blank#last-surface-${label}-background`)}, partition:${JSON.stringify(profile.partition)},
      resultMode:'webContentsHandleIds', cause:{source:'radius',label:'test.last-surface-close.seed'} })`)
    await json(join(app.runDir, `seed-${label}.json`), { count, partition: profile.partition, created })
    assert(Array.isArray(created), 'Native bulk creation must return handle IDs')
    assert.equal(created.length, count - 1, 'Native bulk creation must create every requested tab')
  }
  await until(`${label} has ${count} native and projected tabs`, async () => {
    const snapshot = await app.nativeSnapshot(windowId)
    return snapshot.ids.length === count && snapshot.projectedCount === count
  })
  if (count > 1) {
    // Seed the canonical persisted metadata explicitly: native restore adds
    // the persistent identity, and Radius's nativeMetadataForGroup emits the
    // false pin default. This keeps the before/after metadata comparison exact.
    for(let group=0;group<(count>=10?3:1);group++) {
      const id = `space-deletion:${label}:${group}`
      const metadata = { electronPersistentTabGroup: { id },
        radius: { group: { id, name: `${label} group ${group}`, kind: 'user', createdAt: 1, pinned: false } } }
      await app.renderer(windowId, `(()=>{ const n=window.webContents; const s=n.getCurrentWindowSnapshot();
        n.setTabPinned(s.ids[0],true); n.groupTabs(s.ids.slice(${1+group*2},Math.min(${3+group*2},s.ids.length)),${JSON.stringify({ title: `${label} group ${group}`, color: 'blue', collapsed: group===1, metadata })}); return true })()`)
    }
  }
  await until(`${label} pin/group projection`, async () => {
    const s = await app.nativeSnapshot(windowId)
    return s.ids.length === count && s.projectedCount === count && (count === 1 || (s.groups.length === (count>=10?3:1) && s.states[0].pinned))
  })
}
export { repoRoot, buildFingerprint, json, until }
