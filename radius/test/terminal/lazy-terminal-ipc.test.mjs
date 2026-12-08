import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')
const root = resolve(import.meta.dirname, '../..')
const built = await build({ absWorkingDir: root, bundle: true, write: false, metafile: true,
  platform: 'node', format: 'esm', tsconfig: 'tsconfig.test.json',
  stdin: { resolveDir: root, contents: `
    export {createLazyTerminalIpc} from './src/main/lib/terminal/lazy-terminal-ipc.ts';
    export * from './src/shared/terminal/contracts.ts';` },
  plugins: [{ name: 'unloaded-terminal-runtime', setup(build) {
    build.onResolve({ filter: /.*/ }, args => {
      if (args.kind === 'dynamic-import') return { path: args.path, external: true }
      if (args.path === 'electron') return { path: args.path, namespace: 'electron-stub' }
    })
    build.onLoad({ filter: /.*/, namespace: 'electron-stub' }, () => ({ contents: 'export const ipcMain={};', loader: 'js' }))
  } }],
})
const api = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`)
const commands = Object.entries(api).filter(([key]) => key.startsWith('TERMINAL_') && key.endsWith('_CHANNEL') && !key.startsWith('TERMINAL_EVENT_')).map(([, value]) => value)
const events = [api.TERMINAL_EVENT_SUBSCRIBE_CHANNEL, api.TERMINAL_EVENT_UNSUBSCRIBE_CHANNEL]
const defer = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const sender = () => Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false })
const assertReleased = source => {
  for (const event of ['did-navigate', 'render-process-gone', 'destroyed']) assert.equal(source.listenerCount(event), 0)
}
function fixture(load, onStop = () => {}) {
  const invokes = new Map(), emitted = new Map(), calls = [], errors = []
  let loads = 0, stops = 0
  const runtime = {
    register(port) {
      for (const channel of commands) port.handle(channel, (_event, value) => { calls.push([channel, value]); return value })
      for (const channel of events) port.on(channel, (_event, value) => { calls.push([channel, value]) })
    },
    stopAll() { stops++; onStop() },
    hasActiveProject: path => path === 'active',
    stopProject: async path => { calls.push(['stop-project', path]); return { stoppedCount: 1, remainingCount: 0 } },
  }
  const lazy = api.createLazyTerminalIpc({
    handle: (channel, handler) => invokes.set(channel, handler),
    on: (channel, listener) => emitted.set(channel, listener),
  }, async () => { loads++; return load ? load(runtime, loads) : runtime }, error => errors.push(error))
  return { lazy, runtime, calls, errors, invokes, emitted, loads: () => loads, stops: () => stops,
    invoke: (source, value) => invokes.get(api.TERMINAL_START_CHANNEL)({ sender: source }, value),
    emit: (source, channel, value) => emitted.get(channel)({ sender: source }, value) }
}

test('terminal boot graph contains routes, not the PTY or optional application implementations', async () => {
  assert.doesNotMatch(Object.keys(built.metafile.inputs).join('\n'), /node-pty|terminal-session|terminal-service|automation-server|project-settings-service|worktree-service/)
  const main = await readFile(resolve(root, 'src/main/index.ts'), 'utf8')
  assert.match(main, /from '@main\/lib\/terminal\/lazy-terminal-ipc'/)
  assert.doesNotMatch(main, /from '@main\/lib\/terminal\/(terminal-service|terminal-ipc)'/)
  const f = fixture()
  f.lazy.register(); f.lazy.register()
  assert.equal(f.invokes.size, commands.length)
  assert.equal(f.emitted.size, events.length)
  assert.equal(f.loads(), 0)
  assert.equal(f.lazy.workspace.hasActiveProject('active'), false)
  assert.deepEqual(await f.lazy.workspace.stopProject('active'), { stoppedCount: 0, remainingCount: 0 })
  await f.lazy.stop()
  assert.equal(f.loads(), 0, 'quit must not initialize a never-used runtime')
})

test('main-owned commands revalidate authorization after demand loading', async () => {
  const gate = defer(), f = fixture(async runtime => { await gate.promise; return runtime })
  const source = sender()
  let current = true
  const pending = f.lazy.invoke(source, api.TERMINAL_START_CHANNEL, 'native', () => current)
  current = false
  gate.resolve()
  await assert.rejects(pending, /no longer authorized/)
  assert.deepEqual(f.calls, [])
  assertReleased(source)
  await f.lazy.stop()
})

test('denied main capabilities cannot load the terminal implementation', async () => {
  const f = fixture(), source = sender()
  await assert.rejects(f.lazy.invoke(source, 'unrecognized', {}, () => true), /not authorized/)
  await assert.rejects(f.lazy.invoke(source, api.TERMINAL_START_CHANNEL, {}, () => false), /not authorized/)
  await assert.rejects(f.lazy.observe(source, 'invalid', () => {}, () => true), /not authorized/)
  assert.equal(f.loads(), 0)
  assertReleased(source)
})

test('main observer acquisition is fenced by document lifetime during load', async () => {
  const gate = defer()
  let acquired = 0
  const f = fixture(async runtime => {
    await gate.promise
    return { ...runtime, observe: () => { acquired++; return () => {} } }
  })
  const source = sender()
  const pending = f.lazy.observe(source, api.terminalDataChannel('one'), () => {}, () => true)
  source.emit('did-navigate')
  gate.resolve()
  await assert.rejects(pending, /no longer available/)
  assert.equal(acquired, 0)
  assertReleased(source)
  await f.lazy.stop()
})

test('concurrent requests share initialization, then retain command and subscription order', async () => {
  const gate = defer(), f = fixture(async runtime => { await gate.promise; return runtime })
  f.lazy.register()
  const source = sender(), first = f.invoke(source, 1), second = f.invoke(source, 2)
  f.emit(source, events[0], 'subscribe'); f.emit(source, events[1], 'unsubscribe')
  await Promise.resolve()
  assert.equal(f.loads(), 1); assert.deepEqual(f.calls, [])
  gate.resolve()
  assert.deepEqual(await Promise.all([first, second]), [1, 2])
  assert.deepEqual(f.calls.map(([, value]) => value), [1, 2, 'subscribe', 'unsubscribe'])
  assertReleased(source)
  await f.lazy.stop(); await f.lazy.stop()
  assert.equal(f.stops(), 1)
  await assert.rejects(f.invoke(source, 3), /no longer available/)
})

test('failed initialization retries without duplicate global IPC registration', async () => {
  const f = fixture((runtime, count) => { if (count === 1) throw Error('load failed'); return runtime })
  f.lazy.register()
  const source = sender()
  await assert.rejects(f.invoke(source, 1), /load failed/)
  assert.equal(await f.invoke(source, 2), 2)
  assert.equal(f.loads(), 2); assert.equal(f.invokes.size, commands.length)
  assertReleased(source)
  await f.lazy.stop()
})

test('an incomplete runtime is stopped and never partially installed', async () => {
  const f = fixture((runtime, count) => count === 1 ? { ...runtime, register() {} } : runtime)
  f.lazy.register()
  const source = sender()
  await assert.rejects(f.invoke(source, 'incomplete'), /Incomplete terminal IPC runtime/)
  assert.equal(f.stops(), 1); assert.deepEqual(f.calls, []); assertReleased(source)
  assert.equal(await f.invoke(source, 'retry'), 'retry')
  assert.equal(f.loads(), 2)
  await f.lazy.stop()
  assert.equal(f.stops(), 2)
})

for (const event of ['did-navigate', 'render-process-gone', 'destroyed']) {
  test(`a request cannot acquire a terminal after ${event} during first load`, async () => {
    const gate = defer(), f = fixture(async runtime => { await gate.promise; return runtime })
    f.lazy.register()
    const source = sender(), request = f.invoke(source, 'obsolete document')
    source.emit(event)
    gate.resolve()
    await assert.rejects(request, /no longer available/)
    assert.deepEqual(f.calls, []); assertReleased(source)
    assert.equal(await f.invoke(sender(), 'new document'), 'new document')
    await f.lazy.stop()
  })
}

test('same-document changes and cancelled navigations do not cancel first use', async () => {
  const gate = defer(), f = fixture(async runtime => { await gate.promise; return runtime })
  f.lazy.register()
  const source = sender(), request = f.invoke(source, 'retained')
  source.emit('did-navigate-in-page'); source.emit('did-start-navigation')
  gate.resolve()
  assert.equal(await request, 'retained'); assertReleased(source)
  await f.lazy.stop()
})

test('shutdown drains a late load without dispatching it and stops the instance once', async () => {
  const gate = defer(), f = fixture(async runtime => { await gate.promise; return runtime })
  f.lazy.register()
  const source = sender(), request = f.invoke(source, 'must not spawn')
  const rejected = assert.rejects(request, /stopped|no longer available/)
  await Promise.resolve()
  assert.equal(f.loads(), 1)
  const stopped = f.lazy.stop()
  gate.resolve()
  await Promise.all([stopped, rejected])
  assert.equal(f.stops(), 1); assert.deepEqual(f.calls, []); assertReleased(source)
})

test('shutdown before the load microtask does not import the implementation', async () => {
  const f = fixture(); f.lazy.register()
  const source = sender(), request = f.invoke(source, 'must not import')
  await Promise.all([assert.rejects(request, /stopped/), f.lazy.stop()])
  assert.equal(f.loads(), 0); assertReleased(source)
})

test('late cleanup failures remain observable to quit', async () => {
  const gate = defer(), f = fixture(async runtime => { await gate.promise; return runtime }, () => { throw Error('stop failed') })
  f.lazy.register()
  const request = assert.rejects(f.invoke(sender(), 'unused'), /stop failed/)
  await Promise.resolve()
  const stop = assert.rejects(f.lazy.stop(), /stop failed/)
  gate.resolve()
  await Promise.all([request, stop])
  assert.equal(f.stops(), 1)
})

test('workspace teardown waits for an already loading terminal owner without starting a second load', async () => {
  const gate = defer(), f = fixture(async runtime => { await gate.promise; return runtime })
  f.lazy.register()
  const request = f.invoke(sender(), 'first-use')
  await Promise.resolve()
  const stoppingProject = f.lazy.workspace.stopProject('active')
  gate.resolve()
  assert.equal(await request, 'first-use')
  assert.deepEqual(await stoppingProject, { stoppedCount: 1, remainingCount: 0 })
  assert.equal(f.loads(), 1)
  assert.equal(f.lazy.workspace.hasActiveProject('active'), true)
  assert.deepEqual(f.calls.map(([, value]) => value), ['first-use', 'active'])
  await f.lazy.stop()
})

test('many pending requests share one document fence and cannot cancel the replacement document', async () => {
  const gate = defer(), f = fixture(async runtime => { await gate.promise; return runtime })
  f.lazy.register()
  const source = sender()
  const old = Array.from({ length: 40 }, (_, i) => assert.rejects(f.invoke(source, i), /no longer available/))
  for (const event of ['did-navigate', 'render-process-gone', 'destroyed']) assert.equal(source.listenerCount(event), 1)
  source.emit('did-navigate')
  const current = f.invoke(source, 'replacement')
  gate.resolve()
  await Promise.all(old)
  assert.equal(await current, 'replacement')
  assert.deepEqual(f.calls.map(([, value]) => value), ['replacement'])
  assertReleased(source)
  await f.lazy.stop()
})

test('subframes cannot start lazy terminal initialization', async () => {
  const f = fixture(); f.lazy.register()
  const source = Object.assign(sender(), { mainFrame: {} })
  await assert.rejects(f.invokes.get(api.TERMINAL_START_CHANNEL)({ sender: source, senderFrame: {} }, 'subframe'), /owning document/)
  assert.equal(f.loads(), 0); assertReleased(source)
  await f.lazy.stop()
})
