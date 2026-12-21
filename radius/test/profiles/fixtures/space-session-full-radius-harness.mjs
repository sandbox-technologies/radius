import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import console from 'node:console'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, readdir, writeFile, appendFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { clearTimeout, setTimeout } from 'node:timers'
import { fileURLToPath } from 'node:url'
import { readExpectedElectronVersion, assertElectronRuntimeVersion } from '../../lib/electron-runtime-version.mjs'

const { AbortSignal, fetch, WebSocket } = globalThis

// Opt-in full built Radius acceptance. No virtual display, real account, or user input.
// RADIUS_FULL_SESSION_E2E=1 RADIUS_ELECTRON_EXEC_PATH=/exact/Electron \\
//   node --test test/profiles/space-session-full-radius.test.mjs
// Records native snapshots, process exits and build fingerprints under repo tmp/.
const radiusRoot = process.env.RADIUS_FULL_SESSION_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const repoRoot = resolve(radiusRoot, '..')
const relativeMainPath = process.env.RADIUS_FULL_SESSION_BUILD ? join(process.env.RADIUS_FULL_SESSION_BUILD, 'main.js') : 'out/main/main.js'
const expectedElectron = await readExpectedElectronVersion(radiusRoot)
const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms))

async function json(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`)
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
  const paths = ['package.json', relativeMainPath, 'out/renderer/index.html']
  for (const entry of await readdir(join(radiusRoot, 'out/preload'))) {
    if (/\.(?:c?js|mjs)$/.test(entry)) paths.push(`out/preload/${entry}`)
  }
  const hashes = {}
  for (const path of paths.sort()) {
    hashes[path] = createHash('sha256').update(await readFile(join(radiusRoot, path))).digest('hex')
  }
  return hashes
}

async function makeFixture(runDir, { stableHost = true } = {}) {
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
  const sessionId = 'sess_space_session_fullapp_fixture'
  await json(join(profile, 'workos-auth-session.json'), { session: {
    accessToken: [encode({ alg: 'none', typ: 'JWT' }), encode({ exp: Math.floor(now / 1000) + 86400, sid: sessionId }), 'fixture-signature'].join('.'),
    refreshToken: 'local-fixture-only', sessionId, expiresAt: now + 86400000,
    user: { id: 'user_space_session_fullapp', email: 'space-session@example.test', firstName: 'Last', lastName: 'Surface' },
  }, pkce: null })
  // Expose the private production transaction only in a test-owned copy of the
  // compiled module. Keep its directory for relative native/preload resources;
  // never alter the production bundle or add a shipped debug IPC endpoint.
  const mainPath=join(radiusRoot,relativeMainPath)
  const compiled=await readFile(mainPath,'utf8')
  assert(compiled.includes('function getSpaceSessionRouter('),'Build Radius before running this test')
  const instrumented=join(dirname(mainPath),'.space-session-fullapp-'+runDir.split('/').at(-1)+'.mjs')
  const seam = "\nglobalThis.__w08FullApp = {\n  windows() { return BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed()).map(w=>({\n    id:w.id, hostId:profileSpaceHost(w).id, activeId:activeProfileSpaceWindow(w).id,\n    reference:spaceSessionReference(w), published:[...profileSpaces.readySpaceIds(w)],\n    speculative:speculativeSpaceWindows.has(w.id), unpersisted:unpersistedSpaceWindows.has(w.id),\n    visible:w.isVisible(), url:w.webContents.getURL(),\n    tabs:w.getBrowserTabs(), groups:w.getBrowserTabGroups(),\n  })); },\n  async retry() { const roots=BrowserWindow.getAllWindows().filter(w=>spaceSessionReference(w)?.spaceId==='work'); for(const w of roots)await profileSpaces.prepareAllSpaces(w); },\n  async flush() { for(const w of BrowserWindow.getAllWindows()) if(spaceSessionReference(w))await flushTabSessionForWindow(w); },\n  read(profileId) { return readTabSessionProfile(profileId,true); },\n  router() { return getSpaceSessionRouter(); }\n};\n"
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
    BSHELL_TEST_BRIDGE: '1', RADIUS_AUTH_BYPASS: '1', BROWSER_SHELL_SKIP_STARTUP_NUX: '1',
    RADIUS_SPACES_STABLE_HOST: fixture.stableHost ? '1' : '0',
    BROWSER_SHELL_SUPPRESS_WINDOW_ACTIVATION: '1', BROWSER_SHELL_KEEP_WINDOWS_HIDDEN: '1',
    ELECTRON_OS_CRYPT_APP_NAME: 'Radius Space Session E2E', ELECTRON_ENABLE_LOGGING: '1',
    ELECTRON_EARLY_REGISTER_SCHEMES: JSON.stringify([{ scheme: 'radius', privileges: {
      standard: true, secure: true, supportFetchAPI: true, corsEnabled: true,
    } }]),
    NODE_PATH: join(radiusRoot, 'node_modules'), RADIUS_STARTUP_DEBUG: '1',
    RADIUS_DEBUG_LOG_PATH: join(runDir, `events-${generation}.jsonl`),
    INSPECTOR_API_BASE_URL: 'http://127.0.0.1:1',
    MAIN_VITE_INSPECTOR_API_BASE_URL: 'http://127.0.0.1:1',
  }
}

class RadiusProcess {
  constructor({ electron, fixture, runDir, generation }) {
    Object.assign(this, { electron, fixture, runDir, generation })
    this.exit = null
    this.forcedCleanup = false
    this.activeRuntimeByRoot = new Map()
  }

  async start() {
    this.ports = await allocatePorts()
    const args = [this.fixture.bootstrap, `--inspect=127.0.0.1:${this.ports.inspector}`,
      `--remote-debugging-port=${this.ports.cdp}`, '--remote-debugging-address=127.0.0.1',
      '--use-mock-keychain', '--disable-background-networking']
    const env = appEnvironment(this.fixture, this.electron, this.runDir, this.generation)
    this.log = createWriteStream(join(this.runDir, `app-${this.generation}.log`))
    this.child = spawn(this.electron, args, { cwd: radiusRoot, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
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
    console.log(`[space-session-fullapp] LAUNCH generation=${this.generation} pid=${this.child.pid} inspector=${this.ports.inspector} cdp=${this.ports.cdp} artifacts=${this.runDir}`)
    if (this.fixture.allowIncomplete) await until('loaded main test seam', () => this.main('return Boolean(globalThis.__w08FullApp && globalThis.__w08Fault)'))
    else await until('full Radius shell and benchmark bridge', async () => {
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

  async evaluate(expression) {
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
      const timer = setTimeout(() => finish(new Error('Main inspector evaluation timed out')), 20_000)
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

  main(body) {
    // The Node inspector can answer before Electron registers its built-in
    // module. Requiring "electron" then resolves the npm installer instead.
    // The test-owned seam is appended after the real main module has loaded.
    return this.evaluate(`(async()=>{ if (!globalThis.__w08FullApp) throw Error('Radius main bootstrap pending'); const e = process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron'); ${body} })()`)
  }

  renderer(windowId, expression) {
    return this.main(`const w = e.BrowserWindow.fromId(${Number(windowId)}); if (!w || w.isDestroyed()) throw new Error('Missing shell'); return w.webContents.executeJavaScript(${JSON.stringify(expression)})`)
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
      try { process.kill(-this.child.pid, 'SIGTERM') } catch { /* The owned group may have exited already. */ }
      await Promise.race([this.exitPromise, sleep(3_000)])
      if (!this.exit) {
        try { process.kill(-this.child.pid, 'SIGKILL') } catch { /* The owned group may have exited already. */ }
        await Promise.race([this.exitPromise, sleep(3_000)])
      }
    }
    await json(join(this.runDir, `exit-${this.generation}.json`), { ...this.exit, forcedCleanup: this.forcedCleanup, failureCleanup: true })
  }
}


export { RadiusProcess, makeFixture, until, json, radiusRoot, repoRoot, buildFingerprint }
