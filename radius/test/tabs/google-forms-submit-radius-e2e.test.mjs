/* global process */

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import WebSocket from 'ws'
import { macosEventPostingAccess } from '../helpers/macos-event-posting.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '../../..')
const radiusRoot = join(repoRoot, 'radius')
const debugLogPath = join(repoRoot, '.cursor/debug.log')
const APP_READY_TIMEOUT_MS = 120_000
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
let nativeMouseHelperPromise = null

function sleep(ms) {
  return new Promise((resolveSleep) => globalThis.setTimeout(resolveSleep, ms))
}

async function nativeMouseHelperPath() {
  if (process.platform !== 'darwin') {
    throw new Error('Native Google Forms e2e requires macOS')
  }
  if (!nativeMouseHelperPromise) {
    nativeMouseHelperPromise = (async () => {
      const dir = await mkdtemp(join(tmpdir(), 'radius-google-forms-native-click-'))
      const sourcePath = join(dir, 'native-click.m')
      const binaryPath = join(dir, 'native-click')
      await writeFile(sourcePath, `
#import <ApplicationServices/ApplicationServices.h>
#import <stdlib.h>
#import <unistd.h>

static void PostMouse(CGEventSourceRef source, CGEventType type, CGPoint point, int clickState) {
  CGEventRef event = CGEventCreateMouseEvent(source, type, point, kCGMouseButtonLeft);
  if (!event) exit(3);
  CGEventSetIntegerValueField(event, kCGMouseEventClickState, clickState);
  CGEventPost(kCGHIDEventTap, event);
  CFRelease(event);
}

int main(int argc, char** argv) {
  if (argc < 3) return 2;
  CGPoint point = CGPointMake(strtod(argv[1], NULL), strtod(argv[2], NULL));
  CGEventSourceRef source = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
  if (!source) return 4;
  PostMouse(source, kCGEventMouseMoved, point, 0);
  usleep(80000);
  PostMouse(source, kCGEventLeftMouseDown, point, 1);
  usleep(50000);
  PostMouse(source, kCGEventLeftMouseUp, point, 1);
  CFRelease(source);
  return 0;
}
`, 'utf8')
      const compile = spawnSync('/usr/bin/clang', [
        '-framework',
        'ApplicationServices',
        sourcePath,
        '-o',
        binaryPath,
      ], {
        encoding: 'utf8',
      })
      if (compile.status !== 0) {
        throw new Error(`Failed to compile native Google Forms click helper:\n${compile.stdout}\n${compile.stderr}`)
      }
      return binaryPath
    })()
  }
  return await nativeMouseHelperPromise
}

function activateElectronForNativeClicks() {
  if (process.platform !== 'darwin') return
  spawnSync('/usr/bin/osascript', [
    '-e',
    'tell application id "com.github.Electron" to activate',
  ], {
    encoding: 'utf8',
    timeout: 2_000,
  })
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

function launchRadius({ electronPath, userDataDir, cdpPort, vitePort }) {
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
      ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
    ]),
    ELECTRON_EARLY_REGISTER_SCHEMES: '[{"scheme":"radius","privileges":{"standard":true,"secure":true,"supportFetchAPI":true,"corsEnabled":true}}]',
    ELECTRON_OS_CRYPT_APP_NAME: 'Radius Test',
    VITE_DEV_PORT: String(vitePort),
    // These checks read the React shell's <contentview> elements and sidebar
    // rows, which the default AppKit shell does not render; the test bridge
    // lets a launch pick the React shell instead.
    VITE_RADIUS_NATIVE_SHELL: '0',
    VITE_DISABLE_RENDERER_INSTANT_TAB_PREVIEW: '1',
    VITE_INSPECTOR_CHAT_BASE_URL: 'http://localhost:3090',
    MAIN_VITE_WORKOS_CLIENT_ID: process.env.MAIN_VITE_WORKOS_CLIENT_ID || 'client_test_radius_google_forms',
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
  await sleep(2000)
  if (app.child.killed) return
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
  const startedAt = Date.now()
  while (Date.now() - startedAt < APP_READY_TIMEOUT_MS) {
    const ready = await hostClient.evaluate('Boolean(window.__browserShellBenchmark && window.browserShell)')
    if (ready) return
    await sleep(250)
  }
  throw new Error('Radius test bridge did not become ready')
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

async function waitForGuestDiagnostics(hostClient, tabId, script, predicate, label) {
  const startedAt = Date.now()
  let lastValue = null
  while (Date.now() - startedAt < 15_000) {
    lastValue = await collectGuestDiagnostics(hostClient, tabId, script, 5_000)
    if (predicate(lastValue)) return lastValue
    await sleep(250)
  }
  throw new Error(`Timed out waiting for ${label}; last=${JSON.stringify(lastValue)}`)
}

