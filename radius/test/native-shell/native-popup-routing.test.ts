import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { onWindowClosed } from '../../src/main/browser-runtime/window-lifetime'

function fixture() {
  const app = new EventEmitter()
  const source = Object.assign(new EventEmitter(), { id: 7 })
  const errors: unknown[] = []
  const sourceCode = readFileSync(new URL('../../src/main/browser-runtime/native-popup-routing.ts', import.meta.url), 'utf8')
  const exports: Record<string, (window: unknown, open: unknown) => () => void> = {}
  vm.runInNewContext(ts.transpileModule(sourceCode, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText, { exports, console: { error: (...args: unknown[]) => errors.push(args) },
    require: (name: string) => name === './window-lifetime' ? { onWindowClosed }
      : ({ app, webContents: { getAllWebContents: () => [source] } }) })
  const makeWindow = (ids: number[]) => Object.assign(new EventEmitter(), {
    ids, isDestroyed: () => false, getBrowserTab(id: number) { return this.ids.includes(id) ? { id } : null },
  })
  return { app, source, errors, makeWindow, register: exports.registerNativePopupWindowRouting }
}

test('new-window routes synchronously with the exact target id and native features', () => {
  const f = fixture(), owner = f.makeWindow([7]), requests: unknown[] = []
  f.register(owner, (request: unknown) => { requests.push(request); return { opened: true } })
  f.source.emit('new-window', {}, 'https://native.test/popup', 'user-gesture', 9,
    { disposition: 'new-window', windowFeatures: { width: 320 } })
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [{ webContentsId: 9, sourceTabId: 7,
    url: 'https://native.test/popup', presentation: 'browser-window', windowFeatures: { width: 320 } }])
  assert.deepEqual(f.errors, [])
})

test('native source transfers and disposal determine routing, not stale UI handles', () => {
  const f = fixture(), first = f.makeWindow([7]), second = f.makeWindow([]), routed: string[] = []
  f.register(first, () => { routed.push('first'); return { opened: true } })
  const dispose = f.register(second, () => { routed.push('second'); return { opened: true } })
  first.ids = []; second.ids = [7]
  const emit = () => f.source.emit('new-window', {}, 'https://native.test/', 'user-gesture', 10, { disposition: 'new-window' })
  emit()
  assert.deepEqual(routed, ['second'])
  dispose(); emit()
  assert.deepEqual(routed, ['second'])
})

test('feature popups retain compact presentation and native window features', () => {
  const f = fixture(), requests: unknown[] = []
  f.register(f.makeWindow([7]), (request: unknown) => { requests.push(request); return { opened: true } })
  f.source.emit('new-window', {}, 'https://native.test/auth', 'user-gesture', 12,
    { disposition: 'popup', windowFeatures: { width: 420, height: 600 } })
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [{ webContentsId: 12, sourceTabId: 7,
    url: 'https://native.test/auth', presentation: 'page-popup', windowFeatures: { width: 420, height: 600 } }])
})

test('tabs and unsupported legacy details are not silently rerouted', () => {
  const f = fixture()
  f.register(f.makeWindow([7]), () => assert.fail('Unexpected browser window'))
  for (const disposition of ['foreground-tab', 'background-tab', 'other', undefined]) {
    f.source.emit('new-window', {}, 'https://native.test/', 'user-gesture', 10, disposition ? { disposition } : undefined)
  }
  f.source.emit('new-window', {}, '', '', -1, { disposition: 'new-window' })
  assert.deepEqual(f.errors, [])
})

test('late-created guests are observed and adoption failure never creates a URL replacement', () => {
  const f = fixture(), late = Object.assign(new EventEmitter(), { id: 15 })
  let attempts = 0
  f.register(f.makeWindow([15]), () => { attempts++; return { opened: false, error: 'profile-mismatch' } })
  f.app.emit('web-contents-created', {}, late)
  late.emit('new-window', {}, 'https://native.test/', '', 18, { disposition: 'new-window' })
  assert.equal(attempts, 1)
  assert.equal(f.errors.length, 1)
})
