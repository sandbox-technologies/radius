import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import type { OmnibarOverlayInputEvent, OmnibarOverlayShowResponse } from '../../src/shared/omnibar-overlay/contracts'

const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')
const compiled = build({
  entryPoints: [resolve(import.meta.dirname, '../../src/main/features/navigation/omnibar-overlay.ts')],
  bundle: true, write: false, platform: 'node', format: 'cjs',
  tsconfig: resolve(import.meta.dirname, '../../tsconfig.node.json'),
  plugins: [{ name: 'native-presenter-ports', setup(build: {
    onResolve(options: { filter: RegExp }, callback: (args: { path: string }) => unknown): void
    onLoad(options: { filter: RegExp; namespace: string }, callback: (args: { path: string }) => unknown): void
  }) {
    const stubs: Record<string, string> = {
      electron: 'export const {BrowserWindow,ipcMain} = globalThis.bindings',
      '@main/features/navigation/native-omnibar-overlay-bridge': 'export const getNativeOmnibarOverlayBridge=()=>globalThis.bindings.legacy',
      '@main/features/native-shell/native-browser-shell-bridge': 'export const getNativeBrowserShellBridge=()=>globalThis.bindings.native',
      '@main/features/native-shell/native-browser-shell': 'export const getNativeBrowserShellIdForWebContents=w=>w.shellId',
      '@main/features/browser-surfaces/native-surface-coordinator': 'export const enterNativeBrowserSurface=()=>{};export const leaveNativeBrowserSurface=()=>{}',
      '@main/lib/native-appearance': 'export const getNativeAppearance=()=>"light";export const getNativeAppearanceForWindow=()=>"light"',
    }
    build.onResolve({ filter: /.*/ }, (args: { path: string }) => args.path in stubs ? { path: args.path, namespace: 'ports' } : undefined)
    build.onLoad({ filter: /.*/, namespace: 'ports' }, (args: { path: string }) => ({ contents: stubs[args.path], loader: 'js' }))
  } }],
})

async function fixture() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>(), sent: unknown[] = [], updates: unknown[] = []
  const windows = [1, 2].map(id => ({ id, isDestroyed: () => false, getContentBounds: () => ({ width: 900 }),
    webContents: { shellId: 'shell-' + id, isDestroyed: () => false, send: (...args: unknown[]) => sent.push(args) } }))
  let input: (event: OmnibarOverlayInputEvent) => void = () => {}
  let respond: (value: OmnibarOverlayShowResponse) => void = () => {}
  const module = { exports: {} }
  runInNewContext((await compiled).outputFiles[0].text, { module, exports: module.exports, console, process, setTimeout, clearTimeout,
    bindings: { BrowserWindow: { fromWebContents: (sender: unknown) => windows.find(w => w.webContents === sender) },
      ipcMain: { handle: (id: string, fn: (...args: unknown[]) => unknown) => handlers.set(id, fn) }, legacy: { isAvailable: () => false },
      native: { isOmniboxAvailable: () => true,
        showOmnibox: (_shell: string, _request: unknown, onInput: typeof input) => {
          input = onInput; return new Promise<OmnibarOverlayShowResponse>(done => { respond = done })
        },
        updateOmnibox: (_shell: string, request: unknown) => { updates.push(request); return true },
        hideOmnibox: () => { respond({ action: 'dismiss', value: null }); return true },
      },
    } })
  const api = module.exports as typeof import('../../src/main/features/navigation/omnibar-overlay')
  api.registerOmnibarOverlayHandlers()
  return { api, windows, sent, updates, handlers, input: (event: OmnibarOverlayInputEvent) => input(event) }
}

test('main presenter sends AppKit input directly and shares ordered updates without renderer IPC', async () => {
  const f = await fixture(), input: unknown[] = []
  const presenter = f.api.mainOmnibarPresenter(f.windows[0] as never)
  const pending = presenter.show({ promptId: 'main-owned', initialValue: '' }, event => input.push(event))
  f.input({ promptId: 'main-owned', value: 'example.test' } as OmnibarOverlayInputEvent)
  assert.equal(input.length, 1)
  assert.equal(f.sent.length, 0)
  assert.equal(await presenter.update({ promptId: 'main-owned', suggestions: [], done: true, resultSeq: 1, sessionId: 'native-1' }), true)
  assert.equal(f.updates.length, 1)
  presenter.hide('main-owned')
  assert.equal((await pending).action, 'dismiss')
})

test('foreign windows cannot update, hide or replace a main-owned prompt', async () => {
  const f = await fixture(), owner = f.api.mainOmnibarPresenter(f.windows[0] as never)
  const foreign = f.api.mainOmnibarPresenter(f.windows[1] as never)
  const pending = owner.show({ promptId: 'owned', initialValue: '' }, () => {})
  assert.equal(await foreign.update({ promptId: 'owned', suggestions: [], done: true }), false)
  foreign.hide('owned')
  assert.equal((await foreign.show({ promptId: 'owned', initialValue: '' }, () => {})).action, 'fallback')
  assert.equal(await owner.update({ promptId: 'owned', suggestions: [], done: true }), true)
  owner.hide('owned'); await pending
})
