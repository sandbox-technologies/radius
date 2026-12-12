/* global process, URL */

import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import WebSocket from 'ws'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '../../..')
const radiusRoot = join(repoRoot, 'radius')
const APP_READY_TIMEOUT_MS = Number(process.env.RADIUS_SHORTCUT_APP_READY_TIMEOUT_MS || 180_000)
const COMMAND_TIMEOUT_MS = 20_000
const CHROMIUM_UNSAFE_PORTS = new Set([
  6000,
  6566,
  6665,
  6666,
  6667,
  6668,
  6669,
  6697,
  10080,
])

function sleep(ms) {
  return new Promise((resolveSleep) => globalThis.setTimeout(resolveSleep, ms))
}

function uniquePort(base) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const port = base + Math.floor(Math.random() * 1000)
    if (!CHROMIUM_UNSAFE_PORTS.has(port)) return port
  }
  throw new Error(`Unable to choose a Chromium-safe port from base ${base}`)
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

async function waitForTarget(cdpPort, predicate, timeoutMs, label) {
  const startedAt = Date.now()
  let lastTargets = []
  while (Date.now() - startedAt < timeoutMs) {
    try {
      lastTargets = await fetchJson(`http://127.0.0.1:${cdpPort}/json/list`)
      const target = lastTargets.find(predicate)
      if (target?.webSocketDebuggerUrl) return target
    } catch {
      // Radius or CDP may still be starting.
    }
    await sleep(250)
  }
  throw new Error(
    `Timed out waiting for ${label}. Saw: ${lastTargets.map((target) => `${target.type}:${target.url}`).join(', ')}`,
  )
}

async function waitForValue(read, predicate, label, timeoutMs = 20_000) {
  const startedAt = Date.now()
  let lastValue = null
  let lastError = null
  while (Date.now() - startedAt < timeoutMs) {
    try {
      lastValue = await read()
      if (predicate(lastValue)) return lastValue
    } catch (error) {
      lastError = error
    }
    await sleep(150)
  }
  throw new Error(
    `Timed out waiting for ${label}; last=${JSON.stringify(lastValue)}; error=${lastError?.message || 'none'}`,
  )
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

  async send(method, params = {}) {
    await this.opened
    const id = this.nextId
    this.nextId += 1
    return await new Promise((resolveSend, rejectSend) => {
      const timer = globalThis.setTimeout(() => {
        this.pending.delete(id)
        rejectSend(new Error(`CDP command timed out: ${method}`))
      }, COMMAND_TIMEOUT_MS)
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
    })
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
    try {
      this.ws.close()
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

async function seedAuthenticatedRadiusProfile(userDataDir) {
  const now = Date.now()
  const sessionId = 'sess_shortcut_routing'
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
        refreshToken: 'refresh_shortcut_routing',
        user: {
          id: 'user_shortcut_routing',
          email: 'shortcut-routing@example.test',
          firstName: 'Shortcut',
          lastName: 'Routing',
        },
        sessionId,
        expiresAt: now + 60 * 60 * 1000,
      },
      pkce: null,
    }),
    'utf8',
  )
}

