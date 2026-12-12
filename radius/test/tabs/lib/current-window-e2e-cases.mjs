/* global Blob, createImageBitmap, document, process, window, setTimeout */

import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import WebSocket from 'ws'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '../../../..')
const radiusRoot = join(repoRoot, 'radius')
const APP_READY_TIMEOUT_MS = 180_000
const COMMAND_TIMEOUT_MS = 30_000

// Each case launches its own Radius through `pnpm dev` (about 10-70 s each),
// so the cases are split over several test files that CI shards apart
// (pnpm test:macos-e2e runs `pnpm dev` files one at a time per shard).
// PARTS says which file registers which case; every case is in exactly one.
const cases = new Map()
function defineCase(name, options, fn) {
  cases.set(name, { options, fn })
}

function sleep(ms) {
  return new Promise((resolveSleep) => globalThis.setTimeout(resolveSleep, ms))
}

function parseMakeEnvOutput(output) {
  const result = new Map()
  for (const line of output.split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (match) result.set(match[1], match[2])
  }
  return result
}

function discoverElectronPath() {
  const envPath = process.env.RADIUS_ELECTRON_EXEC_PATH
    || process.env.LOCAL_ELECTRON_EXEC_PATH
    || process.env.ELECTRON_EXEC_PATH
  if (envPath) return resolve(envPath)

  const make = spawnSync('make', ['radius-electron-env'], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (make.status === 0) {
    const parsed = parseMakeEnvOutput(make.stdout)
    const localPath = parsed.get('LOCAL_ELECTRON_EXEC_PATH')
    if (localPath) return localPath
  }

  throw new Error(`Unable to discover local Electron path:\n${make.stderr || make.stdout}`)
}

async function fetchJson(url) {
  const response = await globalThis.fetch(url)
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
  return await response.json()
}

async function waitForTarget(cdpPort, predicate, timeoutMs, label = 'target') {
  const startedAt = Date.now()
  let lastTargets = []
  while (Date.now() - startedAt < timeoutMs) {
    try {
      lastTargets = await fetchJson(`http://127.0.0.1:${cdpPort}/json/list`)
      const target = lastTargets.find(predicate)
      if (target?.webSocketDebuggerUrl) return target
    } catch {
      // CDP may still be booting.
    }
    await sleep(500)
  }
  throw new Error(`Timed out waiting for ${label}. Saw: ${lastTargets.map((target) => target.url).join(', ')}`)
}

class CdpClient {
  constructor(wsUrl) {
    this.nextId = 1
    this.pending = new Map()
    this.opened = new Promise((resolveOpened, rejectOpened) => {
      this.ws = new WebSocket(wsUrl)
      this.ws.once('open', resolveOpened)
      this.ws.once('error', rejectOpened)
      this.ws.on('message', (data) => this.handleMessage(data))
    })
  }

  handleMessage(data) {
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
    if (message.error) {
      pending.reject(new Error(message.error.message || JSON.stringify(message.error)))
    } else {
      pending.resolve(message.result ?? {})
    }
  }

  async send(method, params = {}, timeoutMs = COMMAND_TIMEOUT_MS) {
    await this.opened
    const id = this.nextId
    this.nextId += 1
    return await new Promise((resolveSend, rejectSend) => {
      const timer = globalThis.setTimeout(() => {
        this.pending.delete(id)
        rejectSend(new Error(`CDP command timed out: ${method}`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (value) => {
          globalThis.clearTimeout(timer)
          resolveSend(value)
        },
        reject: (error) => {
          globalThis.clearTimeout(timer)
          rejectSend(error)
        },
      })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate(expression, options = {}) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: options.awaitPromise === true,
      returnByValue: true,
      userGesture: true,
    }, options.timeoutMs ?? COMMAND_TIMEOUT_MS)
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description
          || result.exceptionDetails.exception?.value
          || result.exceptionDetails.text
          || JSON.stringify(result.exceptionDetails),
      )
    }
    return result.result?.value
  }

  close() {
    // Reject every in-flight command so its timeout timer is cleared, then
    // drop the socket without waiting for a close handshake the dead peer
    // will never answer.
    for (const [id, pending] of this.pending) {
      this.pending.delete(id)
      pending.reject(new Error('CDP client closed'))
    }
    try {
      this.ws.terminate()
    } catch {
      // Best effort.
    }
  }
}

function base64UrlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

function fakeWorkOSAccessToken(sessionId) {
  return [
    base64UrlJson({ alg: 'none', typ: 'JWT' }),
    base64UrlJson({
      exp: Math.floor(Date.now() / 1000) + 60 * 60,
      sid: sessionId,
    }),
    'signature',
  ].join('.')
}

async function createChromeTabsHighlightExtension(userDataDir) {
  const extensionDir = join(userDataDir, 'chrome-tabs-highlight-extension')
  await mkdir(extensionDir, { recursive: true })
  await writeFile(
    join(extensionDir, 'manifest.json'),
    JSON.stringify({
      name: 'M3 Chrome Tabs Highlight Harness',
      version: '1.0.0',
      manifest_version: 3,
      permissions: ['tabs'],
      host_permissions: ['<all_urls>'],
      background: { service_worker: 'background.js' },
      content_scripts: [
        {
          matches: ['<all_urls>'],
          js: ['content.js'],
          run_at: 'document_start',
        },
      ],
    }),
    'utf8',
  )
  await writeFile(
    join(extensionDir, 'background.js'),
    `const recordedEvents = [];
const eventWaiters = [];

const clone = (value) => JSON.parse(JSON.stringify(value));

const eventMatches = (event, filter = {}) => {
  if (filter.name && event.name !== filter.name) return false;
  if (Number.isInteger(filter.windowId)) {
    const args = event.args || [];
    const match = args.find((arg) => arg && typeof arg === 'object' && (
      arg.windowId === filter.windowId ||
      arg.id === filter.windowId
    ));
    if (!match) return false;
  }
  if (Number.isInteger(filter.tabId)) {
    const args = event.args || [];
    const match = args.find((arg) => arg === filter.tabId || (
      arg && typeof arg === 'object' && (
        arg.tabId === filter.tabId ||
        arg.id === filter.tabId
      )
    ));
    if (!match) return false;
  }
  if (Array.isArray(filter.tabIds)) {
    const expected = filter.tabIds.slice().sort((left, right) => left - right);
    const args = event.args || [];
    const match = args.find((arg) => arg && typeof arg === 'object' && Array.isArray(arg.tabIds));
    const actual = match?.tabIds?.slice().sort((left, right) => left - right) || [];
    if (expected.length !== actual.length || expected.some((value, index) => value !== actual[index])) {
      return false;
    }
  }
  return true;
};

const notifyEventWaiters = () => {
  for (let index = eventWaiters.length - 1; index >= 0; index -= 1) {
    const waiter = eventWaiters[index];
    const event = recordedEvents.find((candidate) => eventMatches(candidate, waiter.filter));
    if (!event) continue;
    clearTimeout(waiter.timer);
    eventWaiters.splice(index, 1);
    waiter.resolve(event);
  }
};

const recordEvent = (name, args) => {
  const event = { name, args: clone(args), at: Date.now() };
  recordedEvents.push(event);
  if (recordedEvents.length > 100) recordedEvents.shift();
  notifyEventWaiters();
};

const waitForRecordedEvent = (filter, timeout = 10000) => {
  const existing = recordedEvents.find((event) => eventMatches(event, filter));
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const waiterIndex = eventWaiters.findIndex((waiter) => waiter.resolve === resolve);
      if (waiterIndex >= 0) eventWaiters.splice(waiterIndex, 1);
      reject(new Error(\`Timed out waiting for \${JSON.stringify(filter)}\`));
    }, timeout);
    eventWaiters.push({ filter, resolve, reject, timer });
  });
};

chrome.tabs.onActivated?.addListener((activeInfo) => {
  recordEvent('tabs.onActivated', [activeInfo]);
});
chrome.tabs.onHighlighted?.addListener((highlightInfo) => {
  recordEvent('tabs.onHighlighted', [highlightInfo]);
});
chrome.tabs.onHighlightChanged?.addListener((highlightInfo) => {
  recordEvent('tabs.onHighlightChanged', [highlightInfo]);
});

chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (request?.type !== 'radius-chrome-tabs-highlight-harness:request') return false;
  (async () => {
    const args = Array.isArray(request.args) ? request.args : [];
    switch (request.method) {
      case 'clearEvents':
        recordedEvents.length = 0;
        return { ok: true };
      case 'highlight':
        return await chrome.tabs.highlight(args[0]);
      case 'query':
        return await chrome.tabs.query(args[0] || {});
      case 'waitForEvent':
        return await waitForRecordedEvent(args[0] || {}, args[1] || 10000);
      default:
        throw new Error(\`Unknown harness method: \${request.method}\`);
    }
  })().then(
    (result) => sendResponse({ ok: true, result }),
    (error) => sendResponse({ ok: false, error: error?.message || String(error) }),
  );
  return true;
});
`,
    'utf8',
  )
  await writeFile(
    join(extensionDir, 'content.js'),
    `window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const request = event.data;
  if (request?.type !== 'radius-chrome-tabs-highlight-harness:request') return;
  chrome.runtime.sendMessage(request, (response) => {
    window.postMessage({
      type: 'radius-chrome-tabs-highlight-harness:response',
      id: request.id,
      response,
    }, '*');
  });
});
`,
    'utf8',
  )
  return extensionDir
}

async function seedAuthenticatedRadiusProfile(userDataDir, label) {
  const now = Date.now()
  const sessionId = `sess_${label}`
  await writeFile(
    join(userDataDir, 'native-nux-startup-state.json'),
    JSON.stringify({
      version: 1,
      startedAtMs: now - 10_000,
      completedAtMs: now - 9_000,
    }),
    'utf8',
  )
  await writeFile(
    join(userDataDir, 'workos-auth-session.json'),
    JSON.stringify({
      session: {
        accessToken: fakeWorkOSAccessToken(sessionId),
        refreshToken: `refresh_${label}`,
        user: {
          id: `user_${label}`,
          email: `${label}@example.test`,
          firstName: 'Radius',
          lastName: 'E2E',
        },
        sessionId,
        expiresAt: now + 60 * 60 * 1000,
      },
      pkce: null,
    }),
    'utf8',
  )
}

function discoverPnpmCommand() {
  const candidates = [
    process.env.PNPM,
    '/opt/homebrew/bin/pnpm',
    'pnpm',
  ].filter(Boolean)
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    if (probe.status === 0) return candidate
  }
  return 'pnpm'
}

function launchRadius({ electronPath, userDataDir, cdpPort, vitePort, extensionPath }) {
  const earlySchemes = [
    {
      scheme: 'radius',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ]
  const env = {
    ...process.env,
    BROWSER_SHELL_USER_DATA_DIR: userDataDir,
    BROWSER_SHELL_SKIP_STARTUP_NUX: '1',
    BSHELL_TEST_BRIDGE: '1',
    RADIUS_ELECTRON_EXEC_PATH: electronPath,
    REMOTE_DEBUGGING_PORT: String(cdpPort),
    ELECTRON_ENABLE_LOGGING: '1',
    ELECTRON_CLI_ARGS: JSON.stringify([
      `--remote-debugging-port=${cdpPort}`,
      '--disable-features=CalculateNativeWinOcclusion',
      ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
    ]),
    ELECTRON_EARLY_REGISTER_SCHEMES: JSON.stringify(earlySchemes),
    ELECTRON_OS_CRYPT_APP_NAME: 'Radius Test',
    VITE_DEV_PORT: String(vitePort),
    // These checks read the React shell's <contentview> elements and sidebar
    // rows, which the default AppKit shell does not render; the test bridge
    // lets a launch pick the React shell instead.
    VITE_RADIUS_NATIVE_SHELL: '0',
    VITE_DISABLE_RENDERER_INSTANT_TAB_PREVIEW: '1',
    VITE_INSPECTOR_CHAT_BASE_URL: 'http://localhost:3090',
    RADIUS_AUTH_BYPASS: process.env.RADIUS_AUTH_BYPASS || '1',
    ...(extensionPath ? { BROWSER_SHELL_LOAD_EXTENSION: extensionPath } : {}),
    MAIN_VITE_WORKOS_CLIENT_ID: process.env.MAIN_VITE_WORKOS_CLIENT_ID || 'client_test_current_window_events',
    MAIN_VITE_INSPECTOR_API_BASE_URL: 'http://localhost:3090',
    INSPECTOR_API_BASE_URL: 'http://localhost:3090',
    INSPECTOR_ANTHROPIC_BASE_URL: 'http://localhost:3090/api/anthropic/v1',
    INSPECTOR_CEREBRAS_BASE_URL: 'http://localhost:3090/api/cerebras/v1',
    npm_config_confirm_modules_purge: 'false',
    npm_config_minimum_release_age: '0',
    npm_config_minimumReleaseAge: '0',
    PNPM_CONFIG_CONFIRM_MODULES_PURGE: 'false',
    PNPM_CONFIG_MINIMUM_RELEASE_AGE: '0',
    PNPM_CONFIG_MINIMUMRELEASEAGE: '0',
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_OVERRIDE_DIST_PATH

  const child = spawn(discoverPnpmCommand(), ['dev'], {
    cwd: radiusRoot,
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => { stdout += chunk.toString() })
  child.stderr.on('data', (chunk) => { stderr += chunk.toString() })
  return {
    child,
    output: () => ({ stdout, stderr }),
  }
}

function signalRadiusGroup(child, signal) {
  try {
    process.kill(-child.pid, signal)
  } catch {
    try {
      child.kill(signal)
    } catch {
      // Already gone.
    }
  }
}

async function waitForChildExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return true
  return await new Promise((resolveExit) => {
    const timer = globalThis.setTimeout(() => {
      child.off('exit', onExit)
      resolveExit(false)
    }, timeoutMs)
    const onExit = () => {
      globalThis.clearTimeout(timer)
      resolveExit(true)
    }
    child.once('exit', onExit)
  })
}

// Stop the whole `pnpm dev` process group and, whatever happens, let this node
// process exit afterwards. Two things used to keep a failed test file alive
// forever: `child.killed` only reflects `child.kill()`, never the group signal,
// so the SIGKILL fallback was skipped while the app lingered; and the child's
// stdout/stderr pipes stay open for as long as ANY descendant (a Vite server,
// a codex daemon, an Electron helper) keeps the far end, which is an active
// handle the test runner waits on. Wait for exit with a bound, escalate to
// SIGKILL, then destroy the pipes and unref the child so nothing we spawned can
// hold the runner hostage.
async function stopRadius(app) {
  const child = app?.child
  if (!child?.pid) return
  try {
    signalRadiusGroup(child, 'SIGTERM')
    if (!(await waitForChildExit(child, 8000))) {
      signalRadiusGroup(child, 'SIGKILL')
      await waitForChildExit(child, 4000)
    }
  } finally {
    for (const stream of [child.stdout, child.stderr]) {
      try {
        stream?.removeAllListeners('data')
        stream?.destroy()
      } catch {
        // Best effort.
      }
    }
    try {
      child.unref()
    } catch {
      // Best effort.
    }
  }
}

// Electron may still be flushing its profile (Cache, GPUCache, Local State)
// for a moment after the process group is gone; retry instead of failing the
// test on ENOTEMPTY/EBUSY during teardown.
async function removeUserDataDir(path) {
  await rm(path, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 250,
  })
}

async function waitForCurrentWindowBridge(hostClient) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < APP_READY_TIMEOUT_MS) {
    const ready = await hostClient.evaluate(`Boolean(
      window.__browserShellBenchmark &&
      window.webContents?.onCurrentWindowChanged &&
      window.webContents?.getCurrentWindowSnapshot &&
      window.webContents?.applyTabTransaction
    )`)
    if (ready) return
    await sleep(250)
  }
  throw new Error('Radius current-window bridge did not become ready')
}

