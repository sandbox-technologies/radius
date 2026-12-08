import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')
const root = resolve(import.meta.dirname, '../..')
const built = await build({ absWorkingDir: root, bundle: true, write: false, metafile: true,
  platform: 'node', format: 'esm', tsconfig: 'tsconfig.test.json',
  stdin: { resolveDir: root, contents: "export {createLazyAddProjectIpc} from './src/main/features/workspaces/lazy-add-project-ipc.ts';" },
  plugins: [{ name: 'unloaded-project-runtime', setup(build) {
    build.onResolve({ filter: /.*/ }, args => {
      if (args.kind === 'dynamic-import') return { path: args.path, external: true }
      if (args.path === 'electron') return { path: args.path, namespace: 'electron-stub' }
    })
    build.onLoad({ filter: /.*/, namespace: 'electron-stub' }, () => ({ contents: 'export const ipcMain={};', loader: 'js' }))
  } }],
})
const { createLazyAddProjectIpc } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`)
const sender = () => Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false })
const defer = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function fixture(load) {
  let handler, loads = 0, registrations = 0
  const calls = [], runtime = {
    chooseProject: source => { calls.push(['choose', source]); return { success: true, path: '/project', label: 'Project' } },
    pickProjectDirectory: source => { calls.push(['pick', source]); return { success: false, path: null } },
  }
  const lazy = createLazyAddProjectIpc({ handle(channel, callback) {
    assert.equal(channel, 'browser-shell:workspaces:choose-project'); handler = callback; registrations++
  } }, async () => { loads++; return load ? load(runtime, loads) : runtime })
  return { lazy, calls, loads: () => loads, registrations: () => registrations,
    choose: (source, frame = source.mainFrame) => Promise.resolve().then(() => handler({ sender: source, senderFrame: frame })) }
}
function released(source) {
  for (const name of ['did-navigate', 'render-process-gone', 'destroyed']) assert.equal(source.listenerCount(name), 0)
}
test('project registration and unused shutdown do not import implementations', () => {
  assert.doesNotMatch(Object.keys(built.metafile.inputs).join('\n'), /\/add-project-ipc\.ts$|\/add-project-dialog\.ts$|folder-browser|cloud-vm-controller/m)
  const f = fixture(); f.lazy.register(); f.lazy.register(); f.lazy.stop()
  assert.equal(f.registrations(), 1); assert.equal(f.loads(), 0)
})
test('chooser and folder picker share first-use loading and preserve responses', async () => {
  const gate = defer(), f = fixture(async runtime => { await gate.promise; return runtime }), source = sender()
  f.lazy.register()
  const choose = f.choose(source), pick = f.lazy.pickProjectDirectory(source)
  await Promise.resolve(); await Promise.resolve()
  assert.equal(f.loads(), 1); assert.equal(f.calls.length, 0)
  gate.resolve()
  assert.deepEqual(await choose, { success: true, path: '/project', label: 'Project' })
  assert.deepEqual(await pick, { success: false, path: null })
  assert.equal(f.calls.length, 2); released(source)
})
for (const event of ['did-navigate', 'render-process-gone', 'destroyed']) {
  test(`retirement during project loading prevents stale sheets: ${event}`, async () => {
    const gate = defer(), f = fixture(async runtime => { await gate.promise; return runtime }), source = sender()
    f.lazy.register()
    const request = f.choose(source)
    await Promise.resolve(); await Promise.resolve()
    source.emit(event); gate.resolve()
    await assert.rejects(request, /no longer available/); assert.equal(f.calls.length, 0); released(source)
    await f.choose(sender()); assert.equal(f.loads(), 1)
  })
}
test('failed loading is retryable but shutdown never starts pending operations', async () => {
  const f = fixture((runtime, attempt) => { if (attempt === 1) throw Error('load failed'); return runtime }), source = sender()
  f.lazy.register(); await assert.rejects(f.choose(source), /load failed/); released(source)
  await f.choose(source); assert.equal(f.loads(), 2); released(source)
  const gate = defer(), g = fixture(async runtime => { await gate.promise; return runtime })
  g.lazy.register(); const request = g.choose(source)
  await Promise.resolve(); await Promise.resolve(); g.lazy.stop(); gate.resolve()
  await assert.rejects(request, /no longer available/); assert.equal(g.calls.length, 0); released(source)
})
test('invalid documents and cold shutdown cannot trigger first load', async () => {
  const f = fixture(), source = sender(); f.lazy.register()
  await assert.rejects(f.choose(source, {}), /owning document/)
  source.isDestroyed = () => true
  await assert.rejects(f.choose(source), /no longer available/)
  source.isDestroyed = () => false
  const pending = f.lazy.pickProjectDirectory(source); f.lazy.stop()
  await assert.rejects(pending, /no longer available/)
  assert.equal(f.loads(), 0); released(source)
})