function hostContentViewRectScript(tabId) {
  return `(() => {
    const tabId = ${JSON.stringify(tabId)};
    const cv = Array.from(document.querySelectorAll('contentview')).find((candidate) => {
      try {
        return Number(candidate.getWebContentsId?.()) === tabId
          || Number(candidate.getBoundWebContentsId?.()) === tabId;
      } catch {
        return false;
      }
    });
    if (!cv) throw new Error('missing contentview for tab ' + tabId);
    const hostRect = cv.getBoundingClientRect();
    return {
      left: Math.round(hostRect.left),
      top: Math.round(hostRect.top),
      width: Math.round(hostRect.width),
      height: Math.round(hostRect.height),
    };
  })()`
}

async function guestPoint(hostClient, tabId, selector) {
  const [hostRect, guestRect] = await Promise.all([
    hostClient.evaluate(hostContentViewRectScript(tabId)),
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
  if (!guestRect) throw new Error(`missing guest selector ${selector} in tab ${tabId}`)
  return {
    x: Math.round(hostRect.left + guestRect.left + guestRect.width / 2),
    y: Math.round(hostRect.top + guestRect.top + guestRect.height / 2),
    guestX: Math.round(guestRect.left + guestRect.width / 2),
    guestY: Math.round(guestRect.top + guestRect.height / 2),
    hostRect,
    guestRect,
  }
}

async function hostPointToScreenPoint(hostClient, point) {
  const metrics = await hostClient.evaluate(`(() => ({
    screenX: window.screenX,
    screenY: window.screenY,
    outerHeight: window.outerHeight,
    innerHeight: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
  }))()`)
  return {
    x: Math.round(metrics.screenX + point.x),
    y: Math.round(metrics.screenY + (metrics.outerHeight - metrics.innerHeight) + point.y),
    metrics,
  }
}

async function clickNativeHostPoint(hostClient, point) {
  activateElectronForNativeClicks()
  const helperPath = await nativeMouseHelperPath()
  const screenPoint = await hostPointToScreenPoint(hostClient, point)
  const click = spawnSync(helperPath, [
    String(screenPoint.x),
    String(screenPoint.y),
  ], {
    encoding: 'utf8',
  })
  if (click.status !== 0) {
    throw new Error(`Native Google Forms click failed at ${JSON.stringify(screenPoint)}:\n${click.stdout}\n${click.stderr}`)
  }
  await sleep(120)
  return screenPoint
}

async function clickHostPoint(hostClient, _tabId, point) {
  if (process.platform === 'darwin') {
    await clickNativeHostPoint(hostClient, point)
    return
  }
  await hostClient.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: point.x,
    y: point.y,
    button: 'none',
  })
  await hostClient.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: point.x,
    y: point.y,
    button: 'left',
    clickCount: 1,
  })
  await hostClient.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: point.x,
    y: point.y,
    button: 'left',
    clickCount: 1,
  })
}

async function trustedGuestClick(hostClient, tabId, selector) {
  const point = await guestPoint(hostClient, tabId, selector)
  await clickHostPoint(hostClient, tabId, point)
  await sleep(120)
  return point
}

async function setGuestFieldValue(hostClient, tabId, selector, value) {
  await collectGuestDiagnostics(
    hostClient,
    tabId,
    `(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node) throw new Error('missing field ' + ${JSON.stringify(selector)});
      const descriptor = Object.getOwnPropertyDescriptor(
        node instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype,
        'value',
      );
      if (descriptor?.set) {
        descriptor.set.call(node, ${JSON.stringify(value)});
      } else {
        node.value = ${JSON.stringify(value)};
      }
      node.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        data: ${JSON.stringify(value)},
        inputType: 'insertText',
      }));
      return node.value;
    })()`,
  )
}

