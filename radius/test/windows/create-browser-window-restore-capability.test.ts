import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import {
  assertBrowserTabSessionRestoreSupport,
  buildBrowserWindowOptions,
} from '../../src/main/windows/browser-window-options'

// Execute the actual creation function with a constructor boundary double.
// This fails if the capability check is removed or moved after construction,
// which a direct test of the guard helper cannot establish.
const source = ts.createSourceFile('create-browser-window.ts', readFileSync(
  new URL('../../src/main/windows/create-browser-window.ts', import.meta.url), 'utf8',
), ts.ScriptTarget.Latest, true)
const declaration = source.statements.find(node => ts.isFunctionDeclaration(node)
  && node.name?.text === 'createBrowserWindow')
assert(declaration)
const executable = ts.transpileModule(declaration.getText(source), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

for (const capability of ['absent', 'non-callable', 'supported', 'foreground-legacy'] as const) {
  test(`real createBrowserWindow guards native construction: ${capability}`, () => {
    let constructed: ReturnType<typeof buildBrowserWindowOptions> | undefined
    const reachedConstructor = new Error('owned constructor boundary reached')
    class BrowserWindow {
      constructor(options: ReturnType<typeof buildBrowserWindowOptions>) {
        constructed = options
        throw reachedConstructor
      }
    }
    if (capability === 'supported') Object.assign(BrowserWindow.prototype, {
      activateBrowserTabSession() { throw new Error('capability check must not activate') },
    })
    if (capability === 'non-callable') Object.assign(BrowserWindow.prototype, { activateBrowserTabSession: true })
    const exports = {} as { createBrowserWindow: (options: Record<string, unknown>) => unknown }
    vm.runInNewContext(executable, {
      exports, BrowserWindow, assertBrowserTabSessionRestoreSupport,
      createStartupTraceId: () => 'owned-test', resolveHostPartition: () => 'owned-shell',
      startupDebug: () => {}, readTabSessionWindowState: () => null,
      initialWindowBoundsOverride: () => null,
      resolveInitialBrowserWindowState: () => ({ bounds: undefined }),
      initialTabSessionArguments: () => [], STARTUP_TRACE_ARGUMENT_PREFIX: '--owned-trace=',
      buildWindowOptions: (bounds: undefined, _show: boolean, args: string[], snapshot: never,
        partition: string, chromeStyle: 'browser', hostPartition: string,
        policy: 'foreground' | 'inactive-space') => buildBrowserWindowOptions(
        bounds, '/tmp/owned-host.js', '/tmp/owned-content.js', false, 'sidebar', args,
        snapshot, partition, chromeStyle, hostPartition, policy,
      ),
    })
    const options = {
      restoreContentPolicy: capability === 'foreground-legacy' ? 'foreground' : 'inactive-space',
      browserTabSessionWindow: { version: 3, tabs: [], groups: [], activeTabId: null },
      partition: 'owned-pages', show: false,
    }
    if (capability === 'absent' || capability === 'non-callable') {
      assert.throws(() => exports.createBrowserWindow(options), /requires native deferUntilWindowActivation/)
      assert.equal(constructed, undefined, 'unsupported runtime cannot construct or restore any native window')
    } else {
      assert.throws(() => exports.createBrowserWindow(options), error => error === reachedConstructor)
      assert(constructed)
      // The fork now requires explicit ContentView startup opt-in, including
      // for deferred hosts that do not mount a renderer until activation.
      assert.equal(constructed.webPreferences?.contentviewTag, true)
      assert.equal(constructed.webPreferences?.webviewTag, false)
      assert.equal(constructed.webPreferences?.preload, '/tmp/owned-host.js')
      assert.equal(constructed.browserTabSessionOptions?.preloadPath, '/tmp/owned-content.js')
      assert.equal(constructed.browserTabSessionOptions?.deferUntilWindowActivation,
        capability === 'supported' ? true : undefined)
    }
  })
}