function currentWindowSmokeScript(extensionHarnessUrl) {
  return `(${async (extensionHarnessUrl) => {
    const ns = window.webContents
    const nativeBrowser = window.browserShell.nativeBrowser
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const events = []
    const storeSnapshots = []
    const steps = []
    let extensionHarnessTab = null

    const fail = (message, data = {}) => {
      throw new Error(`${message}: ${JSON.stringify(data)}`)
    }
    const arraysEqual = (left, right) => (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => value === right[index])
    )
    const eventSummary = (ids, details) => ({
      ids: [...ids],
      revision: details.revision,
      layoutRevision: details.layoutRevision,
      activeTabId: details.activeTabId ?? null,
      cause: details.cause ?? null,
      states: Array.isArray(details.states)
        ? details.states.map((state) => ({
            id: state.id,
            browserTabId: state.browserTabId,
            browserWindowId: state.browserWindowId,
            pinned: state.pinned,
            highlighted: state.highlighted,
            groupId: state.groupId,
            openerTabId: state.openerTabId,
            metadata: state.metadata,
            frozen: state.frozen,
            discarded: state.discarded,
            needsAttention: state.needsAttention,
            autoDiscardable: state.autoDiscardable,
            materialized: state.materialized,
          }))
        : [],
    })
    const structuralEventSignature = (event) => JSON.stringify({
      ids: event.ids,
      layoutRevision: event.layoutRevision,
      activeTabId: event.activeTabId,
      states: event.states.map((state) => ({
        id: state.id,
        browserTabId: state.browserTabId,
        browserWindowId: state.browserWindowId,
        pinned: state.pinned,
        highlighted: state.highlighted,
        groupId: state.groupId,
        openerTabId: state.openerTabId,
        metadata: state.metadata,
      })),
    })
    const completeEventSignature = (event) => JSON.stringify({
      ids: event.ids,
      layoutRevision: event.layoutRevision,
      activeTabId: event.activeTabId,
      states: event.states,
    })
    const summarizeSnapshot = () => {
      const snapshot = ns.getCurrentWindowSnapshot()
      return {
        ids: [...snapshot.ids],
        revision: snapshot.revision,
        layoutRevision: snapshot.layoutRevision,
        activeTabId: snapshot.activeTabId,
        pinnedIds: snapshot.states.filter((state) => state.pinned === true).map((state) => state.id),
        states: snapshot.states.map((state) => ({
          id: state.id,
          browserTabId: state.browserTabId,
          browserWindowId: state.browserWindowId,
          pinned: state.pinned,
          highlighted: state.highlighted,
          groupId: state.groupId,
        })),
        groups: snapshot.groups.map((group) => ({
          id: group.id,
          groupId: group.groupId,
          index: group.index,
          title: group.title,
          color: group.color,
          collapsed: group.collapsed,
        })),
        validation: snapshot.validation,
      }
    }
    const stateFor = (snapshot, id) => snapshot.states.find((state) => state.id === id)
    const browserTabIdFor = (snapshot, id) => {
      const state = stateFor(snapshot, id)
      return state?.browserTabId ?? id
    }
    const waitForQuietEvents = async (startIndex, beforeRevision) => {
      const startedAt = Date.now()
      let lastCount = events.length
      let lastChangeAt = Date.now()
      while (Date.now() - startedAt < 2500) {
        const newEvents = events.slice(startIndex)
        const freshEvents = newEvents.filter((event) => event.revision > beforeRevision)
        if (events.length !== lastCount) {
          lastCount = events.length
          lastChangeAt = Date.now()
        }
        if (freshEvents.length > 0 && Date.now() - lastChangeAt >= 150) {
          return { newEvents, freshEvents }
        }
        await sleep(25)
      }
      return {
        newEvents: events.slice(startIndex),
        freshEvents: events.slice(startIndex).filter((event) => event.revision > beforeRevision),
      }
    }
    const assertValidSnapshot = (label, snapshot) => {
      if (!snapshot.validation?.valid) {
        fail(`${label} produced invalid native tab model`, {
          issues: snapshot.validation?.issues,
          snapshot,
        })
      }
      const stateIds = snapshot.states.map((state) => state.id)
      if (!arraysEqual(stateIds, snapshot.ids)) {
        fail(`${label} state order does not match ids`, { stateIds, ids: snapshot.ids })
      }
    }
    const assertNativeCurrentWindowEvent = (label, event) => {
      if (event.cause?.source !== 'native') {
        fail(`${label} did not finish with a native current-window event`, { event })
      }
    }
    const callChromeTabsHighlightHarness = async (method, args = []) => {
      if (!extensionHarnessTab) throw new Error('chrome.tabs highlight harness tab is unavailable')
      return await extensionHarnessTab.executeJavaScript(`new Promise((resolve, reject) => {
        const id = 'chrome-tabs-highlight-' + Date.now() + '-' + Math.random();
        const timer = setTimeout(() => {
          window.removeEventListener('message', onMessage);
          reject(new Error('chrome.tabs highlight harness timed out for ${method}'));
        }, 10000);
        function onMessage(event) {
          const message = event.data;
          if (event.source !== window || message?.type !== 'radius-chrome-tabs-highlight-harness:response' || message.id !== id) return;
          clearTimeout(timer);
          window.removeEventListener('message', onMessage);
          if (message.response?.ok !== true) {
            reject(new Error(message.response?.error || 'chrome.tabs highlight harness failed for ${method}'));
            return;
          }
          resolve(message.response.result);
        }
        window.addEventListener('message', onMessage);
        window.postMessage({
          type: 'radius-chrome-tabs-highlight-harness:request',
          id,
          method: ${JSON.stringify(method)},
          args: ${JSON.stringify(args)},
        }, '*');
      })`)
    }
    const runStep = async (label, action, verify, options = {}) => {
      const before = summarizeSnapshot()
      assertValidSnapshot(`${label} before`, before)
      const startIndex = events.length
      const result = await action()
      const { newEvents, freshEvents } = await waitForQuietEvents(startIndex, before.revision)
      const after = summarizeSnapshot()
      assertValidSnapshot(`${label} after`, after)
      if (freshEvents.length < 1 || newEvents.length < 1) {
        fail(`${label} expected at least one dispatched current-window event`, {
          before,
          after,
          newEvents,
          freshEvents,
        })
      }
      if (options.expectSingleEvent === true) {
        const structuralSignatures = new Set(newEvents.map(structuralEventSignature))
        const completeSignatures = new Set(newEvents.map(completeEventSignature))
        if (structuralSignatures.size !== 1 || completeSignatures.size !== newEvents.length) {
          fail(`${label} expected one structural event with no duplicate payloads`, {
            before,
            after,
            newEvents,
            freshEvents,
            structuralEventCount: structuralSignatures.size,
            completeEventCount: completeSignatures.size,
          })
        }
      }
      for (const event of newEvents) {
        if (event.revision <= before.revision) {
          fail(`${label} dispatched a stale current-window revision`, { before, event, newEvents })
        }
      }
      for (let index = 1; index < newEvents.length; index += 1) {
        if (newEvents[index].revision <= newEvents[index - 1].revision) {
          fail(`${label} dispatched non-monotonic current-window revisions`, { newEvents })
        }
      }
      const event = freshEvents[freshEvents.length - 1]
      if (event.revision !== after.revision) {
        fail(`${label} event revision does not match final snapshot`, { event, after })
      }
      if (event.layoutRevision !== after.layoutRevision) {
        fail(`${label} layout revision does not match final snapshot`, { event, after })
      }
      if (!arraysEqual(event.ids, after.ids)) {
        fail(`${label} event ids do not match final snapshot`, { event, after })
      }
      const eventStateIds = event.states.map((state) => state.id)
      if (!arraysEqual(eventStateIds, event.ids)) {
        fail(`${label} event states do not match final ids`, { event, after, eventStateIds })
      }
      if (event.activeTabId !== after.activeTabId) {
        fail(`${label} event active id does not match final snapshot`, { event, after })
      }
      verify?.({ before, after, event, result })
      steps.push({
        label,
        beforeRevision: before.revision,
        firstEventRevision: freshEvents[0].revision,
        eventRevision: event.revision,
        eventCount: newEvents.length,
        freshEventCount: freshEvents.length,
        layoutRevision: event.layoutRevision,
        ids: event.ids,
        activeTabId: event.activeTabId,
        cause: event.cause,
      })
      return { before, after, event, result }
    }

    const setupBeforeIds = new Set(summarizeSnapshot().ids)
    await window.__browserShellBenchmark.openBlankTabs(4)
    await sleep(250)
    const setupAfter = summarizeSnapshot()
    const createdIds = setupAfter.ids.filter((id) => !setupBeforeIds.has(id))
    if (createdIds.length < 4) {
      fail('benchmark setup did not create four smoke tabs', { setupBeforeIds: [...setupBeforeIds], setupAfter, createdIds })
    }
    const [aId, bId, cId, dId] = createdIds.slice(-4)
    const a = ns.fromId(aId, { adopt: true, assumeInCurrentWindow: true })
    const b = ns.fromId(bId, { adopt: true, assumeInCurrentWindow: true })
    const c = ns.fromId(cId, { adopt: true, assumeInCurrentWindow: true })
    const d = ns.fromId(dId, { adopt: true, assumeInCurrentWindow: true })
    if (!a || !b || !c || !d) fail('setup could not resolve all smoke tab handles', { createdIds })
    extensionHarnessTab = d
    await Promise.resolve(d.loadURL(extensionHarnessUrl))
    await sleep(750)
    await window.__browserShellBenchmark.focusTab(a.id)
    await sleep(150)

    const unsubscribe = ns.onCurrentWindowChanged((ids, details) => {
      events.push(eventSummary(ids, details))
    })
    const unsubscribeStore = ns.tabStripStore.subscribe(() => {
      const snapshot = ns.tabStripStore.getSnapshot()
      storeSnapshots.push({
        revision: snapshot.revision,
        layoutRevision: snapshot.layoutRevision,
        ids: [...snapshot.ids],
        activeTabId: snapshot.activeTabId,
        pinnedTabIds: [...snapshot.pinnedTabIds],
      })
    })

    try {
      await runStep(
        'renderer.moveTabs',
        () => ns.moveTabs([c], { placement: { before: a } }),
        ({ after, event }) => {
          if (after.ids.indexOf(c.id) !== after.ids.indexOf(a.id) - 1) {
            fail('renderer.moveTabs did not place c before a', { after, a: a.id, c: c.id })
          }
          assertNativeCurrentWindowEvent('renderer.moveTabs', event)
        },
        { expectSingleEvent: true },
      )

      await runStep('renderer.activate', async () => await window.__browserShellBenchmark.focusTab(b.id), ({ after, event }) => {
        if (after.activeTabId !== b.id || stateFor(after, b.id)?.highlighted !== true) {
          fail('renderer.activate did not make b active', { after, b: b.id })
        }
        assertNativeCurrentWindowEvent('renderer.activate', event)
      })

      await runStep(
        'extension.chrome.tabs.highlight',
        async () => {
          const snapshot = summarizeSnapshot()
          const targetIds = [a.id, b.id]
          const targetIndices = targetIds.map((id) => snapshot.ids.indexOf(id))
          const windowId = stateFor(snapshot, a.id)?.browserWindowId
          if (!Number.isInteger(windowId) || targetIndices.some((index) => index < 0)) {
            fail('extension highlight setup could not resolve target window and indices', {
              snapshot,
              targetIds,
              targetIndices,
              windowId,
            })
          }
          const extensionTabsBefore = await callChromeTabsHighlightHarness('query', [{ windowId }])
          const expectedExtensionTabIds = targetIndices.map((targetIndex) => {
            return extensionTabsBefore.find((tab) => tab.index === targetIndex)?.id ?? null
          })
          if (expectedExtensionTabIds.some((id) => !Number.isInteger(id))) {
            fail('extension highlight setup could not map Radius tab indices to extension tab ids', {
              extensionTabsBefore,
              snapshot,
              targetIds,
              targetIndices,
              windowId,
            })
          }
          await callChromeTabsHighlightHarness('clearEvents')
          const highlightedWindow = await callChromeTabsHighlightHarness('highlight', [{
            windowId,
            tabs: targetIndices,
          }])
          const highlightedTabs = await callChromeTabsHighlightHarness('query', [{ highlighted: true, windowId }])
          const activeTabs = await callChromeTabsHighlightHarness('query', [{ active: true, windowId }])
          return {
            activeTabs,
            expectedExtensionTabIds,
            extensionTabsBefore,
            highlightedTabs,
            highlightedWindow,
            targetIds,
            targetIndices,
            windowId,
          }
        },
        ({ after, event, result }) => {
          const sortedExpectedExtensionTabIds = [...result.expectedExtensionTabIds].sort((left, right) => left - right)
          const sortedHighlightedExtensionTabIds = result.highlightedTabs
            .map((tab) => tab.id)
            .sort((left, right) => left - right)
          if (!arraysEqual(sortedHighlightedExtensionTabIds, sortedExpectedExtensionTabIds)) {
            fail('chrome.tabs.highlight did not select the requested extension tabs', {
              after,
              highlightedTabs: result.highlightedTabs,
              expectedExtensionTabIds: result.expectedExtensionTabIds,
            })
          }
          if (
            result.activeTabs.length !== 1 ||
            !result.expectedExtensionTabIds.includes(result.activeTabs[0]?.id)
          ) {
            fail('chrome.tabs.highlight did not keep one requested tab active', {
              activeTabs: result.activeTabs,
              expectedExtensionTabIds: result.expectedExtensionTabIds,
            })
          }
          const activeTargetIndex = result.expectedExtensionTabIds.indexOf(result.activeTabs[0].id)
          const expectedActiveRadiusTabId = result.targetIds[activeTargetIndex]
          if (after.activeTabId !== expectedActiveRadiusTabId) {
            fail('chrome.tabs.highlight active tab did not match Chromium query state', {
              after,
              activeTabs: result.activeTabs,
              expectedActiveRadiusTabId,
            })
          }
          if (stateFor(after, a.id)?.highlighted !== true || stateFor(after, b.id)?.highlighted !== true) {
            fail('chrome.tabs.highlight did not mark both requested tabs highlighted', {
              after,
              a: a.id,
              b: b.id,
              result,
            })
          }
          if (stateFor(after, c.id)?.highlighted === true || stateFor(after, d.id)?.highlighted === true) {
            fail('chrome.tabs.highlight left an unrequested tab highlighted', {
              after,
              c: c.id,
              d: d.id,
              result,
            })
          }
          const returnedTabs = Array.isArray(result.highlightedWindow?.tabs) ? result.highlightedWindow.tabs : []
          for (const extensionTabId of result.expectedExtensionTabIds) {
            const tab = returnedTabs.find((candidate) => candidate.id === extensionTabId)
            if (tab?.highlighted !== true) {
              fail('chrome.tabs.highlight returned a window without the requested highlighted tab', {
                extensionTabId,
                highlightedWindow: result.highlightedWindow,
              })
            }
          }
          assertNativeCurrentWindowEvent('extension.chrome.tabs.highlight', event)
        },
      )

      let groupId = -1
      await runStep(
        'renderer.groupTabs',
        () => {
          groupId = ns.groupTabs([a, b], { title: 'M3 Smoke', color: 'blue' })
          return groupId
        },
        ({ after, event }) => {
          if (!(groupId > 0)) fail('renderer.groupTabs did not return a native group id', { groupId })
          if (stateFor(after, a.id)?.groupId !== groupId || stateFor(after, b.id)?.groupId !== groupId) {
            fail('renderer.groupTabs did not group a and b', { after, groupId, a: a.id, b: b.id })
          }
          assertNativeCurrentWindowEvent('renderer.groupTabs', event)
        },
        { expectSingleEvent: true },
      )

      await runStep(
        'renderer.moveTabGroup',
        () => ns.moveTabGroup(groupId, 1, a),
        ({ after, event }) => {
          const groupedIds = after.states.filter((state) => state.groupId === groupId).map((state) => state.id)
          if (!groupedIds.includes(a.id) || !groupedIds.includes(b.id)) {
            fail('renderer.moveTabGroup lost group membership', { after, groupId, a: a.id, b: b.id })
          }
          assertNativeCurrentWindowEvent('renderer.moveTabGroup', event)
        },
        { expectSingleEvent: true },
      )

      await runStep(
        'renderer.deleteTabGroup',
        () => ns.deleteTabGroup(groupId, a),
        ({ after, event }) => {
          if (stateFor(after, a.id)?.groupId === groupId || stateFor(after, b.id)?.groupId === groupId) {
            fail('renderer.deleteTabGroup did not clear group membership', { after, groupId, a: a.id, b: b.id })
          }
          if (after.groups.some((group) => group.groupId === groupId)) {
            fail('renderer.deleteTabGroup left the group visible in current-window groups', { after, groupId })
          }
          assertNativeCurrentWindowEvent('renderer.deleteTabGroup', event)
        },
      )

      await runStep(
        'renderer.splitTabs.layout',
        () => ns.splitTabs(a, d, { direction: 'right' }),
        ({ before, after, event, result }) => {
          if (!(after.layoutRevision > before.layoutRevision)) {
            fail('renderer.splitTabs.layout did not advance the layout revision', { before, after, result })
          }
          if (!Array.isArray(result?.slots) || result.slots.length < 1) {
            fail('renderer.splitTabs.layout did not return a layout with slots', { after, result })
          }
          if (event.cause?.source !== 'radius' || event.cause?.label !== 'splitTabs') {
            fail('renderer.splitTabs.layout did not preserve its transaction cause', { event })
          }
        },
      )

      await runStep('renderer.setTabPinned', () => ns.setTabPinned(d, true, { preserveOrder: true }), ({ after }) => {
        if (!after.pinnedIds.includes(d.id) || stateFor(after, d.id)?.pinned !== true) {
          fail('renderer.setTabPinned did not pin d', { after, d: d.id })
        }
      })

      await runStep(
        'renderer.promoteDetachedTab',
        () => {
          const detached = ns.create({
            url: 'about:blank',
            detached: true,
            initiallyHidden: true,
            initialHydration: 'identity',
          })
          const promoted = ns.promoteDetachedTab(detached, {
            active: false,
            index: summarizeSnapshot().ids.length,
            cause: { source: 'radius', label: 'm3.current-window-event-smoke.promote-detached' },
          })
          return { id: promoted.tab.id }
        },
        ({ before, after, event, result }) => {
          if (before.ids.includes(result.id) || !after.ids.includes(result.id)) {
            fail('renderer.promoteDetachedTab did not add the detached tab to the current window', {
              before,
              after,
              result,
            })
          }
          if (stateFor(after, result.id)?.highlighted === true) {
            fail('renderer.promoteDetachedTab unexpectedly highlighted a background promote', { after, result })
          }
          if (
            event.cause?.source !== 'radius' ||
            event.cause?.label !== 'm3.current-window-event-smoke.promote-detached'
          ) {
            fail('renderer.promoteDetachedTab did not preserve its explicit operation cause', { event })
          }
        },
      )

      await runStep(
        'renderer.adoptDetachedTab',
        () => {
          const detached = ns.create({
            url: 'about:blank',
            detached: true,
            initiallyHidden: true,
            initialHydration: 'identity',
          })
          const adopted = ns.adoptTabsIntoCurrentWindow([detached], {
            index: summarizeSnapshot().ids.length,
            cause: { source: 'radius', label: 'm3.current-window-event-smoke.adopt-detached' },
          })
          return {
            adoptedIds: adopted.handles.map((handle) => handle.id),
            id: detached.id,
            snapshotIds: adopted.snapshot.ids,
          }
        },
        ({ before, after, event, result }) => {
          if (before.ids.includes(result.id) || !after.ids.includes(result.id)) {
            fail('renderer.adoptDetachedTab did not add the detached tab to the current window', {
              before,
              after,
              result,
            })
          }
          if (!result.adoptedIds.includes(result.id) || !result.snapshotIds.includes(result.id)) {
            fail('renderer.adoptDetachedTab did not return the adopted tab in its result snapshot', {
              after,
              result,
            })
          }
          if (stateFor(after, result.id)?.highlighted === true) {
            fail('renderer.adoptDetachedTab unexpectedly highlighted a background adoption', { after, result })
          }
          assertNativeCurrentWindowEvent('renderer.adoptDetachedTab', event)
        },
      )

      await runStep(
        'renderer.closeTabs.fast',
        async () => await ns.closeTabs([b], {
          chromePhase: 'fast-if-no-beforeunload',
          snapshotMode: 'full',
          nextActiveTab: a,
          cause: { source: 'radius', label: 'm3.current-window-event-smoke.close' },
        }),
        ({ after, result, event }) => {
          if (after.ids.includes(b.id) || !result.closedTabIds?.includes(b.id)) {
            fail('renderer.closeTabs.fast did not close b', { after, result, b: b.id })
          }
          if (
            event.cause?.source !== 'radius' ||
            event.cause?.label !== 'm3.current-window-event-smoke.close'
          ) {
            fail('renderer.closeTabs.fast did not preserve its explicit operation cause', { event })
          }
        },
      )

      await runStep(
        'nativeBrowser.setPinned.false',
        () => nativeBrowser.setPinned({ tabId: browserTabIdFor(summarizeSnapshot(), d.id), value: false }),
        ({ after }) => {
          if (after.pinnedIds.includes(d.id) || stateFor(after, d.id)?.pinned === true) {
            fail('nativeBrowser.setPinned(false) did not unpin d', { after, d: d.id })
          }
        },
      )

      await runStep(
        'nativeBrowser.move',
        () => nativeBrowser.move({ tabId: browserTabIdFor(summarizeSnapshot(), c.id), index: 0 }),
        ({ after, event }) => {
          if (after.ids.indexOf(c.id) !== 0) {
            fail('nativeBrowser.move did not place c at the start', { after, c: c.id })
          }
          assertNativeCurrentWindowEvent('nativeBrowser.move', event)
        },
      )

      let nativeFacadeGroupId = -1
      await runStep(
        'nativeBrowser.groupTabs',
        async () => {
          const snapshot = summarizeSnapshot()
          const group = await nativeBrowser.groupTabs({
            groupKey: 'm3-native-browser-facade',
            tabIds: [browserTabIdFor(snapshot, a.id), browserTabIdFor(snapshot, c.id)],
            title: 'M3 Native Facade',
            color: 'green',
          })
          nativeFacadeGroupId = group?.id ?? -1
          return group
        },
        ({ after }) => {
          if (!(nativeFacadeGroupId > 0)) {
            fail('nativeBrowser.groupTabs did not return a group id', { nativeFacadeGroupId })
          }
          if (stateFor(after, a.id)?.groupId !== nativeFacadeGroupId || stateFor(after, c.id)?.groupId !== nativeFacadeGroupId) {
            fail('nativeBrowser.groupTabs did not group a and c', {
              after,
              nativeFacadeGroupId,
              a: a.id,
              c: c.id,
            })
          }
        },
      )

      await runStep(
        'nativeBrowser.updateGroup',
        () => nativeBrowser.updateGroup({
          groupKey: 'm3-native-browser-facade',
          title: 'M3 Native Facade Updated',
        }),
        ({ after, event }) => {
          const group = after.groups.find((candidate) => candidate.groupId === nativeFacadeGroupId)
          if (group?.title !== 'M3 Native Facade Updated') {
            fail('nativeBrowser.updateGroup did not update the group title', {
              after,
              nativeFacadeGroupId,
            })
          }
          assertNativeCurrentWindowEvent('nativeBrowser.updateGroup', event)
        },
      )

      await runStep(
        'nativeBrowser.ungroupTabs',
        () => nativeBrowser.ungroupTabs({ groupKey: 'm3-native-browser-facade' }),
        ({ after }) => {
          if (stateFor(after, a.id)?.groupId === nativeFacadeGroupId || stateFor(after, c.id)?.groupId === nativeFacadeGroupId) {
            fail('nativeBrowser.ungroupTabs did not clear group membership', {
              after,
              nativeFacadeGroupId,
              a: a.id,
              c: c.id,
            })
          }
        },
      )

      await runStep(
        'nativeBrowser.close',
        () => nativeBrowser.close({ tabId: browserTabIdFor(summarizeSnapshot(), c.id) }),
        ({ after, result, event }) => {
          if (after.ids.includes(c.id) || result !== true) {
            fail('nativeBrowser.close did not close c', { after, result, c: c.id })
          }
          if (
            event.cause?.source !== 'radius' ||
            event.cause?.label !== 'browserShell.nativeBrowser.close'
          ) {
            fail('nativeBrowser.close did not preserve its explicit operation cause', { event })
          }
        },
      )
    } finally {
      unsubscribe()
      unsubscribeStore()
    }

    const revisions = events.map((event) => event.revision)
    for (let index = 1; index < revisions.length; index += 1) {
      if (revisions[index] <= revisions[index - 1]) {
        fail('current-window event revisions are not strictly monotonic', { revisions, events })
      }
    }

    return {
      setupIds: { a: a.id, b: b.id, c: c.id, d: d.id },
      steps,
      events,
      storeSnapshots,
      finalSnapshot: summarizeSnapshot(),
    }
  }})(${JSON.stringify(extensionHarnessUrl)})`
}

