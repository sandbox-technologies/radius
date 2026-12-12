#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process'
import { Buffer } from 'node:buffer'
import { createServer } from 'node:net'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import WebSocket from 'ws'

const APP_READY_TIMEOUT_MS = 90_000
const COMMAND_TIMEOUT_MS = 30_000
const IDLE_SETTLE_MS = 8_000
const CPU_SAMPLE_COUNT = 3
const CPU_SAMPLE_INTERVAL_MS = 1_000
const SUSTAINED_RENDERER_CPU_LIMIT = 80
const radiusCoreSurfaces = JSON.parse(readFileSync(
  new URL('../../src/shared/radius-core-surfaces/surfaces.json', import.meta.url),
  'utf8',
))
const RADIUS_CORE_EXTENSION_ID = radiusCoreSurfaces.extension.id

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function fail(message, logs = '') {
  const suffix = logs ? `\n--- packaged app output ---\n${logs}` : ''
  throw new Error(`${message}${suffix}`)
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close((error) => error ? reject(error) : resolve(port))
    })
  })
}

function executableForApp(appPath) {
  const macOSDirectory = path.join(appPath, 'Contents', 'MacOS')
  if (!existsSync(macOSDirectory)) fail(`Packaged app has no Contents/MacOS directory: ${appPath}`)
  const executable = readdirSync(macOSDirectory)
    .map((entry) => path.join(macOSDirectory, entry))
    .find((candidate) => statSync(candidate).isFile() && (statSync(candidate).mode & 0o111) !== 0)
  if (!executable) fail(`Unable to find packaged executable under ${macOSDirectory}`)
  return executable
}

async function fetchJson(url) {
  const response = await globalThis.fetch(url, { signal: globalThis.AbortSignal.timeout(5_000) })
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
  return await response.json()
}

class CdpClient {
  constructor(wsUrl) {
    this.nextId = 1
    this.pending = new Map()
    this.opened = new Promise((resolve, reject) => {
      this.ws = new WebSocket(wsUrl)
      const timer = setTimeout(() => {
        this.ws.terminate()
        reject(new Error('CDP connection timed out'))
      }, 5_000)
      this.ws.once('open', () => { clearTimeout(timer); resolve() })
      this.ws.once('error', (error) => { clearTimeout(timer); reject(error) })
      this.ws.on('message', (data) => this.onMessage(data))
      this.ws.on('close', () => {
        for (const pending of this.pending.values()) pending.reject(new Error('CDP connection closed'))
        this.pending.clear()
      })
    })
  }

  onMessage(data) {
    let message
    try {
      message = JSON.parse(String(data))
    } catch {
      return
    }
    if (!message.id) return
    const pending = this.pending.get(message.id)
    if (!pending) return
    this.pending.delete(message.id)
    if (message.error) pending.reject(new Error(message.error.message || JSON.stringify(message.error)))
    else pending.resolve(message.result ?? {})
  }

  async send(method, params = {}, timeoutMs = COMMAND_TIMEOUT_MS) {
    await this.opened
    const id = this.nextId++
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP command timed out: ${method}`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate(expression, awaitPromise = false) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true,
    })
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description
          || result.exceptionDetails.text
          || JSON.stringify(result.exceptionDetails),
      )
    }
    return result.result?.value
  }

  close() {
    try {
      this.ws.close()
    } catch {
      // Best effort.
    }
  }
}

async function waitForHostClient(port, getLogs) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < APP_READY_TIMEOUT_MS) {
    let targets = []
    try {
      targets = await fetchJson(`http://127.0.0.1:${port}/json/list`)
    } catch {
      await sleep(250)
      continue
    }
    for (const target of targets) {
      if (!target.webSocketDebuggerUrl || target.type !== 'page') continue
      if (!/\/out\/renderer\/index\.html(?:\?|$)/u.test(target.url)) continue
      const client = new CdpClient(target.webSocketDebuggerUrl)
      try {
        const hostReady = await client.evaluate(
          'Boolean(window.browserShell?.runBrowserShortcut && window.webContents?.getAll)',
        )
        if (hostReady) return client
      } catch {
        // The target may have navigated while CDP attached.
      }
      client.close()
    }
    await sleep(300)
  }
  fail('Timed out waiting for the packaged Radius shell CDP target', getLogs())
}