function launchRadius({ electronPath, userDataDir, cdpPort, vitePort }) {
  const debugLogPath = join(userDataDir, 'radius-shortcut-routing.log')
  const env = {
    ...process.env,
    BROWSER_SHELL_USER_DATA_DIR: userDataDir,
    BSHELL_TEST_BRIDGE: '1',
    RADIUS_ELECTRON_EXEC_PATH: electronPath,
    ELECTRON_EXEC_PATH: electronPath,
    REMOTE_DEBUGGING_PORT: String(cdpPort),
    ELECTRON_ENABLE_LOGGING: '1',
    ELECTRON_CLI_ARGS: JSON.stringify([
      `--remote-debugging-port=${cdpPort}`,
      '--disable-features=CalculateNativeWinOcclusion',
      '--enable-logging=file',
      `--log-file=${debugLogPath}`,
      '--use-mock-keychain',
    ]),
    ELECTRON_EARLY_REGISTER_SCHEMES: '[{"scheme":"radius","privileges":{"standard":true,"secure":true,"supportFetchAPI":true,"corsEnabled":true}}]',
    ELECTRON_OS_CRYPT_APP_NAME: 'Radius Shortcut Test',
    VITE_DEV_PORT: String(vitePort),
    VITE_DISABLE_RENDERER_INSTANT_TAB_PREVIEW: '1',
    VITE_INSPECTOR_CHAT_BASE_URL: 'http://localhost:3090',
    MAIN_VITE_WORKOS_CLIENT_ID: 'client_test_radius_shortcuts',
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

  const child = spawn(process.execPath, ['./scripts/launch-electron.cjs', 'dev'], {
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
    debugLogPath,
    output: () => ({ stdout, stderr }),
  }
}

async function stopRadius(app) {
  if (!app?.child?.pid) return
  try {
    process.kill(-app.child.pid, 'SIGTERM')
  } catch {
    try {
      app.child.kill('SIGTERM')
    } catch {
      // Already gone.
    }
  }
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (app.child.exitCode !== null) return
    await sleep(200)
  }
  try {
    process.kill(-app.child.pid, 'SIGKILL')
  } catch {
    try {
      app.child.kill('SIGKILL')
    } catch {
      // Already gone.
    }
  }
}

async function waitForBridge(hostClient) {
  await waitForValue(
    () => hostClient.evaluate(`(() => {
      const requiredTabApis = [
        'getAll',
        'fromId',
        'fromIds',
        'closeTabs',
        'closeActiveTab',
        'createActiveTab',
        'restoreWindowSession',
        'onCurrentWindowChanged',
        'onCurrentWindowTabMutationAck',
        'getCurrentWindowSnapshot',
        'onCurrentWindowSnapshotChanged',
        'materializeTab',
        'validateCurrentWindowTabModel',
        'applyTabTransaction',
        'transferTabsIntoCurrentWindow',
        'onCurrentWindowLayoutChanged',
        'getTabLayoutSnapshot',
        'setTabLayoutSnapshot',
        'getTabGroups',
        'deleteTabGroup',
      ];
      const namespace = window.webContents;
      return {
        ready: Boolean(window.__browserShellBenchmark && window.browserShell),
        hasBrowserShell: Boolean(window.browserShell),
        hasBenchmarkBridge: Boolean(window.__browserShellBenchmark),
        hasWebContents: Boolean(namespace),
        missingTabApis: requiredTabApis.filter((name) => typeof namespace?.[name] !== 'function'),
        webContentsKeys: namespace ? Object.keys(namespace).sort() : [],
      };
    })()`),
    (value) => value?.ready === true,
    'Radius benchmark bridge',
    APP_READY_TIMEOUT_MS,
  )
}

async function collectPageDiagnostics(hostClient, script, pageTimeoutMs = 5_000) {
  return await hostClient.evaluate(
    `window.__browserShellBenchmark.collectPageDiagnostics(${JSON.stringify({
      script,
      pageVisibleOnly: false,
      limit: 20,
      pageTimeoutMs,
    })})`,
    { awaitPromise: true },
  )
}

async function collectGuestDiagnostics(hostClient, tabId, script, pageTimeoutMs = 5_000) {
  const results = await collectPageDiagnostics(hostClient, script, pageTimeoutMs)
  const result = Array.isArray(results)
    ? results.find((candidate) => Number(candidate.tabId) === Number(tabId))
    : null
  if (!result) {
    throw new Error(`Missing page diagnostics for tab ${tabId}: ${JSON.stringify(results)}`)
  }
  if (result.error) {
    throw new Error(`Page diagnostics failed for tab ${tabId}: ${result.error}`)
  }
  return result.diagnostics
}

function hostContentViewRectScript(tabId) {
  return `(async () => {
    const tabId = ${JSON.stringify(tabId)};
    const cv = Array.from(document.querySelectorAll('contentview')).find((candidate) => {
      try {
        return Number(candidate.getWebContentsId?.()) === tabId
          || Number(candidate.getBoundWebContentsId?.()) === tabId;
      } catch {
        return false;
      }
    });
    const rect = cv
      ? cv.getBoundingClientRect()
      : (await window.browserShell.getNativeBrowserShellViewportDiagnosticsForTest(tabId))
          ?.hostViewportRectOverride;
    if (!rect) throw new Error('missing hosted viewport for tab ' + tabId);
    return {
      left: Math.round(rect.left ?? rect.x),
      top: Math.round(rect.top ?? rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  })()`
}

async function guestPoint(hostClient, tabId, selector) {
  const [hostRect, guestRect] = await Promise.all([
    hostClient.evaluate(hostContentViewRectScript(tabId), { awaitPromise: true }),
    collectGuestDiagnostics(hostClient, tabId, `(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node) return null;
      const rect = node.getBoundingClientRect();
      return {
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    })()`),
  ])
  if (!guestRect) throw new Error(`Missing guest selector ${selector} in tab ${tabId}`)
  return {
    x: Math.round(hostRect.left + guestRect.left + guestRect.width / 2),
    y: Math.round(hostRect.top + guestRect.top + guestRect.height / 2),
  }
}

async function hostPointToScreenPoint(hostClient, point) {
  const metrics = await hostClient.evaluate(`(() => ({
    screenX: window.screenX,
    screenY: window.screenY,
    outerHeight: window.outerHeight,
    innerHeight: window.innerHeight,
  }))()`)
  return {
    x: Math.round(metrics.screenX + point.x),
    y: Math.round(metrics.screenY + (metrics.outerHeight - metrics.innerHeight) + point.y),
  }
}

async function createNativeInputHelper() {
  const dir = await mkdtemp(join(tmpdir(), 'radius-shortcut-native-input-'))
  const sourcePath = join(dir, 'native-input.m')
  const binaryPath = join(dir, 'native-input')
  await writeFile(sourcePath, `
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <ctype.h>
#import <stdlib.h>
#import <string.h>
#import <unistd.h>

static CGKeyCode KeyCodeForChar(char c) {
  switch (tolower(c)) {
    case 'a': return 0;
    case 'f': return 3;
    case 'z': return 6;
    case 'x': return 7;
    case 'c': return 8;
    case 'v': return 9;
    case 'd': return 2;
    case 'e': return 14;
    case 'g': return 5;
    case 'h': return 4;
    case 'n': return 45;
    case 'r': return 15;
    case 's': return 1;
    case 't': return 17;
    case 'u': return 32;
    case 'i': return 34;
    case 'l': return 37;
    case 'p': return 35;
    case 'o': return 31;
    case 'w': return 13;
    case ' ': return 49;
    default: return UINT16_MAX;
  }
}

static CGKeyCode KeyCodeForName(const char* name) {
  if (strcmp(name, "tab") == 0) return 48;
  return KeyCodeForChar(name[0]);
}

static void PostKey(CGEventSourceRef source, CGKeyCode keyCode, bool down, CGEventFlags flags) {
  CGEventRef event = CGEventCreateKeyboardEvent(source, keyCode, down);
  if (!event) exit(3);
  CGEventSetFlags(event, flags);
  CGEventPost(kCGHIDEventTap, event);
  CFRelease(event);
}

static void PostMouse(CGEventSourceRef source, CGEventType type, CGPoint point, int clickState) {
  CGEventRef event = CGEventCreateMouseEvent(source, type, point, kCGMouseButtonLeft);
  if (!event) exit(4);
  CGEventSetIntegerValueField(event, kCGMouseEventClickState, clickState);
  CGEventPost(kCGHIDEventTap, event);
  CFRelease(event);
}

static CGEventFlags FlagsForName(const char* name) {
  CGEventFlags flags = 0;
  if (strstr(name, "cmd")) flags |= kCGEventFlagMaskCommand;
  if (strstr(name, "shift")) flags |= kCGEventFlagMaskShift;
  if (strstr(name, "alt")) flags |= kCGEventFlagMaskAlternate;
  if (strstr(name, "ctrl")) flags |= kCGEventFlagMaskControl;
  return flags;
}

static void PostShortcut(CGEventSourceRef source, CGKeyCode keyCode, CGEventFlags flags) {
  CGEventFlags active = 0;
  if (flags & kCGEventFlagMaskCommand) {
    active |= kCGEventFlagMaskCommand;
    PostKey(source, 55, true, active);
  }
  if (flags & kCGEventFlagMaskAlternate) {
    active |= kCGEventFlagMaskAlternate;
    PostKey(source, 58, true, active);
  }
  if (flags & kCGEventFlagMaskShift) {
    active |= kCGEventFlagMaskShift;
    PostKey(source, 56, true, active);
  }
  if (flags & kCGEventFlagMaskControl) {
    active |= kCGEventFlagMaskControl;
    PostKey(source, 59, true, active);
  }
  usleep(25000);
  PostKey(source, keyCode, true, active);
  usleep(50000);
  PostKey(source, keyCode, false, active);
  usleep(25000);
  if (flags & kCGEventFlagMaskControl) {
    active &= ~kCGEventFlagMaskControl;
    PostKey(source, 59, false, active);
  }
  if (flags & kCGEventFlagMaskShift) {
    active &= ~kCGEventFlagMaskShift;
    PostKey(source, 56, false, active);
  }
  if (flags & kCGEventFlagMaskAlternate) {
    active &= ~kCGEventFlagMaskAlternate;
    PostKey(source, 58, false, active);
  }
  if (flags & kCGEventFlagMaskCommand) {
    active &= ~kCGEventFlagMaskCommand;
    PostKey(source, 55, false, active);
  }
}

int main(int argc, char** argv) {
  if (argc < 2) return 2;

  if (strcmp(argv[1], "activate") == 0 && argc >= 3) {
    pid_t pid = (pid_t)strtol(argv[2], NULL, 10);
    NSRunningApplication* application =
        [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    if (!application) return 9;
    BOOL activated = [application activateWithOptions:
        NSApplicationActivateAllWindows | NSApplicationActivateIgnoringOtherApps];
    return activated ? 0 : 10;
  }

  CGEventSourceRef source = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
  if (!source) return 5;

  if (strcmp(argv[1], "click") == 0 && argc >= 4) {
    CGPoint point = CGPointMake(strtod(argv[2], NULL), strtod(argv[3], NULL));
    PostMouse(source, kCGEventMouseMoved, point, 0);
    usleep(80000);
    PostMouse(source, kCGEventLeftMouseDown, point, 1);
    usleep(50000);
    PostMouse(source, kCGEventLeftMouseUp, point, 1);
  } else if (strcmp(argv[1], "shortcut") == 0 && argc >= 4) {
    CGKeyCode keyCode = KeyCodeForName(argv[2]);
    if (keyCode == UINT16_MAX) return 6;
    CGEventFlags flags = FlagsForName(argv[3]);
    PostShortcut(source, keyCode, flags);
  } else if (strcmp(argv[1], "text") == 0 && argc >= 3) {
    const char* value = argv[2];
    for (size_t i = 0; i < strlen(value); ++i) {
      CGKeyCode keyCode = KeyCodeForChar(value[i]);
      if (keyCode == UINT16_MAX) return 7;
      PostKey(source, keyCode, true, 0);
      usleep(12000);
      PostKey(source, keyCode, false, 0);
      usleep(18000);
    }
  } else {
    return 8;
  }

  CFRelease(source);
  return 0;
}
`, 'utf8')

  const compile = spawnSync('/usr/bin/clang', [
    '-framework',
    'AppKit',
    '-framework',
    'ApplicationServices',
    sourcePath,
    '-o',
    binaryPath,
  ], { encoding: 'utf8' })
  if (compile.status !== 0) {
    throw new Error(`Failed to compile native shortcut helper:\n${compile.stdout}\n${compile.stderr}`)
  }
  return { binaryPath, dir }
}

function findDescendantElectronPid(rootPid, electronPath) {
  const result = spawnSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`ps failed: ${result.stderr}`)

  const processes = result.stdout.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), command: match[3] }] : []
  })
  const descendants = new Set([rootPid])
  let changed = true
  while (changed) {
    changed = false
    for (const processInfo of processes) {
      if (!descendants.has(processInfo.pid) && descendants.has(processInfo.ppid)) {
        descendants.add(processInfo.pid)
        changed = true
      }
    }
  }

  return processes.find((processInfo) => (
    descendants.has(processInfo.pid)
      && processInfo.command.includes(electronPath)
      && !processInfo.command.includes('--type=')
  ))?.pid ?? null
}

