import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

// run the real listeners from createBrowserWindow, then fire them after the window is gone
const source = ts.createSourceFile('create-browser-window.ts', readFileSync(
  new URL('../../src/main/windows/create-browser-window.ts', import.meta.url), 'utf8',
), ts.ScriptTarget.Latest, true)
const executable = ['createBrowserWindow', 'readWebContentsDiagnostic'].map((name) => {
  const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)
  assert(declaration, `${name} is a top-level function`)
  return ts.transpileModule(declaration.getText(source), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
}).join('\n')

// module helpers the function calls while it sets the window up
const SETUP_HELPERS = [
  'addHostWindowClosedBreadcrumb', 'assertBrowserTabSessionRestoreSupport', 'assignTabSessionWindowId',
  'captureHostWindowEvent', 'captureHostWindowLoadFailure', 'captureHostWindowRenderProcessGone',
  'configureInternalHostNotifications', 'describeStartupError', 'inspectNativeStartupRestore',
  'keepTrafficLightsVisibleInFullscreen', 'loadRenderer', 'planRenderProcessRecovery', 'pruneRecoveryAttempts',
  'readNativeBrowserTabRestoreDiagnostics', 'readNativeBrowserTabs', 'readTabSessionSnapshot',
  'readTabSessionWindowState', 'recordStartupReadiness', 'releaseTabSessionWindowId',
  'showWindowRespectingActivationMode', 'syncNativeBrowserTabRestore',
]

type Listener = (...args: unknown[]) => void

function destroyedError(): never {
  throw new TypeError('Object has been destroyed')
}

function createWindowDouble() {
  const listeners = new Map<string, Listener>()
  let destroyed = false
  const alive = <T>(value: T) => () => (destroyed ? destroyedError() : value)
  const webContents = {
    id: 7,
    session: {},
    on(event: string, listener: Listener) { listeners.set(`webContents:${event}`, listener) },
    isDestroyed: () => destroyed,
    getURL: alive('app://host'),
    getTitle: alive('Radius'),
    isLoading: alive(false),
  }
  class BrowserWindow {
    id = 1
    webContents = webContents
    on(event: string, listener: Listener) { listeners.set(`window:${event}`, listener) }
    isDestroyed = () => destroyed
    isVisible = alive(true)
    isFocused = alive(true)
    getBounds = alive({ x: 0, y: 0, width: 800, height: 600 })
  }
  return { BrowserWindow, listeners, destroy: () => { destroyed = true } }
}

test('startup diagnostics do not throw after the window is destroyed', () => {
  const { BrowserWindow, listeners, destroy } = createWindowDouble()
  const events: Array<{ event: string; detail: Record<string, unknown> }> = []
  const exports = {} as { createBrowserWindow: (options: Record<string, unknown>) => unknown }
  vm.runInNewContext(executable, {
    ...Object.fromEntries(SETUP_HELPERS.map(name => [name, () => {}])),
    exports, BrowserWindow, process, session: { fromPartition: () => ({}), defaultSession: {} },
    startupDebug: (event: string, detail: Record<string, unknown>) => events.push({ event, detail }),
    createStartupTraceId: () => 'trace', resolveHostPartition: () => 'host',
    initialWindowBoundsOverride: () => null, initialTabSessionArguments: () => [],
    resolveInitialBrowserWindowState: () => ({ bounds: undefined, maximize: false, fullscreen: false }),
    buildWindowOptions: () => ({ webPreferences: {} }),
    STARTUP_TRACE_ARGUMENT_PREFIX: '--trace=',
  })
  exports.createBrowserWindow({ show: false })
  destroy()

  const diagnostics = ['window:show', 'window:ready-to-show', 'window:focus', 'window:unresponsive',
    'window:responsive', 'webContents:did-start-loading', 'webContents:dom-ready',
    'webContents:did-frame-finish-load', 'webContents:did-finish-load', 'webContents:did-stop-loading']
  for (const name of diagnostics) {
    const listener = listeners.get(name)
    assert(listener, `${name} has a listener`)
    assert.doesNotThrow(() => listener(), `${name} survives a destroyed window`)
  }
  assert.doesNotThrow(() => listeners.get('webContents:console-message')?.(
    {}, 0, '[browser-shell:startup] {"event":"late"}', 1, 'host.js',
  ))

  const finishLoad = events.find(entry => entry.event === 'webcontents:did-finish-load')
  assert.deepEqual(
    [finishLoad?.detail.currentUrl, finishLoad?.detail.title, finishLoad?.detail.isVisible],
    [null, null, null],
  )
})