const guestPageProbeExpression = String.raw`(() => {
  const app = document.querySelector('#app');
  const composer = document.querySelector('.ProseMirror, [contenteditable="true"], [data-chat-input-shell]');
  const resources = performance.getEntriesByType('resource').map((entry) => entry.name).filter((name) => name.includes('/assets/'));
  const scriptSources = Array.from(document.scripts).map((script) => script.src).filter(Boolean);
  const styleSources = Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map((link) => link.href).filter(Boolean);
  return {
    href: location.href,
    origin: location.origin,
    appMounted: Boolean(app && app.childElementCount > 0),
    composerVisible: Boolean(composer),
    bootShellPresent: Boolean(document.querySelector('#radius-chat-boot-shell')),
    resources,
    scriptSources,
    styleSources,
    bootErrors: Array.isArray(window.__radiusChatBootErrors) ? window.__radiusChatBootErrors : [],
  };
})()`

function isChatTarget(target) {
  return target?.type === 'page'
    && typeof target.url === 'string'
    && /^radius:\/\/chat(?:\/|\?|$)/u.test(target.url)
    && typeof target.webSocketDebuggerUrl === 'string'
}

export function isUsableChatPage(page) {
  return Boolean(page?.origin) && page.origin !== 'null'
    && page?.appMounted === true
    && page?.composerVisible === true
    && page?.scriptSources?.some((url) => /\.js(?:\?|$)/u.test(url))
    && page?.styleSources?.some((url) => /\.css(?:\?|$)/u.test(url))
}

async function listChatTargets(port) {
  const targets = await fetchJson(`http://127.0.0.1:${port}/json/list`)
  return targets.filter(isChatTarget)
}

async function probeChatTarget(target) {
  const client = new CdpClient(target.webSocketDebuggerUrl)
  try {
    return await client.evaluate(guestPageProbeExpression)
  } finally {
    client.close()
  }
}

async function waitForUsableChatTarget(port, options) {
  const startedAt = Date.now()
  let latest = null
  while (Date.now() - startedAt < APP_READY_TIMEOUT_MS) {
    let targets = []
    try {
      targets = await listChatTargets(port)
    } catch {
      await sleep(250)
      continue
    }
    for (const target of targets) {
      if (options.excludeTargetIds?.has(target.id)) continue
      if (options.urlIncludes && !target.url.includes(options.urlIncludes)) continue
      try {
        const page = await probeChatTarget(target)
        latest = { targetId: target.id, page }
        if (isUsableChatPage(page)) return latest
      } catch (error) {
        latest = { targetId: target.id, error: error instanceof Error ? error.message : String(error) }
      }
    }
    await sleep(300)
  }
  fail(`Timed out waiting for usable packaged radius://chat/ target: ${JSON.stringify(latest)}`, options.getLogs())
}

function mountDirectUrlExpression(url) {
  return `(() => {
    for (const existing of document.querySelectorAll('[data-packaged-chat-smoke="true"]')) existing.remove();
    const contentview = document.createElement('contentview');
    contentview.dataset.packagedChatSmoke = 'true';
    contentview.setAttribute('partition', 'persist:profile-default');
    contentview.setAttribute('src', ${JSON.stringify(url)});
    Object.assign(contentview.style, {
      position: 'fixed',
      inset: '0',
      display: 'flex',
      width: '100vw',
      height: '100vh',
      zIndex: '2147483647',
      background: '#fff',
    });
    document.body.appendChild(contentview);
    return true;
  })()`
}

function descendantCpuSnapshot(rootPid) {
  const result = spawnSync('ps', ['-axo', 'pid=,ppid=,%cpu=,command='], { encoding: 'utf8' }).stdout || ''
  const rows = result.trim().split(/\r?\n/u).flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(.+)$/u.exec(line)
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), cpu: Number(match[3]), command: match[4] }] : []
  })
  const descendantIds = new Set([rootPid])
  let changed = true
  while (changed) {
    changed = false
    for (const row of rows) {
      if (!descendantIds.has(row.ppid) || descendantIds.has(row.pid)) continue
      descendantIds.add(row.pid)
      changed = true
    }
  }
  return rows.filter((row) => descendantIds.has(row.pid))
}

async function sampleSustainedCpu(rootPid) {
  const samples = []
  for (let index = 0; index < CPU_SAMPLE_COUNT; index += 1) {
    samples.push(descendantCpuSnapshot(rootPid))
    if (index + 1 < CPU_SAMPLE_COUNT) await sleep(CPU_SAMPLE_INTERVAL_MS)
  }
  return { samples, sustained: sustainedRenderers(samples) }
}