function liveRestoreClosedBehindSplitSmokeScript() {
  const oldUrl = `data:text/html,${encodeURIComponent(`
    <!doctype html><title>Radius closed tab behind split</title>
    <body style="margin:0;background:#171717;color:#ffef00"><h1>OLD CLOSED TAB</h1></body>
  `)}`
  const leftUrl = `data:text/html,${encodeURIComponent(`
    <!doctype html><title>Radius left split</title>
    <body style="margin:0;background:#d2f5ff"><h1>LEFT SPLIT</h1></body>
  `)}`
  const rightUrl = `data:text/html,${encodeURIComponent(`
    <!doctype html><title>Radius right split</title>
    <body style="margin:0;background:#ffebf0"><h1>RIGHT SPLIT</h1></body>
  `)}`

  return `(${async ({ oldUrl, leftUrl, rightUrl }) => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const bridge = window.__browserShellBenchmark
    const ns = window.webContents
    const opened = await bridge.openTabSet({
      activeUrl: oldUrl,
      backgroundUrls: [leftUrl, rightUrl],
      forceNewActive: true,
      timeoutMs: 30_000,
    })
    const oldId = opened.activeTabId
    const [leftId, rightId] = opened.backgroundTabIds
    if (!oldId || !leftId || !rightId) {
      throw new Error(`failed to create closed-behind-split fixtures: ${JSON.stringify(opened)}`)
    }

    const oldHandle = ns.fromId(oldId, { adopt: true, assumeInCurrentWindow: true })
    if (!oldHandle) throw new Error(`failed to adopt old tab ${oldId}`)
    await bridge.focusTab(leftId)
    const split = await bridge.splitActiveWithTabs([rightId])
    const splitIds = split.leaves.map((leaf) => leaf.tabId)
    if (!splitIds.includes(leftId) || !splitIds.includes(rightId)) {
      throw new Error(`failed to form expected split: ${JSON.stringify(split)}`)
    }

    await bridge.focusTab(oldId)
    await bridge.closeTabs([oldId])
    await sleep(250)
    const afterClose = ns.getCurrentWindowSnapshot()
    if (afterClose.ids.includes(oldId)) {
      throw new Error(`closed tab remained in current-window model: ${JSON.stringify(afterClose)}`)
    }

    await bridge.runShortcut('tabs.reopen-closed')
    const restoreDeadline = Date.now() + 15_000
    while (!document.querySelector(`[data-tab-id="${oldId}"]`) && Date.now() < restoreDeadline) {
      await sleep(50)
    }

    const restoredHandle = ns.fromId(oldId, { hydrate: false })
    const targetUrl = 'data:text/html,<title>Radius restored navigation</title><body>restored</body>'
    const navigationEvents = []
    restoredHandle.addEventListener('did-navigate', () => navigationEvents.push(restoredHandle.url))
    restoredHandle.loadURL(targetUrl)
    const navigationDeadline = Date.now() + 5_000
    while ((restoredHandle.url !== targetUrl || !navigationEvents.includes(targetUrl)) && Date.now() < navigationDeadline) {
      await sleep(25)
    }
    const observedUrl = restoredHandle.url
    const afterRestore = ns.getCurrentWindowSnapshot()

    return {
      oldId,
      leftId,
      rightId,
      splitIds,
      afterCloseIds: afterClose.ids,
      afterCloseValidation: afterClose.validation,
      afterRestoreIds: afterRestore.ids,
      afterRestoreValidation: afterRestore.validation,
      restoredSameId: afterRestore.ids.includes(oldId),
      splitSurvived: afterRestore.layout.slots.some((slot) => slot.root.kind === 'split'),
      restoredUrl: observedUrl,
      targetUrl,
      navigationEvents,
    }
  }})(${JSON.stringify({ oldUrl, leftUrl, rightUrl })})`
}

function consecutiveRightSplitsSmokeScript() {
  const firstUrl = `data:text/html,${encodeURIComponent(`
    <!doctype html><title>Radius split first</title>
    <style>html,body{margin:0;width:100%;height:100%;background:rgb(210,20,80);color:white}</style>
    <h1 id="paint-marker">FIRST PANE PAINT MARKER</h1>
  `)}`

  return `(${async ({ firstUrl }) => {
    const bridge = window.__browserShellBenchmark
    const ns = window.webContents
    const samplePane = async (tabId) => {
      const handle = ns.fromId(tabId, { adopt: true, assumeInCurrentWindow: true })
      if (!handle) throw new Error(`failed to adopt pane ${tabId}`)
      let page = null
      const pageDeadline = Date.now() + 5_000
      while (Date.now() < pageDeadline) {
        page = await handle.executeJavaScript(`(() => ({
          bodyBackground: document.body ? getComputedStyle(document.body).backgroundColor : null,
          bodyText: document.body?.innerText ?? '',
          documentVisibility: document.visibilityState,
          innerWidth,
          innerHeight
        }))()`)
        if (page?.bodyBackground) break
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      const bytes = await handle.capturePage()
      let paint = null
      if (bytes?.length) {
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
        const canvas = document.createElement('canvas')
        canvas.width = bitmap.width
        canvas.height = bitmap.height
        const context = canvas.getContext('2d')
        context.drawImage(bitmap, 0, 0)
        paint = {
          center: Array.from(context.getImageData(
            Math.max(0, Math.floor(bitmap.width / 2)),
            Math.max(0, Math.floor(bitmap.height / 2)),
            1,
            1,
          ).data),
          height: bitmap.height,
          width: bitmap.width,
        }
        bitmap.close()
      }
      const view = Array.from(document.querySelectorAll('contentview'))
        .find((candidate) => candidate.webContents?.id === tabId)
      const rect = view?.getBoundingClientRect()
      return {
        boundToViewport: handle.boundToViewport,
        page,
        pageVisible: handle.pageVisible,
        paint,
        pngByteLength: bytes?.length ?? 0,
        surface: handle.getBrowserSurfaceDiagnostics(),
        viewport: view ? {
          boundWebContentsId: view.getBoundWebContentsId?.() ?? view.webContents?.id ?? null,
          diagnostics: view.getGuestDiagnostics?.() ?? null,
          height: Math.round(rect.height),
          width: Math.round(rect.width),
          x: Math.round(rect.x),
          y: Math.round(rect.y),
        } : null,
        viewportVisible: handle.viewportVisible,
      }
    }
    const opened = await bridge.openTabSet({
      activeUrl: firstUrl,
      backgroundUrls: [],
      forceNewActive: true,
      timeoutMs: 30_000,
    })
    const firstId = opened.activeTabId
    if (!firstId) {
      throw new Error(`failed to create consecutive-split fixtures: ${JSON.stringify(opened)}`)
    }

    const beforeSplit = await samplePane(firstId)
    bridge.clearDiagnostics()
    const firstSplit = await bridge.splitActiveWithNewTabs(1)
    const afterFirstSplit = await samplePane(firstId)
    const split = await bridge.splitActiveWithNewTabs(1)
    const afterSecondSplit = await samplePane(firstId)
    const splitLeafIds = split.leaves.map((leaf) => leaf.tabId)
    const [observedFirstId, secondId, thirdId] = splitLeafIds
    if (observedFirstId !== firstId || !secondId || !thirdId) {
      throw new Error(`failed to form three consecutive right panes: ${JSON.stringify(split)}`)
    }
    const snapshot = ns.getCurrentWindowSnapshot()
    const flattenTabIds = (node) => node.kind === 'leaf'
      ? [node.tabId]
      : node.children.flatMap(flattenTabIds)
    const expectedIds = [firstId, secondId, thirdId]
    const targetSlot = snapshot.layout.slots.find((slot) => {
      const ids = flattenTabIds(slot.root)
      return expectedIds.every((id) => ids.includes(id))
    })

    return {
      firstId,
      secondId,
      thirdId,
      splitLeafIds,
      targetSlotLeafIds: targetSlot ? flattenTabIds(targetSlot.root) : [],
      targetSlotId: targetSlot?.id ?? null,
      activeSlotId: snapshot.layout.activeSlotId,
      focusedCellId: snapshot.layout.focusedCellId,
      activeTabId: snapshot.activeTabId,
      afterFirstSplit,
      afterSecondSplit,
      beforeSplit,
      contentViewportEvents: bridge.diagnostics().events.filter((event) => (
        event.name.includes('contentViewport') &&
        Number(event.detail?.webContentsId ?? event.detail?.requestedWebContentsId) === firstId
      )),
      firstSplitLeafIds: firstSplit.leaves.map((leaf) => leaf.tabId),
      validation: snapshot.validation,
      parity: ns.getCurrentWindowNativeTabModelParity(),
    }
  }})(${JSON.stringify({ firstUrl })})`
}

function adjacentSlotShortcutSmokeScript() {
  const urls = ['first', 'second', 'third', 'fourth'].map((name) =>
    `data:text/html,${encodeURIComponent(`<!doctype html><title>${name}</title><h1>${name}</h1>`)}`)
  return `(${async ({ urls }) => {
    const bridge = window.__browserShellBenchmark
    const ns = window.webContents
    const opened = await bridge.openTabSet({
      activeUrl: urls[0],
      backgroundUrls: urls.slice(1),
      forceNewActive: false,
      timeoutMs: 30_000,
    })
    const firstId = opened.activeTabId
    const [secondId, thirdId, fourthId] = opened.backgroundTabIds
    if (!firstId || !secondId || !thirdId || !fourthId) {
      throw new Error(`failed to create adjacent-slot fixtures: ${JSON.stringify(opened)}`)
    }

    const split = await bridge.splitActiveWithTabs([secondId])
    const secondLeaf = split.leaves.find((leaf) => leaf.tabId === secondId)
    if (!secondLeaf) throw new Error(`split did not contain second pane: ${JSON.stringify(split)}`)
    await bridge.focusSplitCell(secondLeaf.cellId)
    await bridge.focusTab(thirdId)
    bridge.clearDiagnostics()

    const previous = await bridge.runShortcut('tabs.previous')
    const afterPrevious = ns.getCurrentWindowSnapshot()
    const previousActive = previous.find((tab) => tab.active)?.tabId ?? null

    const burst = await bridge.runShortcut('tabs.next', 4)
    const afterBurst = ns.getCurrentWindowSnapshot()
    const burstActive = burst.find((tab) => tab.active)?.tabId ?? null

    const numberedFirst = await bridge.runShortcut('tabs.select-1')
    const afterNumberedFirst = ns.getCurrentWindowSnapshot()
    const numberedSecond = await bridge.runShortcut('tabs.select-2')
    const numberedLast = await bridge.runShortcut('tabs.select-9')
    const numberedUnavailable = await bridge.runShortcut('tabs.select-8')
    const afterNumberedUnavailable = ns.getCurrentWindowSnapshot()
    const diagnostics = bridge.diagnostics()
    const nativeActivationDurations = diagnostics.events
      .filter((event) => event.name === 'switchAdjacentTabSlot.nativeActivation')
      .map((event) => event.durationMs)
      .filter((duration) => typeof duration === 'number')
    const totalDurations = diagnostics.events
      .filter((event) => event.name === 'switchAdjacentTabSlot.total')
      .map((event) => event.durationMs)
      .filter((duration) => typeof duration === 'number')
    const indexedNativeActivationDurations = diagnostics.events
      .filter((event) => event.name === 'switchIndexedTabSlot.nativeActivation')
      .map((event) => event.durationMs)
      .filter((duration) => typeof duration === 'number')

    return {
      firstId,
      secondId,
      thirdId,
      fourthId,
      secondCellId: secondLeaf.cellId,
      previousActive,
      previousNativeActive: afterPrevious.activeTabId,
      previousFocusedCellId: afterPrevious.layout.focusedCellId,
      burstActive,
      burstNativeActive: afterBurst.activeTabId,
      burstFocusedCellId: afterBurst.layout.focusedCellId,
      numberedFirstActive: numberedFirst.find((tab) => tab.active)?.tabId ?? null,
      numberedFirstNativeActive: afterNumberedFirst.activeTabId,
      numberedFirstFocusedCellId: afterNumberedFirst.layout.focusedCellId,
      numberedSecondActive: numberedSecond.find((tab) => tab.active)?.tabId ?? null,
      numberedLastActive: numberedLast.find((tab) => tab.active)?.tabId ?? null,
      numberedUnavailableActive: numberedUnavailable.find((tab) => tab.active)?.tabId ?? null,
      numberedUnavailableNativeActive: afterNumberedUnavailable.activeTabId,
      nativeActivationDurations,
      indexedNativeActivationDurations,
      totalDurations,
      validation: afterBurst.validation,
      parity: ns.getCurrentWindowNativeTabModelParity(),
    }
  }})(${JSON.stringify({ urls })})`
}