function runNativeInput(helperPath, args) {
  const result = spawnSync(helperPath, args, { encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`Native input failed (${args.join(' ')}):\n${result.stdout}\n${result.stderr}`)
  }
}

async function activateRadius(helperPath, electronPid) {
  runNativeInput(helperPath, ['activate', String(electronPid)])
  await sleep(250)
}

async function trustedGuestClick(
  hostClient,
  tabId,
  selector,
  helperPath,
  electronPid,
  { activateApplication = true, retryClick = true } = {},
) {
  const hostPoint = await guestPoint(hostClient, tabId, selector)
  const screenPoint = await hostPointToScreenPoint(hostClient, hostPoint)
  if (activateApplication) await activateRadius(helperPath, electronPid)
  runNativeInput(helperPath, ['click', String(screenPoint.x), String(screenPoint.y)])
  if (retryClick) {
    // An inactive macOS window may consume the first click solely to become key.
    await sleep(200)
    runNativeInput(helperPath, ['click', String(screenPoint.x), String(screenPoint.y)])
  }
  await sleep(200)
  return screenPoint
}

async function ensureGuestFocus(hostClient, tabId, activeElement, helperPath, electronPid) {
  const current = await readFixtureState(hostClient, tabId)
  if (current?.documentHasFocus !== true || current?.activeElement !== activeElement) {
    await activateRadius(helperPath, electronPid)
  }
  await waitForValue(
    () => readFixtureState(hostClient, tabId),
    (state) => state?.documentHasFocus === true && state?.activeElement === activeElement,
    `focused guest element ${activeElement}`,
  )
}