export function sustainedRenderers(samples) {
  const highCounts = new Map()
  for (const sample of samples) {
    for (const row of sample) {
      if (row.cpu < SUSTAINED_RENDERER_CPU_LIMIT || !/--type=renderer/u.test(row.command)) continue
      highCounts.set(row.pid, (highCounts.get(row.pid) ?? 0) + 1)
    }
  }
  return [...highCounts.entries()].filter(([, count]) => count === samples.length)
}

async function stopApp(child) {
  if (!child?.pid || child.exitCode !== null) return
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    child.kill('SIGTERM')
  }
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    sleep(4_000),
  ])
  if (child.exitCode !== null) return
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    child.kill('SIGKILL')
  }
}

async function seedUserData(userDataDir) {
  await writeFile(
    path.join(userDataDir, 'native-nux-startup-state.json'),
    JSON.stringify({
      version: 1,
      startedAtMs: Date.now() - 2_000,
      completedAtMs: Date.now() - 1_000,
    }),
  )
  const authStorePath = process.env.RADIUS_PACKAGED_SMOKE_AUTH_STORE?.trim()
  if (!authStorePath) return false
  if (!existsSync(authStorePath)) fail(`RADIUS_PACKAGED_SMOKE_AUTH_STORE does not exist: ${authStorePath}`)
  await copyFile(authStorePath, path.join(userDataDir, 'workos-auth-session.json'))
  return true
}

async function waitForBenchmark(client, getLogs) {
  const deadline = Date.now() + APP_READY_TIMEOUT_MS
  while (!await client.evaluate('Boolean(window.__browserShellBenchmark?.seedChatConversation)')) {
    if (Date.now() > deadline) fail('Authenticated chat benchmark bridge did not become ready', getLogs())
    await sleep(100)
  }
}

async function verifyChatBindings(port, host, expected, getLogs, screenshotPrefix) {
  const bindings = []
  for (const entry of expected) {
    await host.evaluate(`window.webContents.applyTabTransaction({
      label: 'packaged-chat-recovery.activate',
      operations: [{ type: 'activateTab', tab: ${entry.tabId} }],
    })`)
    const page = await waitForUsableChatTarget(port, { urlIncludes: `id=${entry.conversationId}`, getLogs })
    const target = (await listChatTargets(port)).find((candidate) => candidate.id === page.targetId)
    const guest = new CdpClient(target.webSocketDebuggerUrl)
    try {
      const binding = await guest.evaluate(`new Promise((resolve, reject) => {
        const bridge = window.contentViewPage;
        const timer = setTimeout(() => { unsubscribe(); reject(new Error('No bound chat snapshot')); }, 10000);
        const unsubscribe = bridge.onMessage('chat:snapshot', (snapshot) => {
          clearTimeout(timer); unsubscribe();
          resolve({ chatId: snapshot.route?.chatId, found: snapshot.route?.found, title: snapshot.conversation?.label });
        });
        bridge.postMessage('chat:command', {
          type: 'ready', chatId: ${JSON.stringify(entry.conversationId)},
          capabilities: { surfaceOwnedTurnHydration: 1 },
        });
      })`, true)
      if (binding?.chatId !== entry.conversationId || binding.found === false) {
        fail(`Incorrect restored conversation binding: ${JSON.stringify({ entry, binding })}`, getLogs())
      }
      if (entry.transcriptMarker) {
        const transcriptDeadline = Date.now() + 10_000
        while (!await guest.evaluate(`document.body.innerText.includes(${JSON.stringify(entry.transcriptMarker)})`)) {
          if (Date.now() > transcriptDeadline) fail(`Saved transcript did not restore for ${entry.conversationId}`, getLogs())
          await sleep(100)
        }
      }
      bindings.push({ ...entry, ...binding })
      // Exercise the actual editor without submitting or starting an agent.
      const draft = `Unsent draft for ${entry.conversationId}`
      await guest.evaluate(`document.querySelector('[contenteditable="true"]').focus()`)
      if (!await guest.evaluate(`document.querySelector('[contenteditable="true"]').textContent.includes(${JSON.stringify(draft)})`)) {
        await guest.send('Input.insertText', { text: draft })
      }
      await sleep(100)
      if (!await guest.evaluate(`document.querySelector('[contenteditable="true"]').textContent.includes(${JSON.stringify(draft)})`)) {
        fail(`Restored composer rejected input for ${entry.conversationId}`, getLogs())
      }
      if (screenshotPrefix) {
        const screenshot = await guest.send('Page.captureScreenshot', { format: 'png' })
        await writeFile(`${screenshotPrefix}-${entry.conversationId}.png`, Buffer.from(screenshot.data, 'base64'))
      }
    } finally {
      guest.close()
    }
  }
  return bindings
}