function tabSwitchViewportHandoffSmokeScript() {
  const urls = ['first', 'second', 'third'].map((name, index) =>
    `data:text/html,${encodeURIComponent(`<!doctype html><title>${name}</title><body style="margin:0;background:rgb(${40 + index * 70},${80 + index * 40},${160 - index * 50})"><h1>${name}</h1></body>`)}`
  )
  return `(${async ({ urls }) => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const bridge = window.__browserShellBenchmark
    const ns = window.webContents
    const opened = await bridge.openTabSet({
      activeUrl: urls[0],
      backgroundUrls: urls.slice(1),
      forceNewActive: true,
      timeoutMs: 30_000,
    })
    const firstId = opened.activeTabId
    const [secondId, thirdId] = opened.backgroundTabIds
    if (!firstId || !secondId || !thirdId) {
      throw new Error(`failed to create viewport handoff fixtures: ${JSON.stringify(opened)}`)
    }

    await bridge.focusTab(firstId)
    bridge.clearDiagnostics()
    const sequence = [secondId, thirdId, firstId, secondId, firstId]
    // Native activateTab promotes the target holder into the reused viewport
    // before the renderer updates the element's JS handle. The subsequent
    // renderer bind therefore replaces the already-presented target with
    // itself, rather than observing the previously selected holder.
    const expectedPreviousIds = [...sequence]
    const steps = []
    for (const targetId of sequence) {
      await bridge.focusTab(targetId)
      await sleep(120)
      const snapshot = ns.getCurrentWindowSnapshot()
      const views = Array.from(document.querySelectorAll('contentview'))
      steps.push({
        targetId,
        activeTabId: snapshot.activeTabId,
        boundIds: views.map((view) => view.getBoundWebContentsId?.() ?? view.webContents?.id ?? null),
      })
    }

    const events = bridge.diagnostics().events
    const binds = events
      .filter((event) => event.name === 'contentViewport.bind.nativeDiagnostics')
      .map((event) => ({
        webContentsId: event.detail?.webContentsId ?? null,
        previousWebContentsId: event.detail?.previousWebContentsId ?? null,
      }))
    const unbinds = events.filter((event) => event.name === 'contentViewport.unbindWebContents')
    const snapshot = ns.getCurrentWindowSnapshot()
    return {
      binds,
      expectedPreviousIds,
      firstId,
      secondId,
      sequence,
      steps,
      thirdId,
      unbindCount: unbinds.length,
      validation: snapshot.validation,
      parity: ns.getCurrentWindowNativeTabModelParity(),
    }
  }})(${JSON.stringify({ urls })})`
}

function sidebarSelectionPresentationSetupScript() {
  const urls = ['first', 'second', 'third'].map((name, index) =>
    `data:text/html,${encodeURIComponent(`<!doctype html><title>${name}</title><body style="margin:0;background:rgb(${40 + index * 70},${80 + index * 40},${160 - index * 50})"><h1>${name}</h1></body>`)}`
  )
  return `(${async ({ urls }) => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const bridge = window.__browserShellBenchmark
    const opened = await bridge.openTabSet({
      activeUrl: urls[0],
      backgroundUrls: urls.slice(1),
      forceNewActive: true,
      timeoutMs: 30_000,
    })
    const sourceId = opened.activeTabId
    const targetId = opened.backgroundTabIds[0]
    if (!sourceId || !targetId) throw new Error('failed to create sidebar selection fixtures')
    await bridge.focusTab(sourceId)
    await sleep(150)
    const target = document.querySelector(`.tabs-sidebar__tab[data-tab-id="${targetId}"]`)
    if (!(target instanceof window.HTMLElement)) throw new Error(`missing sidebar target ${targetId}`)
    const rect = target.getBoundingClientRect()
    window.__radiusSidebarSelectionTransitionEvents = []
    window.__radiusSidebarSelectionTiming = { pointerDownAt: null, targetActiveAt: null }
    document.addEventListener('pointerdown', (event) => {
      if (!(event.target instanceof window.Element) || !event.target.closest(`[data-tab-id="${targetId}"]`)) return
      window.__radiusSidebarSelectionTiming.pointerDownAt = window.performance.now()
    }, { capture: true, once: true })
    const activeObserver = new window.MutationObserver(() => {
      if (target.getAttribute('data-active') !== 'true') return
      window.__radiusSidebarSelectionTiming.targetActiveAt = window.performance.now()
      activeObserver.disconnect()
    })
    activeObserver.observe(target, { attributes: true, attributeFilter: ['data-active'] })
    for (const element of document.querySelectorAll('.tabs-sidebar__tab, .tabs-sidebar__pinned-tab')) {
      element.addEventListener('transitionrun', (event) => {
        if (event.target !== element) return
        window.__radiusSidebarSelectionTransitionEvents.push({
          propertyName: event.propertyName,
          tabId: Number(element.getAttribute('data-tab-id')) || null,
          type: event.type,
        })
      }, { once: false })
    }
    bridge.clearDiagnostics()
    return {
      hitTabId: Number(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.closest('[data-tab-id]')?.getAttribute('data-tab-id')) || null,
      point: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
      sourceId,
      targetId,
    }
  }})(${JSON.stringify({ urls })})`
}

function sidebarSelectionPresentationReadScript(sourceId, targetId) {
  return `(() => {
    const bridge = window.__browserShellBenchmark
    const source = document.querySelector('.tabs-sidebar__tab[data-tab-id="${sourceId}"]')
    const target = document.querySelector('.tabs-sidebar__tab[data-tab-id="${targetId}"]')
    const targetStyle = target instanceof HTMLElement ? getComputedStyle(target) : null
    const events = bridge.diagnostics().events
    return {
      activeTabId: window.webContents.getCurrentWindowSnapshot().activeTabId,
      activeElements: Array.from(document.querySelectorAll('[data-active="true"][data-tab-id]')).map((element) => ({
        className: element.className,
        tabId: Number(element.getAttribute('data-tab-id')) || null,
      })),
      rows: Array.from(document.querySelectorAll('.tabs-sidebar [data-tab-id]')).map((element) => ({
        active: element.getAttribute('data-active'),
        className: element.className,
        tabId: Number(element.getAttribute('data-tab-id')) || null,
      })),
      sourceId: ${sourceId},
      targetId: ${targetId},
      selectionLatencyMs:
        Number.isFinite(window.__radiusSidebarSelectionTiming?.pointerDownAt) &&
        Number.isFinite(window.__radiusSidebarSelectionTiming?.targetActiveAt)
          ? window.__radiusSidebarSelectionTiming.targetActiveAt - window.__radiusSidebarSelectionTiming.pointerDownAt
          : null,
      sourceActive: source?.getAttribute('data-active') ?? null,
      targetActive: target?.getAttribute('data-active') ?? null,
      transitionDuration: targetStyle?.transitionDuration ?? null,
      transitionProperty: targetStyle?.transitionProperty ?? null,
      transitionEvents: window.__radiusSidebarSelectionTransitionEvents ?? [],
      switchStarts: events
        .filter((event) => event.name === 'switchTab.start')
        .map((event) => event.detail ?? null),
      switchStartCount: events.filter((event) => event.name === 'switchTab.start').length,
      switchTotalCount: events.filter((event) => event.name === 'switchTab.total').length,
    }
  })()`
}

function tabGroupLifecycleSmokeScript() {
  const urls = ['first', 'second', 'third', 'fourth'].map((name) =>
    `data:text/html,${encodeURIComponent(`<!doctype html><title>${name}</title><h1>${name}</h1>`)}`)
  return `(${async ({ urls }) => {
    const bridge = window.__browserShellBenchmark
    const ns = window.webContents
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const opened = await bridge.openTabSet({
      activeUrl: urls[0],
      backgroundUrls: urls.slice(1),
      forceNewActive: false,
      timeoutMs: 30_000,
    })
    const firstId = opened.activeTabId
    const [secondId, thirdId, fourthId] = opened.backgroundTabIds
    if (!firstId || !secondId || !thirdId || !fourthId) {
      throw new Error(`failed to create group fixtures: ${JSON.stringify(opened)}`)
    }

    const ordinaryGroupId = bridge.createGroupWithTab(secondId, { name: 'Ordinary Group' })
    const addedOrdinary = await bridge.addTabToGroup(fourthId, ordinaryGroupId, 0)

    const projectGroupId = bridge.createGroupWithTab(thirdId, {
      name: 'Project Group',
      kind: 'project-chat',
      projectId: 'project:e2e-group-lifecycle',
      pinned: true,
    })
    await bridge.ungroupTab(thirdId)

    let emptyProjectGroup = null
    for (let poll = 0; poll < 100; poll += 1) {
      emptyProjectGroup = bridge.tabGroups().find((group) => group.id === projectGroupId) ?? null
      if (emptyProjectGroup?.tabIds.length === 0 && emptyProjectGroup.nativeGroupId === undefined) break
      await sleep(25)
    }
    const afterUngroupSnapshot = ns.getCurrentWindowSnapshot()

    const addedProject = await bridge.addTabToGroup(firstId, projectGroupId, 0)
    const createdProjectTabId = await bridge.addTabToGroupRight(projectGroupId)
    const secondOrdinaryGroupId = bridge.createGroupWithTab(thirdId, { name: 'Second Ordinary Group' })
    await bridge.reorderTabGroup(secondOrdinaryGroupId, 2)
    const afterReorderSnapshot = ns.getCurrentWindowSnapshot()
    await sleep(200)

    const snapshot = ns.getCurrentWindowSnapshot()
    const groups = bridge.tabGroups()
    const ordinaryGroup = groups.find((group) => group.id === ordinaryGroupId) ?? null
    const secondOrdinaryGroup = groups.find((group) => group.id === secondOrdinaryGroupId) ?? null
    const projectGroup = groups.find((group) => group.id === projectGroupId) ?? null
    const nativeGroups = snapshot.groups.map((group) => ({
      groupId: Number(group.groupId ?? group.id),
      index: group.index,
      placement: group.metadata?.electronPersistentTabGroupPlacement ?? null,
      title: group.title,
    }))
    const nativeMemberIds = (nativeGroupId) => snapshot.states
      .filter((state) => state.groupId === nativeGroupId)
      .map((state) => state.id)

    return {
      addedOrdinary,
      addedProject,
      afterUngroupNativeGroups: afterUngroupSnapshot.groups,
      afterUngroupStates: afterUngroupSnapshot.states.map((state) => ({ id: state.id, groupId: state.groupId })),
      afterReorderGroups: afterReorderSnapshot.groups,
      afterReorderIds: afterReorderSnapshot.ids,
      createdProjectTabId,
      emptyProjectGroup,
      firstId,
      secondId,
      secondOrdinaryGroup,
      thirdId,
      fourthId,
      ids: snapshot.ids,
      nativeGroups,
      ordinaryGroup,
      ordinaryNativeMemberIds: ordinaryGroup?.nativeGroupId
        ? nativeMemberIds(ordinaryGroup.nativeGroupId)
        : [],
      projectGroup,
      projectNativeMemberIds: projectGroup?.nativeGroupId
        ? nativeMemberIds(projectGroup.nativeGroupId)
        : [],
      validation: snapshot.validation,
      parity: ns.getCurrentWindowNativeTabModelParity(),
    }
  }})(${JSON.stringify({ urls })})`
}

function attachedProjectGroupUngroupSmokeScript() {
  return `(${async () => {
    const bridge = window.__browserShellBenchmark
    const ns = window.webContents
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const initialTabs = bridge.snapshot()
    const originalTabId = initialTabs.find((tab) => tab.active)?.tabId ?? initialTabs[0]?.tabId ?? null
    if (!originalTabId) throw new Error('missing initial tab')

    const capture = (label) => {
      const snapshot = ns.getCurrentWindowSnapshot()
      return {
        label,
        ids: [...snapshot.ids],
        activeTabId: snapshot.activeTabId,
        groups: bridge.tabGroups().map((group) => ({
          id: group.id,
          kind: group.kind ?? null,
          nativeGroupId: group.nativeGroupId ?? null,
          pinned: group.pinned === true,
          projectId: group.projectId ?? null,
          tabIds: [...group.tabIds],
        })),
        nativeGroups: snapshot.groups.map((group) => {
          const nativeGroupId = Number(group.groupId ?? group.id)
          return {
            id: nativeGroupId,
            index: group.index,
            memberIds: snapshot.states
              .filter((state) => state.groupId === nativeGroupId)
              .map((state) => state.id),
          }
        }),
        rows: Array.from(document.querySelectorAll('.tabs-sidebar [data-row-kind]')).map((row) => ({
          groupId: row.getAttribute('data-group-id'),
          kind: row.getAttribute('data-row-kind'),
          tabId: Number(row.querySelector('[data-tab-id]')?.getAttribute('data-tab-id')) || null,
          top: Math.round(row.getBoundingClientRect().top),
        })),
        validation: snapshot.validation,
        parity: ns.getCurrentWindowNativeTabModelParity(),
      }
    }

    await bridge.attachProjectToNewtab({
      browserTabId: originalTabId,
      projectPath: '/tmp/radius-e2e-attached-project-group',
      projectLabel: 'Attached Project',
    })
    await sleep(120)
    const attached = capture('attached')
    const projectGroup = attached.groups.find((group) => group.projectId) ?? null
    if (!projectGroup) throw new Error('project group was not created')

    const addSamples = []
    const addPromise = bridge.addTabToGroupRightFromUi(projectGroup.id)
    for (let index = 0; index < 20; index += 1) {
      await sleep(10)
      addSamples.push(capture(`add-${index}`))
    }
    const addedTabId = await addPromise
    if (!addedTabId) throw new Error('project tab was not added')
    await sleep(120)
    const afterAdd = capture('after-add')

    const removeSamples = []
    const removePromise = bridge.ungroupTab(addedTabId)
    for (let index = 0; index < 30; index += 1) {
      await sleep(10)
      removeSamples.push(capture(`remove-${index}`))
    }
    await removePromise
    await sleep(180)
    const afterRemove = capture('after-remove')

    const secondAddedTabId = await bridge.addTabToGroupRightFromUi(projectGroup.id)
    if (!secondAddedTabId) throw new Error('second project tab was not added')
    await sleep(120)
    const beforeRemovingOriginal = capture('before-removing-original')
    const removeOriginalSamples = []
    const removeOriginalPromise = bridge.ungroupTab(originalTabId)
    for (let index = 0; index < 30; index += 1) {
      await sleep(10)
      removeOriginalSamples.push(capture(`remove-original-${index}`))
    }
    await removeOriginalPromise
    await sleep(180)
    const afterRemovingOriginal = capture('after-removing-original')

    const regroupedOriginal = await bridge.addTabToGroup(
      originalTabId,
      projectGroup.id,
      projectGroup.tabIds.length,
    )
    if (!regroupedOriginal) throw new Error('original project tab was not regrouped')
    const dragAddedTabId = await bridge.addTabToGroupRightFromUi(projectGroup.id)
    if (!dragAddedTabId) throw new Error('drag project tab was not added')
    await sleep(120)
    const beforeDraggingAdded = capture('before-dragging-added')
    const dragAddedSamples = []
    const dragAddedPromise = bridge.moveTabToSidebarSlot(
      [dragAddedTabId],
      Math.max(0, beforeDraggingAdded.ids.length - 1),
      null,
    )
    for (let index = 0; index < 30; index += 1) {
      await sleep(10)
      dragAddedSamples.push(capture(`drag-added-${index}`))
    }
    const dragAddedResult = await dragAddedPromise
    await sleep(180)
    const afterDraggingAdded = capture('after-dragging-added')

    const detachProjectSamples = []
    const detachProjectPromise = bridge.detachProjectFromNewtab(originalTabId)
    for (let index = 0; index < 30; index += 1) {
      await sleep(10)
      detachProjectSamples.push(capture(`detach-project-${index}`))
    }
    await detachProjectPromise
    await sleep(180)
    const afterDetachingProject = capture('after-detaching-project')

    return {
      addedTabId,
      addSamples,
      afterAdd,
      afterDraggingAdded,
      afterDetachingProject,
      afterRemove,
      afterRemovingOriginal,
      attached,
      beforeDraggingAdded,
      beforeRemovingOriginal,
      dragAddedResult,
      dragAddedSamples,
      dragAddedTabId,
      detachProjectSamples,
      originalTabId,
      projectGroupId: projectGroup.id,
      removeOriginalSamples,
      removeSamples,
      secondAddedTabId,
    }
  }})()`
}