async function sendShortcut(
  hostClient,
  tabId,
  activeElement,
  helperPath,
  electronPid,
  key,
  modifiers = 'cmd',
) {
  await ensureGuestFocus(hostClient, tabId, activeElement, helperPath, electronPid)
  runNativeInput(helperPath, ['shortcut', key, modifiers])
  await sleep(200)
}

async function typeText(hostClient, tabId, activeElement, helperPath, electronPid, value) {
  await ensureGuestFocus(hostClient, tabId, activeElement, helperPath, electronPid)
  runNativeInput(helperPath, ['text', value])
  await sleep(250)
}

function writeClipboard(value) {
  const result = spawnSync('/usr/bin/pbcopy', [], {
    encoding: 'utf8',
    input: value,
  })
  if (result.status !== 0) throw new Error(`pbcopy failed: ${result.stderr}`)
}

function readClipboard() {
  const result = spawnSync('/usr/bin/pbpaste', [], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`pbpaste failed: ${result.stderr}`)
  return result.stdout
}

function shortcutFixtureHtml({ popup }) {
  const inputType = popup ? 'password' : 'text'
  const inputValue = popup ? '' : 'seed'
  const title = popup ? 'Radius Popup Shortcut Fixture' : 'Radius Shortcut Fixture'
  const popupButton = popup
    ? ''
    : '<button id="open-popup" type="button">Open password popup</button>'
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <title>${title}</title>
    <style>
      body { margin: 0; background: #f5f7fb; font: 16px -apple-system, BlinkMacSystemFont, sans-serif; }
      main { box-sizing: border-box; max-width: 720px; margin: 40px auto; padding: 28px; background: white; }
      input { box-sizing: border-box; width: 100%; padding: 14px; font: inherit; }
      button { margin-top: 24px; padding: 12px 16px; font: inherit; }
      pre { white-space: pre-wrap; overflow-wrap: anywhere; }
    </style>
  </head>
  <body>
    <main>
      <h1>${title}</h1>
      <label for="editor">${popup ? 'Password' : 'Editor'}</label>
      <input id="editor" type="${inputType}" value="${inputValue}" autocomplete="off">
      ${popup ? '' : `
        <div id="document-surface" tabindex="0">Figma-like document surface</div>
        <textarea id="figma-text-editor">edited text</textarea>
      `}
      ${popupButton}
      <pre id="events"></pre>
    </main>
    <script>
      window.shortcutFixture = {
        events: [],
        consumeFind: true,
        findCount: 0,
        pasteWithoutFormattingCount: 0,
        documentUndoCount: 0,
        documentRedoCount: 0,
        documentValue: 'edited',
        textUndoCount: 0,
        textRedoCount: 0,
      };
      const editor = document.getElementById('editor');
      const events = document.getElementById('events');
      const record = (event) => {
        const modifiers = [event.metaKey && 'meta', event.ctrlKey && 'ctrl', event.altKey && 'alt', event.shiftKey && 'shift']
          .filter(Boolean)
          .join('+');
        window.shortcutFixture.events.push(event.type + ':' + modifiers + ':' + (event.key || '') + ':' + (event.inputType || ''));
        events.textContent = window.shortcutFixture.events.slice(-30).join('\\n');
      };
      for (const type of ['keydown', 'beforeinput', 'input', 'copy', 'cut', 'paste']) {
        document.addEventListener(type, record, true);
      }
      document.addEventListener('keydown', (event) => {
        const key = String(event.key || '').toLowerCase();
        if ((event.metaKey || event.ctrlKey) && key === 'f') {
          window.shortcutFixture.findCount += 1;
          if (window.shortcutFixture.consumeFind) event.preventDefault();
        }
        if (event.metaKey && event.shiftKey && key === 'v') {
          window.shortcutFixture.pasteWithoutFormattingCount += 1;
        }
        if (document.activeElement?.id === 'document-surface' && event.metaKey && key === 'z') {
          event.preventDefault();
          if (event.shiftKey) {
            window.shortcutFixture.documentRedoCount += 1;
            window.shortcutFixture.documentValue = 'edited';
          } else {
            window.shortcutFixture.documentUndoCount += 1;
            window.shortcutFixture.documentValue = 'original';
          }
        }
        if (document.activeElement?.id === 'figma-text-editor' && event.metaKey && key === 'z') {
          event.preventDefault();
          if (event.shiftKey) {
            window.shortcutFixture.textRedoCount += 1;
            event.target.value = 'custom redo';
          } else {
            window.shortcutFixture.textUndoCount += 1;
            event.target.value = 'custom undo';
          }
        }
      }, true);
      document.getElementById('open-popup')?.addEventListener('click', () => {
        window.shortcutPopup = window.open('/popup', 'radius-shortcut-popup', 'popup=yes,width=620,height=520');
      });
    </script>
  </body>
</html>`
}

function createShortcutFixtureServer() {
  const server = createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1')
    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/popup')) {
      response.writeHead(200, {
        'cache-control': 'no-store',
        'content-type': 'text/html; charset=utf-8',
      })
      response.end(shortcutFixtureHtml({ popup: url.pathname === '/popup' }))
      return
    }
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    response.end('not found')
  })
  return {
    server,
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  }
}

function fixtureStateScript() {
  return `(() => {
    const editor = document.getElementById('editor');
    return {
      activeElement: document.activeElement?.id || '',
      documentHasFocus: document.hasFocus(),
      documentRedoCount: window.shortcutFixture?.documentRedoCount || 0,
      documentUndoCount: window.shortcutFixture?.documentUndoCount || 0,
      documentValue: window.shortcutFixture?.documentValue || '',
      events: window.shortcutFixture?.events || [],
      findCount: window.shortcutFixture?.findCount || 0,
      pasteWithoutFormattingCount: window.shortcutFixture?.pasteWithoutFormattingCount || 0,
      selectionStart: editor?.selectionStart ?? null,
      selectionEnd: editor?.selectionEnd ?? null,
      textEditorValue: document.getElementById('figma-text-editor')?.value ?? null,
      textRedoCount: window.shortcutFixture?.textRedoCount || 0,
      textUndoCount: window.shortcutFixture?.textUndoCount || 0,
      value: editor?.value ?? null,
    };
  })()`
}

async function readFixtureState(hostClient, tabId) {
  return await collectGuestDiagnostics(hostClient, tabId, fixtureStateScript())
}

async function probeNativeFindSession(hostClient) {
  return await hostClient.evaluate(`(async () => {
    const active = window.__browserShellBenchmark.snapshot().find((entry) => entry.active);
    const targetWebContentsId = active?.tabId ?? null;
    const diagnostics = Number.isInteger(targetWebContentsId)
      ? await window.browserShell.getNativeBrowserShellViewportDiagnosticsForTest(
          targetWebContentsId,
        )
      : null;
    const updateAccepted = Number.isInteger(targetWebContentsId)
      ? await window.browserShell.updateFindInPage({
          sessionId: 'browser-shell-find',
          targetWebContentsId,
          viewportRect: { x: 0, y: 0, width: 0, height: 0 },
        })
      : false;
    return {
      browserSplitContentCount: document.querySelectorAll('.browser-split-content').length,
      diagnostics,
      targetWebContentsId,
      updateAccepted,
    };
  })()`, { awaitPromise: true })
}

function assertRectsWithin(actual, expected, tolerance = 0.02) {
  assert.ok(actual && expected, 'both rectangles must be present')
  for (const key of ['x', 'y', 'width', 'height']) {
    assert.ok(
      Math.abs(actual[key] - expected[key]) <= tolerance,
      `${key} differs by more than ${tolerance}: ${actual[key]} vs ${expected[key]}`,
    )
  }
}

function isRadiusHostTarget(target, vitePort) {
  return target.type === 'page' && (
    String(target.url).includes(`localhost:${vitePort}`)
      || String(target.url).includes(`127.0.0.1:${vitePort}`)
  )
}

if (process.platform !== 'darwin') {
  test('Radius routes native shortcuts across internal pages, web tabs, and page popups', {
    skip: 'macOS native shortcut regression only',
  }, () => {})
} else {
  test('Radius routes native shortcuts across internal pages, web tabs, and page popups', {
    timeout: 240_000,
  }, async () => {
    const electronPath = discoverElectronPath()
    const userDataDir = await mkdtemp(join(tmpdir(), 'radius-shortcut-routing-e2e-'))
    const nativeInput = await createNativeInputHelper()
    const fixture = createShortcutFixtureServer()
    await new Promise((resolveListen) => fixture.server.listen(0, '127.0.0.1', resolveListen))
    const fixturePort = fixture.server.address().port
    const fixtureUrl = `http://127.0.0.1:${fixturePort}/`
    const popupUrl = `http://127.0.0.1:${fixturePort}/popup`
    const cdpPort = uniquePort(28600)
    const vitePort = uniquePort(54800)
    const restoredCdpPort = uniquePort(29600)
    const restoredVitePort = uniquePort(55800)
    await seedAuthenticatedRadiusProfile(userDataDir)
    let activeCdpPort = cdpPort
    let app = launchRadius({ electronPath, userDataDir, cdpPort, vitePort })
    let hostClient = null
    let popupHostClient = null
    const debugContext = {
      electronPath,
      fixtureUrl,
      popupUrl,
      restoredCdpPort,
      restoredVitePort,
    }

    try {
      const hostTarget = await waitForTarget(
        cdpPort,
        (target) => isRadiusHostTarget(target, vitePort),
        APP_READY_TIMEOUT_MS,
        'primary Radius host target',
      )
      hostClient = new CdpClient(hostTarget.webSocketDebuggerUrl)
      await waitForBridge(hostClient)
      let electronPid = await waitForValue(
        () => findDescendantElectronPid(app.child.pid, electronPath),
        (pid) => Number.isInteger(pid) && pid > 0,
        'Radius Electron process',
      )
      debugContext.electronPid = electronPid

      const initialSnapshot = await waitForValue(
        () => hostClient.evaluate('window.__browserShellBenchmark.snapshot()'),
        (snapshot) => Array.isArray(snapshot) && snapshot.some((entry) => (
          entry.active && String(entry.url).startsWith('radius://chat/')
        )),
        'active Radius chat page',
      )
      const chatTab = initialSnapshot.find((entry) => (
        entry.active && String(entry.url).startsWith('radius://chat/')
      ))
      const chatTabId = chatTab?.tabId
      assert.equal(typeof chatTabId, 'number', 'Radius should start with an active chat page')
      debugContext.chatTabId = chatTabId
      await waitForValue(
        () => collectGuestDiagnostics(hostClient, chatTabId, `(() => ({
          readyState: document.readyState,
          hasApp: Boolean(document.getElementById('app')),
        }))()`),
        (state) => state?.readyState === 'complete' && state?.hasApp === true,
        'Radius chat page',
      )
      debugContext.chatPagePoint = await trustedGuestClick(
        hostClient,
        chatTabId,
        '#app',
        nativeInput.binaryPath,
        electronPid,
      )
      await waitForValue(
        () => collectGuestDiagnostics(
          hostClient,
          chatTabId,
          '({ documentHasFocus: document.hasFocus() })',
        ),
        (state) => state?.documentHasFocus === true,
        'focused Radius chat page',
      )
      await activateRadius(nativeInput.binaryPath, electronPid)
      runNativeInput(nativeInput.binaryPath, ['shortcut', 'f', 'cmd'])
      const nativeFindProbe = await waitForValue(
        () => probeNativeFindSession(hostClient),
        (probe) => probe?.updateAccepted === true,
        'native Find in Page presentation for chat Cmd+F',
      )
      debugContext.nativeFindProbe = nativeFindProbe
      assert.equal(nativeFindProbe?.browserSplitContentCount, 0)
      assert.equal(nativeFindProbe?.diagnostics?.viewportOwner, 'browser-window')
      assertRectsWithin(
        nativeFindProbe?.diagnostics?.hostViewportRectOverride,
        nativeFindProbe?.diagnostics?.geometry?.viewportRect,
      )
      assert.equal(
        nativeFindProbe?.updateAccepted,
        true,
        'native find update should resolve AppKit geometry from target WebContents identity',
      )
      await hostClient.evaluate(`(() => {
        void window.browserShell.hideFindInPage({ sessionId: 'browser-shell-find' });
      })()`)
      if (process.env.RADIUS_SHORTCUT_FIND_ONLY === '1') return

      const opened = await hostClient.evaluate(
        `window.__browserShellBenchmark.openTabSet(${JSON.stringify({
          activeUrl: fixtureUrl,
          backgroundUrls: [],
          forceNewActive: true,
          timeoutMs: 30_000,
        })})`,
        { awaitPromise: true },
      )
      const tabId = opened.activeTabId
      assert.equal(typeof tabId, 'number', 'fixture should open in an active Radius tab')
      debugContext.primaryTabId = tabId

      await waitForValue(
        () => readFixtureState(hostClient, tabId),
        (state) => state?.value === 'seed',
        'main shortcut fixture',
      )
      debugContext.primaryEditorPoint = await trustedGuestClick(
        hostClient,
        tabId,
        '#editor',
        nativeInput.binaryPath,
        electronPid,
      )
      await waitForValue(
        () => readFixtureState(hostClient, tabId),
        (state) => state?.activeElement === 'editor' && state?.documentHasFocus === true,
        'focused main editor',
      )
      const sendEditorShortcut = (key, modifiers = 'cmd') => sendShortcut(
        hostClient,
        tabId,
        'editor',
        nativeInput.binaryPath,
        electronPid,
        key,
        modifiers,
      )
      const typeEditorText = (value) => typeText(
        hostClient,
        tabId,
        'editor',
        nativeInput.binaryPath,
        electronPid,
        value,
      )

      await sendEditorShortcut('a')
      await typeEditorText('first')
      const afterInitialSelect = await readFixtureState(hostClient, tabId)
      debugContext.afterInitialSelect = afterInitialSelect
      assert.equal(afterInitialSelect.value, 'first', 'Cmd+A should select the editor')

      await sendEditorShortcut('a')
      await sendEditorShortcut('c')
      assert.equal(readClipboard(), 'first', 'Cmd+C should copy from the active Radius guest')

      writeClipboard('radius paste')
      await sendEditorShortcut('v')
      assert.equal((await readFixtureState(hostClient, tabId)).value, 'radius paste', 'Cmd+V should paste into the active Radius guest')

      await sendEditorShortcut('z')
      const afterUndo = await readFixtureState(hostClient, tabId)
      debugContext.afterUndo = afterUndo
      assert.equal(afterUndo.value, 'first', 'Cmd+Z should undo in the page')

      await sendEditorShortcut('z', 'cmd-shift')
      const afterRedo = await readFixtureState(hostClient, tabId)
      debugContext.afterRedo = afterRedo
      assert.equal(afterRedo.value, 'radius paste', 'Cmd+Shift+Z should redo in the page')

      writeClipboard('radius paste')
      await sendEditorShortcut('a')
      await sendEditorShortcut('v')

      await sendEditorShortcut('a')
      await sendEditorShortcut('x')
      assert.equal((await readFixtureState(hostClient, tabId)).value, '', 'Cmd+X should cut from the page')
      assert.equal(readClipboard(), 'radius paste')
      await sendEditorShortcut('v')
      assert.equal((await readFixtureState(hostClient, tabId)).value, 'radius paste')

      await sendEditorShortcut('a')
      writeClipboard('plain paste')
      await sendEditorShortcut('v', 'cmd-shift')
      const afterPasteWithoutFormatting = await readFixtureState(hostClient, tabId)
      debugContext.afterPasteWithoutFormatting = afterPasteWithoutFormatting
      assert.equal(
        afterPasteWithoutFormatting.value,
        'plain paste',
        'Cmd+Shift+V should use the browser paste-without-formatting route',
      )
      await trustedGuestClick(hostClient, tabId, '#document-surface', nativeInput.binaryPath, electronPid)
      const sendDocumentShortcut = (key, modifiers = 'cmd') => sendShortcut(
        hostClient,
        tabId,
        'document-surface',
        nativeInput.binaryPath,
        electronPid,
        key,
        modifiers,
      )
      await sendDocumentShortcut('z')
      let documentState = await readFixtureState(hostClient, tabId)
      assert.equal(documentState.documentValue, 'original', 'Cmd+Z should reach a Figma-like document surface')
      assert.equal(documentState.documentUndoCount, 1)
      await sendDocumentShortcut('z', 'cmd-shift')
      documentState = await readFixtureState(hostClient, tabId)
      assert.equal(documentState.documentValue, 'edited', 'Cmd+Shift+Z should reach a Figma-like document surface')
      assert.equal(documentState.documentRedoCount, 1)

      await trustedGuestClick(
        hostClient,
        tabId,
        '#figma-text-editor',
        nativeInput.binaryPath,
        electronPid,
      )
      await sendShortcut(
        hostClient,
        tabId,
        'figma-text-editor',
        nativeInput.binaryPath,
        electronPid,
        'z',
      )
      let textEditorState = await readFixtureState(hostClient, tabId)
      assert.equal(
        textEditorState.textEditorValue,
        'custom undo',
        'Cmd+Z should reach a Figma-like custom handler inside editable text',
      )
      assert.equal(textEditorState.textUndoCount, 1)
      await sendShortcut(
        hostClient,
        tabId,
        'figma-text-editor',
        nativeInput.binaryPath,
        electronPid,
        'z',
        'cmd-shift',
      )
      textEditorState = await readFixtureState(hostClient, tabId)
      assert.equal(
        textEditorState.textEditorValue,
        'custom redo',
        'Cmd+Shift+Z should reach a Figma-like custom handler inside editable text',
      )
      assert.equal(textEditorState.textRedoCount, 1)

      await trustedGuestClick(
        hostClient,
        tabId,
        '#document-surface',
        nativeInput.binaryPath,
        electronPid,
      )
      await sendDocumentShortcut('f')
      await sendDocumentShortcut('f', 'ctrl')
      const mainState = await readFixtureState(hostClient, tabId)
      debugContext.mainState = mainState
      assert.equal(mainState.findCount, 2, 'Cmd+F and Ctrl+F should be website-first')
      assert.equal(
        (await probeNativeFindSession(hostClient))?.updateAccepted,
        false,
        'website-consumed Cmd+F and Ctrl+F should not open Radius Find in Page',
      )
      await collectGuestDiagnostics(hostClient, tabId, `(() => {
        window.shortcutFixture.consumeFind = false;
        return true;
      })()`)
      await sendDocumentShortcut('f')
      const fallbackFindProbe = await waitForValue(
        () => probeNativeFindSession(hostClient),
        (probe) => probe?.updateAccepted === true,
        'native Find in Page fallback for an unhandled Cmd+F',
      )
      assert.equal(
        fallbackFindProbe?.targetWebContentsId,
        tabId,
        'an unhandled Cmd+F should open Radius Find in Page exactly once',
      )

      await activateRadius(nativeInput.binaryPath, electronPid)
      runNativeInput(nativeInput.binaryPath, ['shortcut', 'tab', 'ctrl'])
      const activeAfterFirstFindTabSwitch = await waitForValue(
        () => hostClient.evaluate(`(() => {
          const active = window.__browserShellBenchmark.snapshot().find((entry) => entry.active);
          return active?.tabId ?? null;
        })()`),
        (activeTabId) => Number.isInteger(activeTabId) && activeTabId !== tabId,
        'first Ctrl+Tab after native Find in Page',
      )
      debugContext.activeAfterFirstFindTabSwitch = activeAfterFirstFindTabSwitch

      await activateRadius(nativeInput.binaryPath, electronPid)
      runNativeInput(nativeInput.binaryPath, ['shortcut', 'tab', 'ctrl'])
      await waitForValue(
        () => hostClient.evaluate(`(() => {
          const active = window.__browserShellBenchmark.snapshot().find((entry) => entry.active);
          return active?.tabId ?? null;
        })()`),
        (activeTabId) => activeTabId === tabId,
        'second Ctrl+Tab after native Find in Page',
      )

      await hostClient.evaluate(`(() => {
        void window.browserShell.hideFindInPage({ sessionId: 'browser-shell-find' });
      })()`)

      const targetsBeforePopup = await fetchJson(`http://127.0.0.1:${cdpPort}/json/list`)
      const targetIdsBeforePopup = new Set(targetsBeforePopup.map((target) => target.id))
      debugContext.popupButtonPoint = await trustedGuestClick(
        hostClient,
        tabId,
        '#open-popup',
        nativeInput.binaryPath,
        electronPid,
        { retryClick: false },
      )

      const popupHostTarget = await waitForTarget(
        cdpPort,
        (target) => isRadiusHostTarget(target, vitePort) && !targetIdsBeforePopup.has(target.id),
        30_000,
        'Radius page-popup host target',
      )
      popupHostClient = new CdpClient(popupHostTarget.webSocketDebuggerUrl)
      await waitForBridge(popupHostClient)
      const popupSnapshot = await waitForValue(
        () => popupHostClient.evaluate('window.__browserShellBenchmark.snapshot()'),
        (snapshot) => Array.isArray(snapshot) && snapshot.some((entry) => String(entry.url).startsWith(popupUrl)),
        'page-popup ContentView',
        30_000,
      )
      const popupTab = popupSnapshot.find((entry) => String(entry.url).startsWith(popupUrl))
      const popupTabId = popupTab?.tabId
      assert.equal(typeof popupTabId, 'number', 'popup should expose its ContentView through the Radius bridge')
      debugContext.popupTabId = popupTabId

      debugContext.popupEditorPoint = await trustedGuestClick(
        popupHostClient,
        popupTabId,
        '#editor',
        nativeInput.binaryPath,
        electronPid,
        { activateApplication: false },
      )
      await waitForValue(
        () => readFixtureState(popupHostClient, popupTabId),
        (state) => state?.activeElement === 'editor' && state?.documentHasFocus === true,
        'focused popup editor',
      )
      const sendPopupShortcut = (key, modifiers = 'cmd') => sendShortcut(
        popupHostClient,
        popupTabId,
        'editor',
        nativeInput.binaryPath,
        electronPid,
        key,
        modifiers,
      )

      writeClipboard('popup secret')
      await sendPopupShortcut('v')
      assert.equal(
        (await readFixtureState(popupHostClient, popupTabId)).value,
        'popup secret',
        'Cmd+V should paste into a password field inside a Radius page-popup ContentView',
      )

      await sendPopupShortcut('a')
      await sendPopupShortcut('c')
      assert.equal(readClipboard(), 'popup secret', 'Cmd+A/C should work in the popup password field')

      await sendPopupShortcut('a')
      writeClipboard('plain secret')
      await sendPopupShortcut('v', 'cmd-shift')

      const popupState = await readFixtureState(popupHostClient, popupTabId)
      debugContext.popupState = popupState
      assert.equal(popupState.value, 'plain secret', 'Cmd+Shift+V should work in the popup password field')
      assert.match(popupState.events.join('\n'), /paste:/, 'popup should observe a real paste event')
      assert.equal(app.child.exitCode, null, 'Radius should remain running after shortcut coverage')

      await popupHostClient.evaluate(
        `void window.__browserShellBenchmark.closeTabs([${JSON.stringify(popupTabId)}]); true`,
      )
      await sleep(500)
      popupHostClient.close()
      popupHostClient = null
      hostClient.close()
      hostClient = null
      await stopRadius(app)

      activeCdpPort = restoredCdpPort
      app = launchRadius({
        electronPath,
        userDataDir,
        cdpPort: restoredCdpPort,
        vitePort: restoredVitePort,
      })
      const restoredHostTarget = await waitForTarget(
        restoredCdpPort,
        (target) => isRadiusHostTarget(target, restoredVitePort)
          && !String(target.title).includes('Popup'),
        APP_READY_TIMEOUT_MS,
        'restored Radius host target',
      )
      hostClient = new CdpClient(restoredHostTarget.webSocketDebuggerUrl)
      await waitForBridge(hostClient)
      electronPid = await waitForValue(
        () => findDescendantElectronPid(app.child.pid, electronPath),
        (pid) => Number.isInteger(pid) && pid > 0,
        'restored Radius Electron process',
      )
      debugContext.restoredElectronPid = electronPid

      const restoredSnapshot = await waitForValue(
        () => hostClient.evaluate('window.__browserShellBenchmark.snapshot()'),
        (snapshot) => Array.isArray(snapshot)
          && snapshot.some((entry) => String(entry.url).startsWith('radius://chat/'))
          && snapshot.some((entry) => String(entry.url).startsWith(fixtureUrl)),
        'restored Radius chat and web tabs',
      )
      debugContext.restoredSnapshot = restoredSnapshot
      const restoredChatTab = restoredSnapshot.find((entry) => (
        String(entry.url).startsWith('radius://chat/')
      ))
      const restoredFixtureTab = restoredSnapshot.find((entry) => (
        String(entry.url).startsWith(fixtureUrl)
      ))
      assert.equal(typeof restoredChatTab?.tabId, 'number', 'Radius should restore the chat tab')
      assert.equal(typeof restoredFixtureTab?.tabId, 'number', 'Radius should restore the web tab')

      await hostClient.evaluate(
        `window.__browserShellBenchmark.focusTab(${JSON.stringify(restoredFixtureTab.tabId)})`,
        { awaitPromise: true },
      )
      await waitForValue(
        () => readFixtureState(hostClient, restoredFixtureTab.tabId),
        (state) => state?.value === 'seed',
        'restored shortcut fixture',
      )
      await collectGuestDiagnostics(hostClient, restoredFixtureTab.tabId, `(() => {
        window.shortcutFixture.consumeFind = false;
        return true;
      })()`)
      await trustedGuestClick(
        hostClient,
        restoredFixtureTab.tabId,
        '#document-surface',
        nativeInput.binaryPath,
        electronPid,
      )
      await sendShortcut(
        hostClient,
        restoredFixtureTab.tabId,
        'document-surface',
        nativeInput.binaryPath,
        electronPid,
        'f',
      )
      const restoredWebFindProbe = await waitForValue(
        () => probeNativeFindSession(hostClient),
        (probe) => probe?.updateAccepted === true,
        'native Find in Page fallback for restored web-tab Cmd+F',
      )
      assert.equal(
        restoredWebFindProbe?.targetWebContentsId,
        restoredFixtureTab.tabId,
        'an unhandled Cmd+F on a restored web tab should open Radius Find in Page exactly once',
      )

      await hostClient.evaluate(`(() => {
        void window.browserShell.hideFindInPage({ sessionId: 'browser-shell-find' });
      })()`)
      await hostClient.evaluate(
        `window.__browserShellBenchmark.focusTab(${JSON.stringify(restoredChatTab.tabId)})`,
        { awaitPromise: true },
      )
      await waitForValue(
        () => collectGuestDiagnostics(hostClient, restoredChatTab.tabId, `(() => ({
          readyState: document.readyState,
          hasApp: Boolean(document.getElementById('app')),
        }))()`),
        (state) => state?.readyState === 'complete' && state?.hasApp === true,
        'restored Radius chat page',
      )
      await trustedGuestClick(
        hostClient,
        restoredChatTab.tabId,
        '#app',
        nativeInput.binaryPath,
        electronPid,
      )
      await waitForValue(
        () => collectGuestDiagnostics(
          hostClient,
          restoredChatTab.tabId,
          '({ documentHasFocus: document.hasFocus() })',
        ),
        (state) => state?.documentHasFocus === true,
        'focused restored Radius chat page',
      )
      await activateRadius(nativeInput.binaryPath, electronPid)
      runNativeInput(nativeInput.binaryPath, ['shortcut', 'f', 'cmd'])
      const restoredChatFindProbe = await waitForValue(
        () => probeNativeFindSession(hostClient),
        (probe) => probe?.updateAccepted === true,
        'native Find in Page presentation for restored chat Cmd+F',
      )
      assert.equal(
        restoredChatFindProbe?.targetWebContentsId,
        restoredChatTab.tabId,
        'Cmd+F on a restored Radius chat page should open Radius Find in Page exactly once',
      )
      assert.equal(app.child.exitCode, null, 'restored Radius should remain running after shortcut coverage')
    } catch (error) {
      try {
        debugContext.cdpTargets = await fetchJson(`http://127.0.0.1:${activeCdpPort}/json/list`)
      } catch (targetsError) {
        debugContext.cdpTargetsError = targetsError instanceof Error
          ? targetsError.message
          : String(targetsError)
      }
      const output = app.output()
      throw new Error(
        `${error instanceof Error ? error.stack || error.message : String(error)}\n\n`
        + `Debug context:\n${JSON.stringify(debugContext, null, 2)}\n\n`
        + `Radius stdout:\n${output.stdout.slice(-20_000)}\n\n`
        + `Radius stderr:\n${output.stderr.slice(-30_000)}`,
      )
    } finally {
      popupHostClient?.close()
      hostClient?.close()
      await stopRadius(app)
      await fixture.close()
      await rm(nativeInput.dir, { recursive: true, force: true })
      await rm(userDataDir, { recursive: true, force: true })
    }
  })
}