async function verifyChatRecovery(port, client, getLogs) {
  try {
    await waitForBenchmark(client, getLogs)
    const tabs = await client.evaluate('window.__browserShellBenchmark.snapshot()')
    const chatTabs = tabs.filter((tab) => /^radius:\/\/chat/u.test(tab.url)).slice(0, 2)
    if (chatTabs.length !== 2) fail('Recovery requires two real native chat tabs', getLogs())
    const expected = []
    for (const [index, tab] of chatTabs.entries()) {
      const conversationId = `packaged-recovery-${index}`
      await client.evaluate(`(() => {
        window.__browserShellBenchmark.seedChatConversation(${JSON.stringify({
          browserTabId: tab.tabId, conversationId, label: `Recovery ${index}`,
        })});
        return window.webContents.fromId(${tab.tabId}).loadURL(${JSON.stringify(`radius://chat/?id=${conversationId}`)});
      })()`, true)
      await waitForUsableChatTarget(port, { urlIncludes: `id=${conversationId}`, getLogs })
      expected.push({ tabId: tab.tabId, conversationId })
    }
    await verifyChatBindings(port, client, expected, getLogs)
    for (const entry of expected) {
      entry.transcriptMarker = `Saved transcript for ${entry.conversationId}`
      await client.evaluate(`(async () => {
        const state = JSON.parse(localStorage.getItem('browser-shell.chat.host.v2'));
        const pair = Object.entries(state.conversationsByScopeId).find(([, conversations]) =>
          conversations.some(item => item.id === ${JSON.stringify(entry.conversationId)}));
        if (!pair) throw new Error('Missing persisted conversation for transcript fixture');
        const [scopeId, conversations] = pair;
        const conversation = conversations.find(item => item.id === ${JSON.stringify(entry.conversationId)});
        await window.browserShell.saveChatHistory({
          scopeId, sessionId: conversation.id,
          persistenceRootPath: conversation.workspace?.persistenceRootPath || state.tabExtrasById?.[${entry.tabId}]?.persistenceRootPath || scopeId,
          state: { messages: [{ id: 'saved-' + conversation.id, role: 'user',
            parts: [{ type: 'text', text: ${JSON.stringify(entry.transcriptMarker)} }], createdAt: Date.now() }],
            persistence: { updatedAt: Date.now() } },
        });
      })()`, true)
    }
    const initialIds = await client.evaluate('window.webContents.getAll({ adopt: true }).map(tab => tab.id)')
    for (const mode of ['reload', 'crash', 'crash']) {
      console.error(`[packaged-chat-smoke] verifying host ${mode} with two bound chats`)
      if (mode === 'crash') await client.send('Page.crash', {}, 5_000).catch(() => {})
      else await client.send('Page.reload')
      client.close()
      client = await waitForHostClient(port, getLogs)
      await waitForBenchmark(client, getLogs)
      const actualIds = await client.evaluate('window.webContents.getAll({ adopt: true }).map(tab => tab.id)')
      if (JSON.stringify(actualIds) !== JSON.stringify(initialIds)) {
        fail(`Host ${mode} lost native tabs: ${JSON.stringify({ initialIds, actualIds })}`, getLogs())
      }
      await verifyChatBindings(port, client, expected, getLogs)
    }
    return { client, receipt: { expected, nativeIds: initialIds, hostReloads: 1, hostCrashes: 2 } }
  } catch (error) {
    client.close()
    throw error
  }
}

export function chatEnvironment(base, userDataDir, disableWarm) {
  const env = {
    ...base,
    BROWSER_SHELL_USER_DATA_DIR: userDataDir,
    RADIUS_HOME: path.join(userDataDir, 'radius-home'),
    BROWSER_SHELL_SKIP_STARTUP_NUX: '1',
    ELECTRON_ENABLE_LOGGING: '1',
    ELECTRON_OS_CRYPT_APP_NAME:
      base.RADIUS_PACKAGED_SMOKE_OS_CRYPT_APP_NAME?.trim() || 'Radius Packaged Chat Smoke',
  }
  delete env.ELECTRON_EARLY_REGISTER_SCHEMES
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_OVERRIDE_DIST_PATH

  delete env.RADIUS_AUTH_BYPASS
  if (disableWarm) env.RADIUS_DISABLE_WARM_NEWTAB_SURFACE = '1'
  else delete env.RADIUS_DISABLE_WARM_NEWTAB_SURFACE
  return env
}

async function runScenario({ appPath, disableWarm, verifyLegacyAlias, verifyRestoredChats }) {
  const mode = disableWarm ? 'cold' : 'warm'
  const executable = executableForApp(appPath)
  const userDataDir = await mkdtemp(path.join(tmpdir(), `radius-packaged-chat-${disableWarm ? 'cold' : 'warm'}-`))
  const authenticatedMode = await seedUserData(userDataDir)
  if (verifyRestoredChats && !authenticatedMode) {
    await rm(userDataDir, { recursive: true, force: true })
    fail('--verify-restored-chats requires RADIUS_PACKAGED_SMOKE_AUTH_STORE; authentication is never bypassed in a package')
  }
  const port = await freePort()
  const env = chatEnvironment(process.env, userDataDir, disableWarm)

  let output = ''
  const launch = () => {
    const child = spawn(executable, [
      `--remote-debugging-port=${port}`,
      '--disable-features=CalculateNativeWinOcclusion',
      // Enable only with a disposable fixture, not an encrypted real login.
      ...(process.env.RADIUS_PACKAGED_SMOKE_MOCK_KEYCHAIN === '1' ? ['--use-mock-keychain'] : []),
    ], {
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.on('data', (chunk) => { output += String(chunk) })
    child.stderr.on('data', (chunk) => { output += String(chunk) })
    return child
  }
  let child = launch()
  const getLogs = () => output.slice(-20_000)
  let client = null
  try {
    console.error(`[packaged-chat-smoke] ${mode}: waiting for host renderer`)
    client = await waitForHostClient(port, getLogs)
    let first
    let second
    if (authenticatedMode) {
      console.error(`[packaged-chat-smoke] ${mode}: waiting for initial authenticated chat renderer`)
      first = await waitForUsableChatTarget(port, { getLogs })
      await sleep(disableWarm ? 500 : 3_000)
      const shortcutHandled = await client.evaluate(
        `window.browserShell.runBrowserShortcut('chat.new', { source: 'keyboard' })`,
        true,
      )
      if (shortcutHandled !== true) fail('Packaged chat.new shortcut was not handled', output)
      console.error(`[packaged-chat-smoke] ${mode}: waiting for second authenticated chat renderer`)
      // A warm tab already has a CDP target before adoption. Only exclude the
      // first visible chat, not every pre-existing (including prewarmed) target.
      second = await waitForUsableChatTarget(port, { excludeTargetIds: new Set([first.targetId]), getLogs })
    } else {
      console.error(`[packaged-chat-smoke] ${mode}: mounting first packaged chat surface`)
      await client.evaluate(mountDirectUrlExpression(
        `radius://chat/?packagedSmoke=${encodeURIComponent(`${mode}-first`)}`,
      ))
      first = await waitForUsableChatTarget(port, { urlIncludes: `packagedSmoke=${mode}-first`, getLogs })
      const existingTargetIds = new Set((await listChatTargets(port)).map((target) => target.id))
      console.error(`[packaged-chat-smoke] ${mode}: mounting second packaged chat surface`)
      await client.evaluate(mountDirectUrlExpression(
        `radius://chat/?packagedSmoke=${encodeURIComponent(`${mode}-second`)}`,
      ))
      second = await waitForUsableChatTarget(port, {
        excludeTargetIds: existingTargetIds,
        urlIncludes: `packagedSmoke=${mode}-second`,
        getLogs,
      })
    }

    let legacyAlias = null
    if (verifyLegacyAlias) {
      const existingTargetIds = new Set((await listChatTargets(port)).map((target) => target.id))
      const legacyMarker = `${mode}-legacy-extension-alias`
      const legacyUrl = `chrome-extension://${RADIUS_CORE_EXTENSION_ID}/pages/chat/index.html?packagedSmoke=${encodeURIComponent(legacyMarker)}#redirected`
      console.error(`[packaged-chat-smoke] ${mode}: mounting legacy Radius Core extension alias`)
      await client.evaluate(mountDirectUrlExpression(legacyUrl))
      legacyAlias = await waitForUsableChatTarget(port, {
        excludeTargetIds: existingTargetIds,
        urlIncludes: `packagedSmoke=${legacyMarker}`,
        getLogs,
      })
      if (!legacyAlias.page.href.endsWith('#redirected')) {
        fail(`Legacy Radius Core extension alias dropped its URL hash: ${legacyAlias.page.href}`, output)
      }
    }

    let recovery = null
    if (verifyRestoredChats) {
      const result = await verifyChatRecovery(port, client, getLogs)
      client = result.client
      recovery = result.receipt
      // Wait for Radius's own conversation persistence, then restart the
      // entire app using the same disposable profile (no fabricated restore).
      const durableDeadline = Date.now() + 10_000
      while (!await client.evaluate(`(() => {
        const state = JSON.parse(localStorage.getItem('browser-shell.chat.host.v2') || '{}');
        const ids = Object.values(state.conversationsByScopeId || {}).flat().map(item => item.id);
        return ${JSON.stringify(recovery.expected.map((entry) => entry.conversationId))}.every(id => ids.includes(id));
      })()`)) {
        if (Date.now() > durableDeadline) fail('Chat identities were not persisted before relaunch', getLogs())
        await sleep(100)
      }
      await sleep(1_000)
      console.error(`[packaged-chat-smoke] ${mode}: verifying full app restart with the same profile`)
      client.close()
      await stopApp(child)
      child = launch()
      client = await waitForHostClient(port, getLogs)
      await waitForBenchmark(client, getLogs)
      const restoredIds = await client.evaluate('window.webContents.getAll({ adopt: true }).map(tab => tab.id)')
      if (JSON.stringify(restoredIds) !== JSON.stringify(recovery.nativeIds)) {
        fail(`Full restart changed native tab identity: ${JSON.stringify({ expected: recovery.nativeIds, restoredIds })}`, getLogs())
      }
      const artifactDir = process.env.RADIUS_PACKAGED_SMOKE_ARTIFACT_DIR?.trim()
      if (artifactDir) await mkdir(artifactDir, { recursive: true })
      recovery.restoredBindings = await verifyChatBindings(
        port, client, recovery.expected, getLogs, artifactDir ? path.join(artifactDir, mode) : null,
      )
      recovery.fullRestarts = 1
      if (/Maximum call stack size exceeded|Minified React error #185|native startup restore invariant failed/u.test(output)) {
        fail('Packaged chat initialization or native recovery regression detected', output)
      }
    }

    await sleep(IDLE_SETTLE_MS)
    const cpu = await sampleSustainedCpu(child.pid)
    if (cpu.sustained.length > 0) {
      fail(`Packaged app has a renderer above ${SUSTAINED_RENDERER_CPU_LIMIT}% CPU in every sample: ${JSON.stringify(cpu.sustained)}`, output)
    }

    return {
      mode,
      authenticatedMode,
      recovery,
      initialPage: first.page,
      newTabPage: second.page,
      legacyAliasPage: legacyAlias?.page ?? null,
      cpuSamples: cpu.samples.map((sample) => sample.map(({ pid, cpu, command }) => ({ pid, cpu, command }))),
    }
  } finally {
    client?.close()
    await stopApp(child)
    await rm(userDataDir, { recursive: true, force: true })
  }
}

if (import.meta.main ?? (process.argv[1] === import.meta.filename)) {
  const cliArgs = process.argv.slice(2)
  const verifyLegacyAlias = !cliArgs.includes('--skip-legacy-alias')
  const verifyRestoredChats = cliArgs.includes('--verify-restored-chats')
  const appArgument = cliArgs.find((argument) => !argument.startsWith('--'))
  const appPath = appArgument ? path.resolve(appArgument) : ''
  if (!appPath || !existsSync(appPath)) {
    console.error('Usage: node test/e2e/verify-packaged-chat-newtab.mjs /path/to/Radius.app [--skip-legacy-alias] [--verify-restored-chats]')
    process.exit(2)
  }

  const results = []
  for (const disableWarm of [false, true]) {
    results.push(await runScenario({ appPath, disableWarm, verifyLegacyAlias, verifyRestoredChats }))
  }
  console.log(JSON.stringify({ ok: true, appPath, results }, null, 2))
}