function attachedProjectGroupCloseAddedTabSmokeScript() {
  return `(${async () => {
    const bridge = window.__browserShellBenchmark
    const ns = window.webContents
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const initialTabs = bridge.snapshot()
    const originalTabId = initialTabs.find((tab) => tab.active)?.tabId ?? initialTabs[0]?.tabId ?? null
    if (!originalTabId) throw new Error('missing initial tab')

    await bridge.attachProjectToNewtab({
      browserTabId: originalTabId,
      projectPath: '/tmp/radius-e2e-close-added-project-tab',
      projectLabel: 'Close Added Project Tab',
    })
    await sleep(120)
    const attachedGroup = bridge.tabGroups().find((group) => group.projectId) ?? null
    if (!attachedGroup) throw new Error('project group was not created')

    const addedTabId = await bridge.addTabToGroupRightFromUi(attachedGroup.id)
    if (!addedTabId) throw new Error('project tab was not added')
    await sleep(160)
    const events = []
    const unsubscribe = ns.onCurrentWindowSnapshotChanged((snapshot) => {
      events.push({
        activeTabId: snapshot.activeTabId ?? null,
        cause: snapshot.cause ?? null,
        ids: [...snapshot.ids],
        revision: snapshot.revision,
      })
    })
    const beforeSnapshot = ns.getCurrentWindowSnapshot()
    await bridge.closeTabs([addedTabId])
    await sleep(220)
    unsubscribe()
    const afterSnapshot = ns.getCurrentWindowSnapshot()
    const captureRows = () => Array.from(document.querySelectorAll('.tabs-sidebar [data-row-kind]')).map((row) => {
      const rect = row.getBoundingClientRect()
      const style = window.getComputedStyle(row)
      return {
        display: style.display,
        groupId: row.getAttribute('data-group-id'),
        height: Math.round(rect.height),
        hidden: row.hidden,
        kind: row.getAttribute('data-row-kind'),
        opacity: style.opacity,
        tabId: Number(row.querySelector('[data-tab-id]')?.getAttribute('data-tab-id')) || null,
        visibility: style.visibility,
        width: Math.round(rect.width),
      }
    })
    const afterCloseRows = captureRows()
    const shortcutAddedTabId = await bridge.addTabToGroupRightFromUi(attachedGroup.id)
    if (!shortcutAddedTabId) throw new Error('project tab for shortcut close was not added')
    await sleep(160)
    await bridge.focusTab(shortcutAddedTabId)
    const beforeShortcutSnapshot = ns.getCurrentWindowSnapshot()
    const shortcutEvents = []
    const unsubscribeShortcut = ns.onCurrentWindowSnapshotChanged((snapshot) => {
      shortcutEvents.push({
        activeTabId: snapshot.activeTabId ?? null,
        cause: snapshot.cause ?? null,
        ids: [...snapshot.ids],
        revision: snapshot.revision,
      })
    })
    await bridge.runShortcut('tabs.close', 1)
    await sleep(220)
    unsubscribeShortcut()
    const afterShortcutSnapshot = ns.getCurrentWindowSnapshot()
    const summarizeSnapshot = (snapshot) => ({
      activeTabId: snapshot.activeTabId ?? null,
      ids: [...snapshot.ids],
      persistentIds: snapshot.states.map((state) => ({
        id: state.id,
        persistentId: state.metadata?.electronPersistentTab?.id ?? null,
        url: state.url,
      })),
      revision: snapshot.revision,
    })
    const groups = bridge.tabGroups().map((group) => ({
      id: group.id,
      projectId: group.projectId ?? null,
      tabIds: [...group.tabIds],
    }))
    const rows = captureRows()
    return {
      addedTabId,
      afterClose: summarizeSnapshot(afterSnapshot),
      afterCloseRows,
      afterShortcutClose: summarizeSnapshot(afterShortcutSnapshot),
      beforeClose: summarizeSnapshot(beforeSnapshot),
      beforeShortcutClose: summarizeSnapshot(beforeShortcutSnapshot),
      events,
      groups,
      originalTabId,
      rows,
      shortcutAddedTabId,
      shortcutEvents,
      tabs: bridge.snapshot(),
      parity: ns.getCurrentWindowNativeTabModelParity(),
    }
  }})()`
}

function tabGroupClosePermutationSmokeScript() {
  const urls = Array.from({ length: 9 }, (_, index) =>
    `data:text/html,${encodeURIComponent(`<!doctype html><title>close-${index + 1}</title><h1>close-${index + 1}</h1>`)}`
  )
  return `(${async ({ urls }) => {
    const bridge = window.__browserShellBenchmark
    const ns = window.webContents
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const opened = await bridge.openTabSet({
      activeUrl: urls[0],
      backgroundUrls: urls.slice(1),
      forceNewActive: false,
      timeoutMs: 30_000,
    })
    const [firstId, secondId, thirdId, fourthId, fifthId, sixthId, seventhId, eighthId, ninthId] = [
      opened.activeTabId,
      ...opened.backgroundTabIds,
    ]
    if ([firstId, secondId, thirdId, fourthId, fifthId, sixthId, seventhId, eighthId, ninthId].some((id) => !id)) {
      throw new Error(`failed to create close permutation fixtures: ${JSON.stringify(opened)}`)
    }

    const ordinaryA = bridge.createGroupWithTab(secondId, { name: 'Ordinary A' })
    await bridge.addTabToGroup(thirdId, ordinaryA, 1)
    await bridge.addTabToGroup(fourthId, ordinaryA, 2)
    const ordinaryB = bridge.createGroupWithTab(fifthId, { name: 'Ordinary B' })
    const project = bridge.createGroupWithTab(sixthId, {
      name: 'Project P',
      kind: 'project-chat',
      projectId: 'project:e2e-close-p',
      pinned: true,
    })
    await bridge.addTabToGroup(seventhId, project, 1)
    const emptyProject = bridge.createGroupWithTab(eighthId, {
      name: 'Project Empty',
      kind: 'project-chat',
      projectId: 'project:e2e-close-empty',
      pinned: true,
    })
    await bridge.ungroupTab(eighthId)
    await sleep(180)

    const capture = (label) => {
      const snapshot = ns.getCurrentWindowSnapshot()
      const groups = bridge.tabGroups().map((group) => ({
        id: group.id,
        tabIds: [...group.tabIds],
        nativeGroupId: group.nativeGroupId ?? null,
        kind: group.kind ?? 'user',
        projectId: group.projectId ?? null,
      }))
      return {
        label,
        ids: [...snapshot.ids],
        activeTabId: snapshot.activeTabId,
        groups,
        nativeGroups: snapshot.groups.map((group) => {
          const nativeGroupId = Number(group.groupId ?? group.id)
          return {
            id: nativeGroupId,
            index: group.index,
            memberIds: snapshot.states
              .filter((state) => state.groupId === nativeGroupId)
              .map((state) => state.id),
          }
        }),
        parity: ns.getCurrentWindowNativeTabModelParity(),
        validation: snapshot.validation,
      }
    }

    const steps = [capture('initial')]
    await bridge.closeTabs([thirdId])
    await sleep(120)
    steps.push(capture('close-ordinary-middle'))

    await bridge.focusTab(fourthId)
    await bridge.runShortcut('tabs.close', 1)
    await sleep(120)
    steps.push(capture('command-w-ordinary-last-position'))

    await bridge.closeTabs([fifthId])
    await sleep(120)
    steps.push(capture('close-only-ordinary-member'))

    await bridge.closeTabs([sixthId])
    await sleep(120)
    steps.push(capture('close-first-project-member'))

    await bridge.focusTab(seventhId)
    await bridge.runShortcut('tabs.close', 1)
    steps.push(capture('command-w-final-project-member-immediate'))
    await sleep(160)
    steps.push(capture('command-w-final-project-member'))

    const rematerializedProjectTabId = await bridge.addTabToGroupRight(project)
    await sleep(180)
    steps.push(capture('rematerialize-empty-project'))

    await bridge.focusTab(secondId)
    await bridge.runShortcut('tabs.close', 2)
    await sleep(180)
    steps.push(capture('rapid-command-w'))

    return {
      emptyProject,
      firstId,
      fourthId,
      ordinaryA,
      ordinaryB,
      project,
      rematerializedProjectTabId,
      secondId,
      seventhId,
      sixthId,
      steps,
    }
  }})(${JSON.stringify({ urls })})`
}

function readAnythingDisabledSmokeScript() {
  return `(${async () => {
    const togglePresent = Boolean(
      globalThis.document.querySelector('button[aria-label="Toggle Read anything"]'),
    )
    globalThis.dispatchEvent(new globalThis.CustomEvent('browser-shell:toggle-read-anything'))
    await new Promise((resolve) => setTimeout(resolve, 100))
    return {
      togglePresent,
      panelPresent: Boolean(globalThis.document.querySelector('[data-read-anything-panel]')),
    }
  }})()`
}