function createGoogleFormLikeServer() {
  return createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1')
    if (request.method === 'GET' && url.pathname === '/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <title>Google Form Like</title>
    <style>
      body { font: 14px Arial, sans-serif; margin: 0; background: #f8fafd; }
      main { max-width: 720px; margin: 32px auto; padding: 24px; background: white; }
      label { display: block; margin: 18px 0; }
      input, textarea { display: block; box-sizing: border-box; width: 100%; margin-top: 8px; padding: 10px; font: inherit; }
      button { margin-top: 16px; padding: 10px 18px; font: inherit; }
    </style>
  </head>
  <body>
    <main>
      <h1 id="probe">google-form-like</h1>
      <form id="google-form-like" method="POST" action="/formResponse" autocomplete="on">
        <label>Display name
          <input id="name" name="entry.1000001" autocomplete="name" required>
        </label>
        <label>Email
          <input id="email" name="entry.1000002" type="email" autocomplete="email" required>
        </label>
        <label>Short answer
          <input id="short-answer" name="entry.1000003" autocomplete="organization">
        </label>
        <label>Long answer
          <textarea id="long-answer" name="entry.1000004" rows="4"></textarea>
        </label>
        <button id="submit" type="submit">Submit</button>
      </form>
    </main>
    <script>
      window.ev = [];
      for (const type of ['input', 'change', 'submit']) {
        document.addEventListener(type, (event) => {
          window.ev.push(type + ':' + (event.target && event.target.id || ''));
        });
      }
    </script>
  </body>
</html>`)
      return
    }

    if (request.method === 'POST' && url.pathname === '/formResponse') {
      let body = ''
      request.setEncoding('utf8')
      request.on('data', (chunk) => { body += chunk })
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        response.end(`<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Submitted</title></head>
  <body>
    <h1 id="probe">formResponse</h1>
    <pre id="posted-body">${body.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</pre>
  </body>
</html>`)
      })
      return
    }

    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    response.end('not found')
  })
}

if (process.platform !== 'darwin') {
  test('Radius submits a Google Forms-shaped page without crashing', { skip: 'macOS local Electron smoke only' }, () => {})
} else {
  // The form is filled and submitted with posted CGEvent clicks on macOS.
  const nativeInput = macosEventPostingAccess()
  test('Radius submits a Google Forms-shaped page without crashing', {
    skip: nativeInput.allowed ? false : nativeInput.reason, timeout: 180_000,
  }, async () => {
    const electronPath = discoverElectronPath()
    const userDataDir = await mkdtemp(join(tmpdir(), 'radius-google-forms-e2e-'))
    await mkdir(dirname(debugLogPath), { recursive: true })
    await writeFile(debugLogPath, '', 'utf8')
    await seedAuthenticatedRadiusProfile(userDataDir, 'google_forms')

    const formServer = createGoogleFormLikeServer()
    await new Promise((resolveListen) => formServer.listen(0, '127.0.0.1', resolveListen))
    const formPort = formServer.address().port

    const cdpPort = uniquePort(24600)
    const vitePort = uniquePort(52600)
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
      await waitForBridge(hostClient)

      const opened = await hostClient.evaluate(
        `window.__browserShellBenchmark.openTabSet(${JSON.stringify({
          activeUrl: `http://127.0.0.1:${formPort}/`,
          backgroundUrls: [],
          timeoutMs: 30_000,
        })})`,
        { awaitPromise: true },
      )
      const tabId = opened.activeTabId
      assert.equal(typeof tabId, 'number', 'test page should open in an active tab')

      const beforeSubmit = await collectGuestDiagnostics(
        hostClient,
        tabId,
        `(() => ({
          href: location.href,
          readyState: document.readyState,
          probe: document.getElementById('probe')?.textContent || '',
          hasForm: Boolean(document.getElementById('google-form-like')),
        }))()`,
      )
      assert.equal(beforeSubmit.probe, 'google-form-like')
      assert.equal(beforeSubmit.hasForm, true)

      await collectGuestDiagnostics(
        hostClient,
        tabId,
        `(() => {
          window.ev = [];
          return true;
        })()`,
      )
      await trustedGuestClick(hostClient, tabId, '#name')
      await setGuestFieldValue(hostClient, tabId, '#name', 'radius metrics user')
      await trustedGuestClick(hostClient, tabId, '#email')
      await setGuestFieldValue(hostClient, tabId, '#email', 'radius-metrics@example.test')
      await trustedGuestClick(hostClient, tabId, '#short-answer')
      await setGuestFieldValue(hostClient, tabId, '#short-answer', 'readiness')

      const filledBeforeSubmit = await collectGuestDiagnostics(
        hostClient,
        tabId,
        `(() => ({
          activeElement: document.activeElement && document.activeElement.id,
          events: window.ev || [],
          values: {
            name: document.getElementById('name').value,
            email: document.getElementById('email').value,
            shortAnswer: document.getElementById('short-answer').value,
          },
        }))()`,
      )
      assert.equal(filledBeforeSubmit.values.name, 'radius metrics user')
      assert.equal(filledBeforeSubmit.values.email, 'radius-metrics@example.test')
      assert.match(filledBeforeSubmit.events.join('\n'), /input:name/)
      assert.match(filledBeforeSubmit.events.join('\n'), /input:email/)

      await trustedGuestClick(hostClient, tabId, '#submit')

      const afterSubmit = await waitForGuestDiagnostics(
        hostClient,
        tabId,
        `(() => ({
          href: location.href,
          probe: document.getElementById('probe')?.textContent || '',
          body: document.body ? document.body.innerText : '',
        }))()`,
        (value) => value.probe === 'formResponse',
        'formResponse page',
      )

      await sleep(2_000)
      assert.equal(app.child.exitCode, null, 'Radius/Electron process should still be running after form submission')
      assert.match(afterSubmit.href, /\/formResponse$/)
      assert.match(afterSubmit.body, /entry\.1000001=radius\+metrics\+user/)
      assert.match(afterSubmit.body, /entry\.1000002=radius-metrics%40example\.test/)

      await hostClient.evaluate(
        `window.__browserShellBenchmark.closeTabs([${JSON.stringify(tabId)}])`,
        { awaitPromise: true },
      )
      await sleep(2_000)
      assert.equal(app.child.exitCode, null, 'Radius/Electron process should still be running after closing the submitted form tab')
    } catch (error) {
      const output = app.output()
      error.message += `\n\n--- Radius stdout tail ---\n${output.stdout.slice(-12_000)}\n--- Radius stderr tail ---\n${output.stderr.slice(-12_000)}`
      throw error
    } finally {
      hostClient?.close()
      await stopRadius(app)
      await new Promise((resolveClose) => formServer.close(resolveClose))
      await rm(userDataDir, { recursive: true, force: true })
    }
  })
}