function pinnedNewTabShortcutSmokeScript() {
  return `(${async () => {
    const bridge = window.__browserShellBenchmark
    const ns = window.webContents
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const animationFrame = () => new Promise((resolve) => window.requestAnimationFrame(resolve))
    const sidebarTabIds = () => [...new Set(Array.from(document.querySelectorAll(
      '.tabs-sidebar__pinned-tab[data-tab-id], .tabs-sidebar__tab[data-tab-id]',
    )).map((element) => Number(element.getAttribute('data-tab-id'))).filter(Number.isInteger))]
    const tabs = () => bridge.snapshot()
    const initial = tabs()
    const pinnedTabId = initial.find((tab) => tab.active)?.tabId ?? initial[0]?.tabId ?? null
    if (!pinnedTabId) throw new Error('missing initial active tab')
    const pinnedHandle = ns.fromId(pinnedTabId, {
      assumeInCurrentWindow: true,
      hydrate: false,
      initialHydration: 'identity',
    })
    if (!pinnedHandle) throw new Error(`missing handle for initial tab ${pinnedTabId}`)
    if (!ns.setTabPinned(pinnedHandle, true, { preserveOrder: true })) {
      throw new Error(`failed to pin initial tab ${pinnedTabId}`)
    }

    const pinDeadline = window.performance.now() + 2_000
    while (!sidebarTabIds().includes(pinnedTabId) && window.performance.now() < pinDeadline) {
      await animationFrame()
    }
    if (!sidebarTabIds().includes(pinnedTabId)) throw new Error('pinned tab never appeared in sidebar')

    const firstBeforeIds = tabs().map((tab) => tab.tabId)
    const firstExpectedCount = firstBeforeIds.length + 1
    const firstStartedAt = window.performance.now()
    await window.browserShell.runBrowserShortcut('tabs.new', { source: 'keyboard' })
    let firstFrameCount = 0
    let firstRenderedIds = sidebarTabIds()
    let firstProjected = tabs()
    const firstDeadline = firstStartedAt + 500
    while (
      (firstRenderedIds.length < firstExpectedCount || firstProjected.length < firstExpectedCount) &&
      window.performance.now() < firstDeadline
    ) {
      await animationFrame()
      firstFrameCount += 1
      firstRenderedIds = sidebarTabIds()
      firstProjected = tabs()
    }
    const firstObservation = {
      createdIds: firstProjected.map((tab) => tab.tabId).filter((tabId) => !firstBeforeIds.includes(tabId)),
      elapsedMs: window.performance.now() - firstStartedAt,
      frameCount: firstFrameCount,
      projectedIds: firstProjected.map((tab) => tab.tabId),
      renderedIds: firstRenderedIds,
    }

    // Start a fresh burst, then issue repeats at real key-repeat cadence.
    // Record every sidebar cardinality observed at a paint boundary: the old
    // coalescing bug jumped from the leading tab directly to the final count.
    await sleep(50)
    const rapidBeforeIds = tabs().map((tab) => tab.tabId)
    const rapidCount = 3
    const expectedCount = rapidBeforeIds.length + rapidCount
    const rapidStartedAt = window.performance.now()
    const rapidObservedCounts = [sidebarTabIds().length]
    let rapidResolved = false
    const rapidPromise = (async () => {
      const commands = []
      for (let index = 0; index < rapidCount; index += 1) {
        commands.push(window.browserShell.runBrowserShortcut('tabs.new', { source: 'keyboard' }))
        // Real key-repeat events arrive as separate event-loop turns. Keep
        // them faster than the old 24 ms coalescing window while allowing a
        // paint opportunity between user inputs.
        if (index < rapidCount - 1) await sleep(16)
      }
      await Promise.all(commands)
    })().then(() => {
      rapidResolved = true
    })
    const rapidDeadline = rapidStartedAt + 1_000
    while (
      (!rapidResolved || sidebarTabIds().length < expectedCount || tabs().length < expectedCount) &&
      window.performance.now() < rapidDeadline
    ) {
      await animationFrame()
      const count = sidebarTabIds().length
      if (rapidObservedCounts[rapidObservedCounts.length - 1] !== count) {
        rapidObservedCounts.push(count)
      }
    }
    await rapidPromise
    const rapidProjected = tabs()
    const rapidRenderedIds = sidebarTabIds()
    const rapidObservation = {
      createdIds: rapidProjected.map((tab) => tab.tabId).filter((tabId) => !rapidBeforeIds.includes(tabId)),
      elapsedMs: window.performance.now() - rapidStartedAt,
      observedCounts: rapidObservedCounts,
      projectedIds: rapidProjected.map((tab) => tab.tabId),
      renderedIds: rapidRenderedIds,
    }

    const canonicalDeadline = window.performance.now() + 3_000
    let nativeSnapshot = ns.getCurrentWindowSnapshot()
    while (nativeSnapshot.ids.length < expectedCount && window.performance.now() < canonicalDeadline) {
      await sleep(25)
      nativeSnapshot = ns.getCurrentWindowSnapshot()
    }
    return {
      expectedCount,
      firstObservation,
      nativeIds: nativeSnapshot.ids,
      parity: bridge.workspaceModelParity(),
      pinnedTabId,
      pinnedState: nativeSnapshot.states.find((state) => state.id === pinnedTabId)?.pinned ?? false,
      renderedIds: sidebarTabIds(),
      rapidObservation,
      tabs: tabs(),
      validation: nativeSnapshot.validation,
    }
  }})()`
}

  defineCase('Cmd+T from a pinned tab publishes every new tab to the sidebar immediately', { timeout: 300_000 }, async () => {
    const electronPath = discoverElectronPath()
    const userDataDir = await mkdtemp(join(tmpdir(), 'radius-pinned-newtab-shortcut-e2e-'))
    await seedAuthenticatedRadiusProfile(userDataDir, 'pinned_newtab_shortcut')

    const cdpPort = 24700 + Math.floor(Math.random() * 1000)
    const vitePort = 52700 + Math.floor(Math.random() * 1000)
    const app = launchRadius({ electronPath, userDataDir, cdpPort, vitePort })
    let hostClient = null

    try {
      const hostTarget = await waitForTarget(
        cdpPort,
        (target) => target.type === 'page' && (
          String(target.url).includes(`127.0.0.1:${vitePort}`) ||
          String(target.url).includes(`localhost:${vitePort}`)
        ),
        APP_READY_TIMEOUT_MS,
        'Radius host target',
      )
      hostClient = new CdpClient(hostTarget.webSocketDebuggerUrl)
      await waitForCurrentWindowBridge(hostClient)

      const result = await hostClient.evaluate(pinnedNewTabShortcutSmokeScript(), {
        awaitPromise: true,
      })
      assert.equal(result.pinnedState, true)
      assert.equal(result.tabs.length, result.expectedCount)
      assert.equal(result.renderedIds.length, result.expectedCount)
      assert.equal(result.nativeIds.length, result.expectedCount)
      assert.equal(result.validation.valid, true)
      assert.deepEqual(result.parity.mismatches, [], JSON.stringify(result.parity))
      assert.equal(result.firstObservation.createdIds.length, 1, 'first pinned-tab Cmd+T must create one tab')
      assert.equal(result.firstObservation.projectedIds.length, 2)
      assert.equal(result.firstObservation.renderedIds.length, 2)
      assert.ok(
        result.firstObservation.elapsedMs < 250,
        `first pinned-tab Cmd+T sidebar projection took ${result.firstObservation.elapsedMs.toFixed(1)}ms`,
      )
      assert.equal(result.rapidObservation.createdIds.length, 3)
      assert.deepEqual(
        result.rapidObservation.observedCounts,
        [2, 3, 4, 5],
        `rapid Cmd+T rows must publish incrementally: ${JSON.stringify(result.rapidObservation)}`,
      )
      assert.equal(result.rapidObservation.projectedIds.length, 5)
      assert.equal(result.rapidObservation.renderedIds.length, 5)
      assert.ok(
        result.rapidObservation.elapsedMs < 500,
        `rapid Cmd+T sidebar projection took ${result.rapidObservation.elapsedMs.toFixed(1)}ms`,
      )
    } catch (error) {
      const output = app.output()
      error.message += `\n\n--- Radius stdout tail ---\n${output.stdout.slice(-12_000)}\n--- Radius stderr tail ---\n${output.stderr.slice(-12_000)}`
      throw error
    } finally {
      hostClient?.close()
      await stopRadius(app)
      await removeUserDataDir(userDataDir)
    }
  })

  defineCase('Radius current-window events stay fresh and ordered across webContents tab mutations', { timeout: 300_000 }, async () => {
    const electronPath = discoverElectronPath()
    const userDataDir = await mkdtemp(join(tmpdir(), 'radius-current-window-events-e2e-'))
    const extensionPath = await createChromeTabsHighlightExtension(userDataDir)
    await seedAuthenticatedRadiusProfile(userDataDir, 'current_window_events')

    const cdpPort = 24800 + Math.floor(Math.random() * 1000)
    const vitePort = 52800 + Math.floor(Math.random() * 1000)
    const app = launchRadius({ electronPath, userDataDir, cdpPort, vitePort, extensionPath })
    let hostClient = null

    try {
      const hostTarget = await waitForTarget(
        cdpPort,
        (target) => target.type === 'page' && (
          String(target.url).includes(`127.0.0.1:${vitePort}`) ||
          String(target.url).includes(`localhost:${vitePort}`)
        ),
        APP_READY_TIMEOUT_MS,
        'Radius host target',
      )
      hostClient = new CdpClient(hostTarget.webSocketDebuggerUrl)
      await waitForCurrentWindowBridge(hostClient)

      const result = await hostClient.evaluate(currentWindowSmokeScript(`http://localhost:${vitePort}/`), { awaitPromise: true })
      assert.equal(result.steps.length, 17, 'smoke should cover every planned current-window operation')
      assert.ok(result.events.length >= 17, 'each operation should dispatch at least one current-window event')
      assert.ok(result.storeSnapshots.length >= 17, 'tab-strip store should observe the current-window revisions')
      assert.equal(result.finalSnapshot.validation.valid, true, 'native tab model should remain valid')
    } catch (error) {
      const output = app.output()
      error.message += `\n\n--- Radius stdout tail ---\n${output.stdout.slice(-12_000)}\n--- Radius stderr tail ---\n${output.stderr.slice(-12_000)}`
      throw error
    } finally {
      hostClient?.close()
      await stopRadius(app)
      await removeUserDataDir(userDataDir)
    }
  })

  defineCase('Radius preserves three panes across consecutive right splits', { timeout: 300_000 }, async () => {
    const electronPath = discoverElectronPath()
    const userDataDir = await mkdtemp(join(tmpdir(), 'radius-consecutive-right-splits-e2e-'))
    await seedAuthenticatedRadiusProfile(userDataDir, 'consecutive_right_splits')

    const cdpPort = 25100 + Math.floor(Math.random() * 1000)
    const vitePort = 53100 + Math.floor(Math.random() * 1000)
    const app = launchRadius({ electronPath, userDataDir, cdpPort, vitePort })
    let hostClient = null

    try {
      const hostTarget = await waitForTarget(
        cdpPort,
        (target) => target.type === 'page' && (
          String(target.url).includes(`127.0.0.1:${vitePort}`) ||
          String(target.url).includes(`localhost:${vitePort}`)
        ),
        APP_READY_TIMEOUT_MS,
        'Radius host target',
      )
      hostClient = new CdpClient(hostTarget.webSocketDebuggerUrl)
      await waitForCurrentWindowBridge(hostClient)

      const result = await hostClient.evaluate(consecutiveRightSplitsSmokeScript(), {
        awaitPromise: true,
      })
      const expectedIds = [result.firstId, result.secondId, result.thirdId].sort((a, b) => a - b)
      assert.deepEqual(result.splitLeafIds.sort((a, b) => a - b), expectedIds)
      assert.deepEqual(result.targetSlotLeafIds.sort((a, b) => a - b), expectedIds)
      assert.equal(result.activeSlotId, result.targetSlotId)
      assert.equal(result.activeTabId, result.thirdId)
      assert.ok(result.focusedCellId, 'the three-pane slot should retain a focused cell')
      assert.equal(result.validation.valid, true)
      assert.equal(result.parity.valid, true)
      for (const [label, sample] of [
        ['before split', result.beforeSplit],
        ['after first split', result.afterFirstSplit],
        ['after second split', result.afterSecondSplit],
      ]) {
        assert.equal(sample.page?.bodyBackground, 'rgb(210, 20, 80)', `${label}: page DOM lost its paint state: ${JSON.stringify(result)}`)
        assert.equal(sample.page.documentVisibility, 'visible', `${label}: page became hidden`)
        assert.equal(sample.boundToViewport, true, `${label}: handle lost its viewport: ${JSON.stringify(result.contentViewportEvents)}`)
        assert.equal(sample.viewportVisible, true, `${label}: viewport became hidden`)
        assert.equal(sample.pageVisible, true, `${label}: native page visibility became hidden`)
        assert.deepEqual(sample.paint?.center, [210, 20, 80, 255], `${label}: captured pixels lost the first pane`)
      }
    } catch (error) {
      const output = app.output()
      error.message += `\n\n--- Radius stdout tail ---\n${output.stdout.slice(-12_000)}\n--- Radius stderr tail ---\n${output.stderr.slice(-12_000)}`
      throw error
    } finally {
      hostClient?.close()
      await stopRadius(app)
      await removeUserDataDir(userDataDir)
    }
  })

  defineCase('Radius adjacent and Cmd+number shortcuts use native slots and restore split focus', { timeout: 300_000 }, async () => {
    const electronPath = discoverElectronPath()
    const userDataDir = await mkdtemp(join(tmpdir(), 'radius-adjacent-slot-shortcuts-e2e-'))
    await seedAuthenticatedRadiusProfile(userDataDir, 'adjacent_slot_shortcuts')

    const cdpPort = 26100 + Math.floor(Math.random() * 1000)
    const vitePort = 54100 + Math.floor(Math.random() * 1000)
    const app = launchRadius({ electronPath, userDataDir, cdpPort, vitePort })
    let hostClient = null

    try {
      const hostTarget = await waitForTarget(
        cdpPort,
        (target) => target.type === 'page' && (
          String(target.url).includes(`127.0.0.1:${vitePort}`) ||
          String(target.url).includes(`localhost:${vitePort}`)
        ),
        APP_READY_TIMEOUT_MS,
        'Radius host target',
      )
      hostClient = new CdpClient(hostTarget.webSocketDebuggerUrl)
      await waitForCurrentWindowBridge(hostClient)

      const result = await hostClient.evaluate(adjacentSlotShortcutSmokeScript(), {
        awaitPromise: true,
      })
      assert.equal(result.previousActive, result.secondId)
      assert.equal(result.previousNativeActive, result.secondId)
      assert.equal(result.previousFocusedCellId, result.secondCellId)
      assert.equal(result.burstActive, result.thirdId)
      assert.equal(result.burstNativeActive, result.thirdId)
      assert.equal(result.numberedFirstActive, result.secondId)
      assert.equal(result.numberedFirstNativeActive, result.secondId)
      assert.equal(result.numberedFirstFocusedCellId, result.secondCellId)
      assert.equal(result.numberedSecondActive, result.thirdId)
      assert.equal(result.numberedLastActive, result.fourthId)
      assert.equal(result.numberedUnavailableActive, result.fourthId)
      assert.equal(result.numberedUnavailableNativeActive, result.fourthId)
      assert.equal(result.nativeActivationDurations.length, 5)
      assert.equal(result.indexedNativeActivationDurations.length, 4)
      assert.equal(result.totalDurations.length, 5)
      assert.equal(result.nativeActivationDurations.every(Number.isFinite), true)
      assert.equal(result.indexedNativeActivationDurations.every(Number.isFinite), true)
      assert.equal(result.totalDurations.every(Number.isFinite), true)
      assert.equal(result.validation.valid, true)
      assert.equal(result.parity.valid, true)
    } catch (error) {
      const output = app.output()
      error.message += `\n\n--- Radius stdout tail ---\n${output.stdout.slice(-12_000)}\n--- Radius stderr tail ---\n${output.stderr.slice(-12_000)}`
      throw error
    } finally {
      hostClient?.close()
      await stopRadius(app)
      await removeUserDataDir(userDataDir)
    }
  })

  defineCase('Radius switches a reused content viewport with one atomic native replacement', { timeout: 300_000 }, async () => {
    const electronPath = discoverElectronPath()
    const userDataDir = await mkdtemp(join(tmpdir(), 'radius-tab-switch-viewport-handoff-e2e-'))
    await seedAuthenticatedRadiusProfile(userDataDir, 'tab_switch_viewport_handoff')

    const cdpPort = 26300 + Math.floor(Math.random() * 1000)
    const vitePort = 54300 + Math.floor(Math.random() * 1000)
    const app = launchRadius({ electronPath, userDataDir, cdpPort, vitePort })
    let hostClient = null

    try {
      const hostTarget = await waitForTarget(
        cdpPort,
        (target) => target.type === 'page' && (
          String(target.url).includes(`127.0.0.1:${vitePort}`) ||
          String(target.url).includes(`localhost:${vitePort}`)
        ),
        APP_READY_TIMEOUT_MS,
        'Radius host target',
      )
      hostClient = new CdpClient(hostTarget.webSocketDebuggerUrl)
      await waitForCurrentWindowBridge(hostClient)

      const result = await hostClient.evaluate(tabSwitchViewportHandoffSmokeScript(), {
        awaitPromise: true,
      })
      assert.equal(result.unbindCount, 0, JSON.stringify(result))
      assert.equal(result.binds.length, result.sequence.length, JSON.stringify(result))
      assert.deepEqual(result.binds.map((entry) => entry.webContentsId), result.sequence)
      assert.deepEqual(
        result.binds.map((entry) => entry.previousWebContentsId),
        result.expectedPreviousIds,
        JSON.stringify(result),
      )
      for (const step of result.steps) {
        assert.equal(step.activeTabId, step.targetId, JSON.stringify(result))
        assert.deepEqual(step.boundIds, [step.targetId], JSON.stringify(result))
      }
      assert.equal(result.validation.valid, true)
      assert.equal(result.parity.valid, true)
    } catch (error) {
      const output = app.output()
      error.message += `\n\n--- Radius stdout tail ---\n${output.stdout.slice(-12_000)}\n--- Radius stderr tail ---\n${output.stderr.slice(-12_000)}`
      throw error
    } finally {
      hostClient?.close()
      await stopRadius(app)
      await removeUserDataDir(userDataDir)
    }
  })

  defineCase('Radius paints sidebar tab selection before mouse release without replaying activation', { timeout: 300_000 }, async () => {
    const electronPath = discoverElectronPath()
    const userDataDir = await mkdtemp(join(tmpdir(), 'radius-sidebar-selection-presentation-e2e-'))
    await seedAuthenticatedRadiusProfile(userDataDir, 'sidebar_selection_presentation')

    const cdpPort = 26400 + Math.floor(Math.random() * 1000)
    const vitePort = 54400 + Math.floor(Math.random() * 1000)
    const app = launchRadius({ electronPath, userDataDir, cdpPort, vitePort })
    let hostClient = null

    try {
      const hostTarget = await waitForTarget(
        cdpPort,
        (target) => target.type === 'page' && (
          String(target.url).includes(`127.0.0.1:${vitePort}`) ||
          String(target.url).includes(`localhost:${vitePort}`)
        ),
        APP_READY_TIMEOUT_MS,
        'Radius host target',
      )
      hostClient = new CdpClient(hostTarget.webSocketDebuggerUrl)
      await waitForCurrentWindowBridge(hostClient)

      const setup = await hostClient.evaluate(sidebarSelectionPresentationSetupScript(), {
        awaitPromise: true,
      })
      assert.equal(setup.hitTabId, setup.targetId, JSON.stringify(setup))
      await hostClient.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: setup.point.x,
        y: setup.point.y,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      })
      await hostClient.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: setup.point.x,
        y: setup.point.y,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      })
      await new Promise((resolve) => setTimeout(resolve, 150))
      const settled = await hostClient.evaluate(
        sidebarSelectionPresentationReadScript(setup.sourceId, setup.targetId),
      )
      assert.equal(settled.activeTabId, setup.targetId, JSON.stringify(settled))
      assert.equal(settled.sourceActive, 'false', JSON.stringify(settled))
      assert.equal(settled.targetActive, 'true', JSON.stringify(settled))
      assert.equal(settled.switchStartCount, 1, JSON.stringify(settled))
      assert.equal(settled.switchTotalCount, 1, JSON.stringify(settled))
      assert.ok(
        typeof settled.selectionLatencyMs === 'number' && settled.selectionLatencyMs < 32,
        JSON.stringify(settled),
      )
      assert.doesNotMatch(
        settled.transitionProperty,
        /background|border-color|box-shadow|color/,
        JSON.stringify(settled),
      )
      assert.deepEqual(settled.transitionEvents, [], JSON.stringify(settled))
    } catch (error) {
      const output = app.output()
      error.message += `\n\n--- Radius stdout tail ---\n${output.stdout.slice(-12_000)}\n--- Radius stderr tail ---\n${output.stderr.slice(-12_000)}`
      throw error
    } finally {
      hostClient?.close()
      await stopRadius(app)
      await removeUserDataDir(userDataDir)
    }
  })

  defineCase('Radius restores, rematerializes, inserts into, and reorders native tab groups', { timeout: 300_000 }, async () => {
    const electronPath = discoverElectronPath()
    const userDataDir = await mkdtemp(join(tmpdir(), 'radius-tab-group-lifecycle-e2e-'))
    await seedAuthenticatedRadiusProfile(userDataDir, 'tab_group_lifecycle')

    const cdpPort = 26200 + Math.floor(Math.random() * 1000)
    const vitePort = 54200 + Math.floor(Math.random() * 1000)
    const app = launchRadius({ electronPath, userDataDir, cdpPort, vitePort })
    let hostClient = null

    try {
      const hostTarget = await waitForTarget(
        cdpPort,
        (target) => target.type === 'page' && (
          String(target.url).includes(`127.0.0.1:${vitePort}`) ||
          String(target.url).includes(`localhost:${vitePort}`)
        ),
        APP_READY_TIMEOUT_MS,
        'Radius host target',
      )
      hostClient = new CdpClient(hostTarget.webSocketDebuggerUrl)
      await waitForCurrentWindowBridge(hostClient)

      const result = await hostClient.evaluate(tabGroupLifecycleSmokeScript(), {
        awaitPromise: true,
      })
      assert.equal(result.addedOrdinary, true)
      assert.equal(result.addedProject, true)
      assert.ok(result.createdProjectTabId)
      assert.equal(result.emptyProjectGroup?.tabIds.length, 0, JSON.stringify(result))
      assert.equal(result.emptyProjectGroup?.nativeGroupId, undefined)
      assert.deepEqual(result.ordinaryNativeMemberIds, [result.fourthId, result.secondId])
      assert.deepEqual(result.projectNativeMemberIds, [result.firstId, result.createdProjectTabId])
      assert.equal(result.ordinaryGroup?.tabIds.join(','), result.ordinaryNativeMemberIds.join(','))
      assert.equal(result.projectGroup?.tabIds.join(','), result.projectNativeMemberIds.join(','))
      assert.equal(result.nativeGroups.find((group) => (
        group.groupId === result.projectGroup?.nativeGroupId
      ))?.index, 0, JSON.stringify(result))
      assert.deepEqual(result.nativeGroups.find((group) => (
        group.groupId === result.projectGroup?.nativeGroupId
      ))?.placement, { sectionRank: 0, sectionOrder: 0 }, JSON.stringify(result))
      assert.equal(result.nativeGroups.find((group) => (
        group.groupId === result.secondOrdinaryGroup?.nativeGroupId
      ))?.index, 2, JSON.stringify(result))
      assert.equal(result.nativeGroups.find((group) => (
        group.groupId === result.ordinaryGroup?.nativeGroupId
      ))?.index, 3, JSON.stringify(result))
      assert.equal(result.validation.valid, true)
      assert.equal(result.parity.valid, true)

      const output = app.output()
      assert.doesNotMatch(output.stderr, /failed to link native project group to saved group/)
      assert.doesNotMatch(output.stderr, /failed to add tab to native group/)
      assert.doesNotMatch(output.stderr, /cannot add tab to group without a native tab group/)
    } catch (error) {
      const output = app.output()
      error.message += `\n\n--- Radius stdout tail ---\n${output.stdout.slice(-12_000)}\n--- Radius stderr tail ---\n${output.stderr.slice(-12_000)}`
      throw error
    } finally {
      hostClient?.close()
      await stopRadius(app)
      await removeUserDataDir(userDataDir)
    }
  })

  defineCase('Radius preserves ordinary and project group topology across close permutations', { timeout: 300_000 }, async () => {
    const electronPath = discoverElectronPath()
    const userDataDir = await mkdtemp(join(tmpdir(), 'radius-tab-group-close-permutations-e2e-'))
    await seedAuthenticatedRadiusProfile(userDataDir, 'tab_group_close_permutations')

    const cdpPort = 26600 + Math.floor(Math.random() * 1000)
    const vitePort = 54600 + Math.floor(Math.random() * 1000)
    const app = launchRadius({ electronPath, userDataDir, cdpPort, vitePort })
    let hostClient = null

    try {
      const hostTarget = await waitForTarget(
        cdpPort,
        (target) => target.type === 'page' && (
          String(target.url).includes(`127.0.0.1:${vitePort}`) ||
          String(target.url).includes(`localhost:${vitePort}`)
        ),
        APP_READY_TIMEOUT_MS,
        'Radius host target',
      )
      hostClient = new CdpClient(hostTarget.webSocketDebuggerUrl)
      await waitForCurrentWindowBridge(hostClient)

      const result = await hostClient.evaluate(tabGroupClosePermutationSmokeScript(), {
        awaitPromise: true,
      })
      const byLabel = new Map(result.steps.map((step) => [step.label, step]))
      const group = (label, groupId) => byLabel.get(label)?.groups.find((candidate) => candidate.id === groupId)
      const groupIds = (label) => byLabel.get(label)?.groups.map((candidate) => candidate.id) ?? []
      const initialOrder = groupIds('initial')

      for (const step of result.steps) {
        assert.equal(step.validation.valid, true, JSON.stringify(step))
        assert.equal(step.parity.valid, true, JSON.stringify(step))
      }
      assert.deepEqual(
        group('close-ordinary-middle', result.ordinaryA)?.tabIds,
        [result.secondId, result.fourthId],
      )
      assert.deepEqual(
        group('command-w-ordinary-last-position', result.ordinaryA)?.tabIds,
        [result.secondId],
      )
      assert.equal(group('close-only-ordinary-member', result.ordinaryB), undefined)
      assert.deepEqual(
        groupIds('close-only-ordinary-member'),
        initialOrder.filter((groupId) => groupId !== result.ordinaryB),
      )
      assert.deepEqual(
        group('close-first-project-member', result.project)?.tabIds,
        [result.seventhId],
      )
      assert.deepEqual(group('command-w-final-project-member', result.project)?.tabIds, [])
      assert.equal(group('command-w-final-project-member', result.project)?.nativeGroupId, null)
      assert.ok(group('command-w-final-project-member', result.emptyProject))
      assert.deepEqual(
        groupIds('command-w-final-project-member-immediate'),
        initialOrder.filter((groupId) => groupId !== result.ordinaryB),
      )
      assert.deepEqual(
        groupIds('command-w-final-project-member'),
        initialOrder.filter((groupId) => groupId !== result.ordinaryB),
      )
      assert.ok(result.rematerializedProjectTabId)
      assert.deepEqual(
        group('rematerialize-empty-project', result.project)?.tabIds,
        [result.rematerializedProjectTabId],
      )
      assert.ok(group('rematerialize-empty-project', result.project)?.nativeGroupId)
      assert.equal(group('rapid-command-w', result.ordinaryA), undefined)
      assert.ok(group('rapid-command-w', result.project))
      assert.ok(group('rapid-command-w', result.emptyProject))

      const output = app.output()
      assert.doesNotMatch(output.stderr, /failed to add tab to native group/)
      assert.doesNotMatch(output.stderr, /cannot add tab to group without a native tab group/)
      assert.doesNotMatch(output.stderr, /native tab model validation failed/)
    } catch (error) {
      const output = app.output()
      error.message += `\n\n--- Radius stdout tail ---\n${output.stdout.slice(-12_000)}\n--- Radius stderr tail ---\n${output.stderr.slice(-12_000)}`
      throw error
    } finally {
      hostClient?.close()
      await stopRadius(app)
      await removeUserDataDir(userDataDir)
    }
  })

  defineCase('Radius keeps an attached project chat grouped when a newly added project tab is ungrouped', { timeout: 300_000 }, async () => {
    const electronPath = discoverElectronPath()
    const userDataDir = await mkdtemp(join(tmpdir(), 'radius-attached-project-group-ungroup-e2e-'))
    await seedAuthenticatedRadiusProfile(userDataDir, 'attached_project_group_ungroup')

    const cdpPort = 26800 + Math.floor(Math.random() * 1000)
    const vitePort = 54800 + Math.floor(Math.random() * 1000)
    const app = launchRadius({ electronPath, userDataDir, cdpPort, vitePort })
    let hostClient = null

    try {
      const hostTarget = await waitForTarget(
        cdpPort,
        (target) => target.type === 'page' && (
          String(target.url).includes(`127.0.0.1:${vitePort}`) ||
          String(target.url).includes(`localhost:${vitePort}`)
        ),
        APP_READY_TIMEOUT_MS,
        'Radius host target',
      )
      hostClient = new CdpClient(hostTarget.webSocketDebuggerUrl)
      await waitForCurrentWindowBridge(hostClient)

      const result = await hostClient.evaluate(attachedProjectGroupUngroupSmokeScript(), {
        awaitPromise: true,
      })
      const projectGroup = (sample) => sample.groups.find((group) => group.id === result.projectGroupId)
      const assertHealthy = (sample) => {
        assert.equal(sample.validation.valid, true, JSON.stringify(sample))
        assert.equal(sample.parity.valid, true, JSON.stringify(sample))
      }
      // Mid-transition samples (captured while a mutation animates/settles)
      // may legitimately omit a row for a frame; only settled samples must be
      // row-complete. Duplicate rows and header ordering are stability
      // invariants that hold at every instant.
      const settledSamples = [
        result.attached,
        result.afterAdd,
        result.afterRemove,
        result.beforeRemovingOriginal,
        result.afterRemovingOriginal,
        result.beforeDraggingAdded,
        result.afterDraggingAdded,
        result.afterDetachingProject,
      ]
      const midTransitionSamples = [
        ...result.addSamples,
        ...result.removeSamples,
        ...result.removeOriginalSamples,
        ...result.dragAddedSamples,
        ...result.detachProjectSamples,
      ]
      const allSamples = [...settledSamples, ...midTransitionSamples]
      for (const sample of allSamples) {
        assertHealthy(sample)
      }
      const assertStableRows = (sample, { settled }) => {
        if (sample.rows.length === 0) return
        const tabRows = sample.rows.filter((row) => row.tabId !== null)
        const rowCountByTabId = new Map()
        for (const row of tabRows) {
          rowCountByTabId.set(row.tabId, (rowCountByTabId.get(row.tabId) ?? 0) + 1)
        }
        assert.ok(
          [...rowCountByTabId.values()].every((count) => count === 1),
          JSON.stringify(sample),
        )
        const projectHeaderIndex = sample.rows.findIndex((row) => row.groupId === result.projectGroupId && row.kind === 'group-header')
        const firstUngroupedIndex = sample.rows.findIndex((row) => row.kind === 'ungrouped-tab')
        assert.ok(projectHeaderIndex >= 0, JSON.stringify(sample))
        if (firstUngroupedIndex >= 0) {
          assert.ok(projectHeaderIndex < firstUngroupedIndex, JSON.stringify(sample))
        }
        if (!settled) return
        const group = projectGroup(sample)
        assert.ok(group, JSON.stringify(sample))
        for (const tabId of group.tabIds) {
          assert.ok(
            tabRows.some((row) => (
              row.kind === 'group-tab' &&
              row.groupId === result.projectGroupId &&
              row.tabId === tabId
            )),
            JSON.stringify(sample),
          )
        }
        for (const tabId of sample.ids.filter((id) => !group.tabIds.includes(id))) {
          assert.ok(
            tabRows.some((row) => row.kind === 'ungrouped-tab' && row.tabId === tabId),
            JSON.stringify(sample),
          )
        }
      }
      for (const sample of settledSamples) assertStableRows(sample, { settled: true })
      for (const sample of midTransitionSamples) assertStableRows(sample, { settled: false })
      assert.deepEqual(projectGroup(result.attached)?.tabIds, [result.originalTabId])
      assert.deepEqual(projectGroup(result.afterAdd)?.tabIds, [result.originalTabId, result.addedTabId])
      assert.deepEqual(projectGroup(result.afterRemove)?.tabIds, [result.originalTabId])
      assert.ok(
        result.removeSamples.every((sample) => projectGroup(sample)?.tabIds.includes(result.originalTabId)),
        JSON.stringify(result.removeSamples),
      )
      assert.ok(
        result.afterRemove.rows.some((row) => row.kind === 'group-tab' && row.tabId === result.originalTabId),
        JSON.stringify(result.afterRemove),
      )
      assert.ok(
        result.afterRemove.rows.some((row) => row.kind === 'ungrouped-tab' && row.tabId === result.addedTabId),
        JSON.stringify(result.afterRemove),
      )
      assert.deepEqual(
        projectGroup(result.beforeRemovingOriginal)?.tabIds,
        [result.originalTabId, result.secondAddedTabId],
      )
      assert.deepEqual(projectGroup(result.afterRemovingOriginal)?.tabIds, [result.secondAddedTabId])
      assert.ok(
        result.removeOriginalSamples.every((sample) => projectGroup(sample)?.tabIds.includes(result.secondAddedTabId)),
        JSON.stringify(result.removeOriginalSamples),
      )
      assert.ok(
        result.afterRemovingOriginal.rows.some((row) => row.kind === 'group-tab' && row.tabId === result.secondAddedTabId),
        JSON.stringify(result.afterRemovingOriginal),
      )
      assert.ok(
        result.afterRemovingOriginal.rows.some((row) => row.kind === 'ungrouped-tab' && row.tabId === result.originalTabId),
        JSON.stringify(result.afterRemovingOriginal),
      )
      assert.ok(result.dragAddedResult, JSON.stringify({
        afterDraggingAdded: result.afterDraggingAdded,
        beforeDraggingAdded: result.beforeDraggingAdded,
        dragAddedResult: result.dragAddedResult,
        dragAddedTabId: result.dragAddedTabId,
      }))
      assert.ok(
        result.dragAddedSamples.every((sample) => {
          const group = projectGroup(sample)
          return group?.tabIds.includes(result.originalTabId) && group.tabIds.includes(result.secondAddedTabId)
        }),
        JSON.stringify(result.dragAddedSamples),
      )
      assert.deepEqual(
        projectGroup(result.afterDraggingAdded)?.tabIds,
        [result.secondAddedTabId, result.originalTabId],
      )
      assert.ok(
        result.detachProjectSamples.every((sample) => projectGroup(sample)?.tabIds.includes(result.secondAddedTabId)),
        JSON.stringify(result.detachProjectSamples),
      )
      assert.deepEqual(
        projectGroup(result.afterDetachingProject)?.tabIds,
        [result.secondAddedTabId],
      )
    } catch (error) {
      const output = app.output()
      error.message += `\n\n--- Radius stdout tail ---\n${output.stdout.slice(-12_000)}\n--- Radius stderr tail ---\n${output.stderr.slice(-12_000)}`
      throw error
    } finally {
      hostClient?.close()
      await stopRadius(app)
      await removeUserDataDir(userDataDir)
    }
  })

  defineCase('Radius closes a newly added project tab without creating an ungrouped replacement', { timeout: 300_000 }, async () => {
    const electronPath = discoverElectronPath()
    const userDataDir = await mkdtemp(join(tmpdir(), 'radius-close-added-project-tab-e2e-'))
    await seedAuthenticatedRadiusProfile(userDataDir, 'close_added_project_tab')

    const cdpPort = 26900 + Math.floor(Math.random() * 1000)
    const vitePort = 54900 + Math.floor(Math.random() * 1000)
    const app = launchRadius({ electronPath, userDataDir, cdpPort, vitePort })
    let hostClient = null

    try {
      const hostTarget = await waitForTarget(
        cdpPort,
        (target) => target.type === 'page' && (
          String(target.url).includes(`127.0.0.1:${vitePort}`) ||
          String(target.url).includes(`localhost:${vitePort}`)
        ),
        APP_READY_TIMEOUT_MS,
        'Radius host target',
      )
      hostClient = new CdpClient(hostTarget.webSocketDebuggerUrl)
      await waitForCurrentWindowBridge(hostClient)

      const result = await hostClient.evaluate(attachedProjectGroupCloseAddedTabSmokeScript(), {
        awaitPromise: true,
      })
      const projectGroup = result.groups.find((group) => group.projectId) ?? null
      assert.deepEqual(result.beforeClose.ids, [result.originalTabId, result.addedTabId])
      assert.deepEqual(result.afterClose.ids, [result.originalTabId], JSON.stringify(result))
      const survivingProjectRow = result.afterCloseRows.find((row) => (
        row.kind === 'group-tab' && row.tabId === result.originalTabId
      ))
      assert.ok(survivingProjectRow, JSON.stringify(result))
      assert.equal(survivingProjectRow.hidden, false, JSON.stringify(result))
      assert.ok(survivingProjectRow.height > 0 && survivingProjectRow.width > 0, JSON.stringify(result))
      assert.notEqual(survivingProjectRow.display, 'none', JSON.stringify(result))
      assert.notEqual(survivingProjectRow.visibility, 'hidden', JSON.stringify(result))
      assert.deepEqual(
        result.beforeShortcutClose.ids,
        [result.originalTabId, result.shortcutAddedTabId],
        JSON.stringify(result),
      )
      assert.deepEqual(result.afterShortcutClose.ids, [result.originalTabId], JSON.stringify(result))
      assert.deepEqual(result.tabs.map((tab) => tab.tabId), [result.originalTabId])
      assert.deepEqual(projectGroup?.tabIds, [result.originalTabId])
      assert.equal(result.parity.valid, true, JSON.stringify(result))
      assert.ok(
        result.rows.some((row) => row.kind === 'group-tab' && row.tabId === result.originalTabId),
        JSON.stringify(result),
      )
      assert.equal(
        result.rows.some((row) => row.kind === 'ungrouped-tab'),
        false,
        JSON.stringify(result),
      )
    } catch (error) {
      const output = app.output()
      error.message += `\n\n--- Radius stdout tail ---\n${output.stdout.slice(-12_000)}\n--- Radius stderr tail ---\n${output.stderr.slice(-12_000)}`
      throw error
    } finally {
      hostClient?.close()
      await stopRadius(app)
      await removeUserDataDir(userDataDir)
    }
  })

  defineCase('Radius detaches a live-restorable closed tab behind an active split', { timeout: 300_000 }, async () => {
    const electronPath = discoverElectronPath()
    const userDataDir = await mkdtemp(join(tmpdir(), 'radius-closed-behind-split-e2e-'))
    await seedAuthenticatedRadiusProfile(userDataDir, 'closed_behind_split')

    const cdpPort = 25300 + Math.floor(Math.random() * 1000)
    const vitePort = 53300 + Math.floor(Math.random() * 1000)
    const app = launchRadius({ electronPath, userDataDir, cdpPort, vitePort })
    let hostClient = null

    try {
      const hostTarget = await waitForTarget(
        cdpPort,
        (target) => target.type === 'page' && (
          String(target.url).includes(`127.0.0.1:${vitePort}`) ||
          String(target.url).includes(`localhost:${vitePort}`)
        ),
        APP_READY_TIMEOUT_MS,
        'Radius host target',
      )
      hostClient = new CdpClient(hostTarget.webSocketDebuggerUrl)
      await waitForCurrentWindowBridge(hostClient)

      const result = await hostClient.evaluate(liveRestoreClosedBehindSplitSmokeScript(), {
        awaitPromise: true,
      })
      assert.deepEqual(result.splitIds.sort((a, b) => a - b), [result.leftId, result.rightId].sort((a, b) => a - b))
      assert.equal(result.afterCloseIds.includes(result.oldId), false)
      assert.equal(result.afterCloseValidation.valid, true)
      assert.equal(result.restoredSameId, true)
      assert.equal(result.afterRestoreValidation.valid, true)
      assert.equal(result.splitSurvived, true)
      assert.equal(result.restoredUrl, result.targetUrl)
      assert.ok(result.navigationEvents.includes(result.targetUrl))
    } catch (error) {
      const output = app.output()
      error.message += `\n\n--- Radius stdout tail ---\n${output.stdout.slice(-12_000)}\n--- Radius stderr tail ---\n${output.stderr.slice(-12_000)}`
      throw error
    } finally {
      hostClient?.close()
      await stopRadius(app)
      await removeUserDataDir(userDataDir)
    }
  })

  defineCase('Radius keeps Read Anything disabled in product chrome', { timeout: 300_000 }, async () => {
    const electronPath = discoverElectronPath()
    const userDataDir = await mkdtemp(join(tmpdir(), 'radius-read-anything-disabled-e2e-'))
    await seedAuthenticatedRadiusProfile(userDataDir, 'read_anything_disabled')

    const cdpPort = 25800 + Math.floor(Math.random() * 1000)
    const vitePort = 53800 + Math.floor(Math.random() * 1000)
    const app = launchRadius({ electronPath, userDataDir, cdpPort, vitePort })
    let hostClient = null

    try {
      const hostTarget = await waitForTarget(
        cdpPort,
        (target) => target.type === 'page' && (
          String(target.url).includes(`127.0.0.1:${vitePort}`) ||
          String(target.url).includes(`localhost:${vitePort}`)
        ),
        APP_READY_TIMEOUT_MS,
        'Radius host target',
      )
      hostClient = new CdpClient(hostTarget.webSocketDebuggerUrl)
      await waitForCurrentWindowBridge(hostClient)

      const result = await hostClient.evaluate(readAnythingDisabledSmokeScript(), {
        awaitPromise: true,
      })
      assert.equal(result.togglePresent, false)
      assert.equal(result.panelPresent, false)
    } catch (error) {
      const output = app.output()
      error.message += `\n\n--- Radius stdout tail ---\n${output.stdout.slice(-12_000)}\n--- Radius stderr tail ---\n${output.stderr.slice(-12_000)}`
      throw error
    } finally {
      hostClient?.close()
      await stopRadius(app)
      await removeUserDataDir(userDataDir)
    }
  })

function workspaceModelParitySmokeScript() {
  return `(${async () => {
    const ns = window.webContents
    const bench = window.__browserShellBenchmark
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const steps = []
    const settleParity = async (label) => {
      let parity = null
      for (let attempt = 0; attempt < 60; attempt += 1) {
        parity = bench.workspaceModelParity()
        if (parity.mismatches.length === 0) {
          steps.push({ label, settled: true, attempts: attempt, parity })
          return
        }
        await sleep(50)
      }
      const nativeNow = ns.getCurrentWindowSnapshot()
      steps.push({
        label,
        settled: false,
        attempts: 60,
        parity,
        nativeIdsNow: [...nativeNow.ids],
        nativeRevisionNow: nativeNow.revision,
        nativeGroupsNow: nativeNow.groups.map((group) => ({
          id: group.groupId ?? group.id,
          index: group.index,
        })),
      })
    }

    await settleParity('boot')
    await bench.openBlankTabs(4)
    await settleParity('open-blank-tabs')
    const ids = [...ns.getCurrentWindowSnapshot().ids]
    const a = ids[ids.length - 4]
    const b = ids[ids.length - 3]
    const c = ids[ids.length - 2]
    const d = ids[ids.length - 1]
    await bench.focusTab(a)
    await settleParity('focus-a')
    const aHandle = ns.fromId(a, { adopt: true, assumeInCurrentWindow: true })
    const bHandle = ns.fromId(b, { adopt: true, assumeInCurrentWindow: true })
    const cHandle = ns.fromId(c, { adopt: true, assumeInCurrentWindow: true })
    if (!aHandle || !bHandle || !cHandle) {
      throw new Error('parity smoke could not resolve created tab handles')
    }
    const dHandle = ns.fromId(d, { adopt: true, assumeInCurrentWindow: true })
    ns.moveTabs([dHandle], { placement: 0 })
    await settleParity('native-move')
    const groupId = ns.groupTabs([aHandle, bHandle], { title: 'Parity', color: 'blue' })
    await settleParity('native-group')
    ns.moveTabGroup(groupId, 0, cHandle)
    await settleParity('native-group-move')
    ns.ungroupTabs([aHandle, bHandle])
    await settleParity('native-ungroup')
    const productGroupId = bench.createGroupWithTab(c, { name: 'Parity Product Group' })
    await settleParity('product-group-create')
    await bench.moveTabToSidebarSlot([d], 1, null)
    await settleParity('sidebar-slot-move')
    await bench.reorderTabGroup(productGroupId, 0)
    {
      // Documented divergence (spec §7 ledger): the legacy display order does
      // not adopt a runtime group reorder's native strip move until the next
      // native event refolds it; the workspace model follows native truth
      // immediately. Characterize model==native instead of settling parity —
      // this pin turns red if the model ever drifts from the native strip.
      await sleep(500)
      const parity = bench.workspaceModelParity()
      const nativeNow = ns.getCurrentWindowSnapshot()
      steps.push({
        label: 'product-group-reorder',
        settled: parity.modelIds.join(',') === [...nativeNow.ids].join(','),
        characterizedDisplayDivergence: parity.mismatches.length > 0,
        parity,
        nativeIdsNow: [...nativeNow.ids],
        nativeRevisionNow: nativeNow.revision,
      })
    }
    await bench.ungroupTab(c)
    await settleParity('product-ungroup')
    await bench.splitActiveWithTabs([b])
    await settleParity('split')
    await bench.closeTabs([b])
    await settleParity('close-split-member')
    await bench.closeTabs([c, d])
    await settleParity('close-pair')
    bench.createGroupWithTab(a, { name: 'Restore Parity Group' })
    await settleParity('durable-group')
    return { steps }
  }})()`
}

function workspaceModelRestoreParityScript() {
  return `(${async () => {
    const ns = window.webContents
    const bench = window.__browserShellBenchmark
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    let parity = null
    let ids = []
    for (let attempt = 0; attempt < 240; attempt += 1) {
      ids = [...ns.getCurrentWindowSnapshot().ids]
      parity = bench.workspaceModelParity()
      if (
        ids.length >= 2 &&
        parity.modelIds.length >= 2 &&
        parity.modelGroupCount >= 1 &&
        parity.mismatches.length === 0
      ) {
        return { settled: true, attempts: attempt, parity, ids }
      }
      await sleep(50)
    }
    const persisted = typeof window.browserShell.loadTabSession === 'function'
      ? await window.browserShell.loadTabSession()
      : null
    const nativeSnapshot = ns.getCurrentWindowSnapshot()
    return {
      settled: false,
      parity,
      ids,
      persistedGroupCount: Array.isArray(persisted?.groups) ? persisted.groups.length : null,
      persistedGroups: Array.isArray(persisted?.groups) ? persisted.groups : null,
      nativeGroups: nativeSnapshot.groups,
    }
  }})()`
}

  defineCase('Radius workspace model parity settles clean across tab mutations', { timeout: 300_000 }, async () => {
    const electronPath = discoverElectronPath()
    const userDataDir = await mkdtemp(join(tmpdir(), 'radius-workspace-parity-e2e-'))
    await seedAuthenticatedRadiusProfile(userDataDir, 'workspace_parity')

    const cdpPort = 26200 + Math.floor(Math.random() * 1000)
    const vitePort = 54200 + Math.floor(Math.random() * 1000)
    let app = launchRadius({ electronPath, userDataDir, cdpPort, vitePort })
    let hostClient = null

    try {
      const hostTarget = await waitForTarget(
        cdpPort,
        (target) => target.type === 'page' && (
          String(target.url).includes(`127.0.0.1:${vitePort}`) ||
          String(target.url).includes(`localhost:${vitePort}`)
        ),
        APP_READY_TIMEOUT_MS,
        'Radius host target',
      )
      hostClient = new CdpClient(hostTarget.webSocketDebuggerUrl)
      await waitForCurrentWindowBridge(hostClient)

      const result = await hostClient.evaluate(workspaceModelParitySmokeScript(), {
        awaitPromise: true,
        timeoutMs: 60_000,
      })
      assert.ok(Array.isArray(result.steps) && result.steps.length >= 10, JSON.stringify(result))
      for (const step of result.steps) {
        assert.ok(
          step.settled,
          `workspace model parity did not settle after ${step.label}: ${JSON.stringify(step)}`,
        )
      }

      // Restart on the same profile: the restored session must also settle
      // parity-clean (restore is a distinct fold path from live mutations).
      await sleep(2500)
      hostClient.close()
      hostClient = null
      await stopRadius(app)
      const restartCdpPort = 27300 + Math.floor(Math.random() * 1000)
      const restartVitePort = 55300 + Math.floor(Math.random() * 1000)
      app = launchRadius({ electronPath, userDataDir, cdpPort: restartCdpPort, vitePort: restartVitePort })
      const restartTarget = await waitForTarget(
        restartCdpPort,
        (target) => target.type === 'page' && (
          String(target.url).includes(`127.0.0.1:${restartVitePort}`) ||
          String(target.url).includes(`localhost:${restartVitePort}`)
        ),
        APP_READY_TIMEOUT_MS,
        'Radius restarted host target',
      )
      hostClient = new CdpClient(restartTarget.webSocketDebuggerUrl)
      await waitForCurrentWindowBridge(hostClient)
      const restored = await hostClient.evaluate(workspaceModelRestoreParityScript(), {
        awaitPromise: true,
      })
      assert.ok(
        restored.settled,
        `workspace model parity did not settle after restore: ${JSON.stringify(restored)}`,
      )
      assert.ok(
        restored.parity.modelGroupCount >= 1,
        `restored workspace model should carry the durable group: ${JSON.stringify(restored)}`,
      )
    } catch (error) {
      const output = app.output()
      error.message += `\n\n--- Radius stdout tail ---\n${output.stdout.slice(-12_000)}\n--- Radius stderr tail ---\n${output.stderr.slice(-12_000)}`
      throw error
    } finally {
      hostClient?.close()
      await stopRadius(app)
      await removeUserDataDir(userDataDir)
    }
  })

function crossGroupMoveMembershipScript() {
  return `(${async () => {
    const ns = window.webContents
    const bench = window.__browserShellBenchmark
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const groupsNow = () => bench.tabGroups().map((entry) => ({
      id: entry.id,
      kind: entry.kind ?? null,
      projectId: entry.projectId ?? null,
      tabIds: [...entry.tabIds],
    }))
    const nativeNow = () => {
      const snapshot = ns.getCurrentWindowSnapshot()
      return {
        ids: [...snapshot.ids],
        memberships: snapshot.states.map((state) => ({ id: state.id, groupId: state.groupId })),
        groups: snapshot.groups.map((entry) => ({
          id: entry.groupId ?? entry.id,
          index: entry.index,
        })),
      }
    }

    // Mirror the real project flow: attach projects to newtabs (managed
    // project-chat groups), then add tabs through the UI + button path.
    await bench.openBlankTabs(1)
    await sleep(200)
    const idsA = [...ns.getCurrentWindowSnapshot().ids]
    const tabA1 = idsA[idsA.length - 1]
    await bench.attachProjectToNewtab({
      browserTabId: tabA1,
      projectPath: '/tmp/radius-cross-move-a',
      projectLabel: 'Cross Move A',
    })
    await sleep(400)
    await bench.openBlankTabs(1)
    await sleep(200)
    const idsB = [...ns.getCurrentWindowSnapshot().ids]
    const tabB1 = idsB[idsB.length - 1]
    await bench.attachProjectToNewtab({
      browserTabId: tabB1,
      projectPath: '/tmp/radius-cross-move-b',
      projectLabel: 'Cross Move B',
    })
    await sleep(400)
    const groupsAfterAttach = groupsNow()
    const groupA = groupsAfterAttach.find((entry) => entry.tabIds.includes(tabA1))?.id
    const groupB = groupsAfterAttach.find((entry) => entry.tabIds.includes(tabB1))?.id
    if (!groupA || !groupB || groupA === groupB) {
      throw new Error('project attach did not produce two groups: ' + JSON.stringify(groupsAfterAttach))
    }
    const tabA2 = await bench.addTabToGroupRightFromUi(groupA)
    await sleep(400)
    const tabA3 = await bench.addTabToGroupRightFromUi(groupA)
    await sleep(400)
    const captureRows = () => Array.from(document.querySelectorAll('.tabs-sidebar [data-row-kind]')).map((row) => ({
      groupId: row.getAttribute('data-group-id'),
      kind: row.getAttribute('data-row-kind'),
      tabId: Number(row.querySelector('[data-tab-id]')?.getAttribute('data-tab-id')) || null,
    }))
    const before = { groups: groupsNow(), native: nativeNow(), rows: captureRows() }
    // Quentin's repro moves the tab in the sidebar: the drag commit path.
    const moved = await bench.moveTabToSidebarSlot([tabA3], 0, { groupId: groupB })
    await sleep(800)
    const after = { groups: groupsNow(), native: nativeNow(), rows: captureRows() }
    // Round trip (Quentin's refined repro): move the same tab back to its
    // original group. The destination group must gain exactly that tab —
    // the other group's members must not ride along.
    const movedBack = await bench.moveTabToSidebarSlot([tabA3], 0, { groupId: groupA })
    await sleep(800)
    const afterRoundTrip = { groups: groupsNow(), native: nativeNow(), rows: captureRows() }
    // Cross swap: move A's tab to B again, then move B's ORIGINAL tab to A.
    // Each group must end with exactly the members it was given.
    await bench.moveTabToSidebarSlot([tabA3], 0, { groupId: groupB })
    await sleep(800)
    await bench.moveTabToSidebarSlot([tabB1], 0, { groupId: groupA })
    await sleep(800)
    const afterCrossSwap = { groups: groupsNow(), native: nativeNow(), rows: captureRows() }
    return {
      tabA1, tabA2, tabA3, tabB1, groupA, groupB,
      before, after, moved, movedBack, afterRoundTrip, afterCrossSwap,
    }
  }})()`
}

  defineCase('Radius keeps source group membership when moving one tab to another project group', { timeout: 300_000 }, async () => {
    const electronPath = discoverElectronPath()
    const userDataDir = await mkdtemp(join(tmpdir(), 'radius-cross-group-move-e2e-'))
    await seedAuthenticatedRadiusProfile(userDataDir, 'cross_group_move')

    const cdpPort = 28400 + Math.floor(Math.random() * 1000)
    const vitePort = 56400 + Math.floor(Math.random() * 1000)
    const app = launchRadius({ electronPath, userDataDir, cdpPort, vitePort })
    let hostClient = null

    try {
      const hostTarget = await waitForTarget(
        cdpPort,
        (target) => target.type === 'page' && (
          String(target.url).includes(`127.0.0.1:${vitePort}`) ||
          String(target.url).includes(`localhost:${vitePort}`)
        ),
        APP_READY_TIMEOUT_MS,
        'Radius host target',
      )
      hostClient = new CdpClient(hostTarget.webSocketDebuggerUrl)
      await waitForCurrentWindowBridge(hostClient)

      const result = await hostClient.evaluate(crossGroupMoveMembershipScript(), {
        awaitPromise: true,
      })
      const groupARecord = result.after.groups.find((entry) => entry.id === result.groupA)
      const groupBRecord = result.after.groups.find((entry) => entry.id === result.groupB)
      assert.ok(groupARecord, JSON.stringify(result.after))
      assert.ok(groupBRecord, JSON.stringify(result.after))
      assert.deepEqual(
        [...groupARecord.tabIds].sort((a, b) => a - b),
        [result.tabA1, result.tabA2].sort((a, b) => a - b),
        `source group must keep its remaining tabs: ${JSON.stringify(result)}`,
      )
      assert.deepEqual(
        [...groupBRecord.tabIds].sort((a, b) => a - b),
        [result.tabB1, result.tabA3].sort((a, b) => a - b),
        `target group must gain exactly the moved tab: ${JSON.stringify(result)}`,
      )
      // The rendered sidebar rows must agree with the records: remaining
      // source tabs stay under group A's header, only the moved tab renders
      // under group B.
      for (const tabId of [result.tabA1, result.tabA2]) {
        const row = result.after.rows.find((entry) => entry.tabId === tabId)
        assert.ok(row, `missing sidebar row for tab ${tabId}: ${JSON.stringify(result.after.rows)}`)
        assert.equal(
          row.groupId,
          result.groupA,
          `tab ${tabId} must render under its own group: ${JSON.stringify(result.after.rows)}`,
        )
      }
      const movedRow = result.after.rows.find((entry) => entry.tabId === result.tabA3)
      assert.ok(movedRow, JSON.stringify(result.after.rows))
      assert.equal(
        movedRow.groupId,
        result.groupB,
        `moved tab must render under the target group: ${JSON.stringify(result.after.rows)}`,
      )
      const roundTripA = result.afterRoundTrip.groups.find((entry) => entry.id === result.groupA)
      const roundTripB = result.afterRoundTrip.groups.find((entry) => entry.id === result.groupB)
      assert.ok(roundTripA && roundTripB, JSON.stringify(result.afterRoundTrip))
      assert.deepEqual(
        [...roundTripA.tabIds].sort((a, b) => a - b),
        [result.tabA1, result.tabA2, result.tabA3].sort((a, b) => a - b),
        `round trip: source group must regain exactly the moved tab: ${JSON.stringify(result.afterRoundTrip)}`,
      )
      assert.deepEqual(
        [...roundTripB.tabIds].sort((a, b) => a - b),
        [result.tabB1],
        `round trip: the other group's members must not ride along: ${JSON.stringify(result.afterRoundTrip)}`,
      )
      const nativeB1 = result.afterRoundTrip.native.memberships.find((entry) => entry.id === result.tabB1)
      const nativeA3 = result.afterRoundTrip.native.memberships.find((entry) => entry.id === result.tabA3)
      assert.notEqual(
        nativeB1?.groupId,
        nativeA3?.groupId,
        `round trip: native membership must keep the groups distinct: ${JSON.stringify(result.afterRoundTrip.native)}`,
      )
      const crossSwapA = result.afterCrossSwap.groups.find((entry) => entry.id === result.groupA)
      const crossSwapB = result.afterCrossSwap.groups.find((entry) => entry.id === result.groupB)
      assert.ok(crossSwapA && crossSwapB, JSON.stringify(result.afterCrossSwap))
      assert.deepEqual(
        [...crossSwapA.tabIds].sort((a, b) => a - b),
        [result.tabA1, result.tabA2, result.tabB1].sort((a, b) => a - b),
        `cross swap: group A must hold its two tabs plus B's moved tab: ${JSON.stringify(result.afterCrossSwap)}`,
      )
      assert.deepEqual(
        [...crossSwapB.tabIds].sort((a, b) => a - b),
        [result.tabA3],
        `cross swap: group B must hold exactly the tab moved into it: ${JSON.stringify(result.afterCrossSwap)}`,
      )
    } catch (error) {
      const output = app.output()
      error.message += `\n\n--- Radius stdout tail ---\n${output.stdout.slice(-8_000)}\n--- Radius stderr tail ---\n${output.stderr.slice(-8_000)}`
      throw error
    } finally {
      hostClient?.close()
      await stopRadius(app)
      await removeUserDataDir(userDataDir)
    }
  })

export const PARTS = {
  events: [
    'Radius current-window events stay fresh and ordered across webContents tab mutations',
    'Radius keeps source group membership when moving one tab to another project group',
  ],
  parity: [
    'Radius workspace model parity settles clean across tab mutations',
  ],
  panes: [
    'Cmd+T from a pinned tab publishes every new tab to the sidebar immediately',
    'Radius preserves three panes across consecutive right splits',
    'Radius adjacent and Cmd+number shortcuts use native slots and restore split focus',
    'Radius switches a reused content viewport with one atomic native replacement',
    'Radius paints sidebar tab selection before mouse release without replaying activation',
    'Radius detaches a live-restorable closed tab behind an active split',
  ],
  groups: [
    'Radius restores, rematerializes, inserts into, and reorders native tab groups',
    'Radius preserves ordinary and project group topology across close permutations',
    'Radius keeps an attached project chat grouped when a newly added project tab is ungrouped',
    'Radius closes a newly added project tab without creating an ungrouped replacement',
    'Radius keeps Read Anything disabled in product chrome',
  ],
}

/** The case names no part registers, and the part names no case defines. */
export function unassignedCases() {
  const assigned = Object.values(PARTS).flat()
  return {
    missing: [...cases.keys()].filter((name) => !assigned.includes(name)),
    unknown: assigned.filter((name) => !cases.has(name)),
    duplicated: assigned.filter((name, index) => assigned.indexOf(name) !== index),
  }
}

/** Registers the node:test tests of one PARTS entry. */
export function registerPart(part) {
  const { missing, unknown, duplicated } = unassignedCases()
  if (!PARTS[part] || missing.length || unknown.length || duplicated.length) {
    throw new Error(`current-window e2e PARTS out of date: ${JSON.stringify({ part, missing, unknown, duplicated })}`)
  }
  for (const name of PARTS[part]) {
    if (process.platform !== 'darwin') test(name, { skip: 'macOS local Electron smoke only' }, () => {})
    else test(name, cases.get(name).options, cases.get(name).fn)
  }
}
