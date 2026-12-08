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
  stdin: { resolveDir: root, contents: `
    export {createLazyProjectGitIpc} from './src/main/lib/project-git/lazy-project-git-ipc.ts';
    export * from './src/shared/project-git/contracts.ts';` },
  plugins: [{ name: 'unloaded-git-runtime', setup(build) {
    build.onResolve({ filter: /.*/ }, args => {
      if (args.kind === 'dynamic-import') return { path: args.path, external: true }
      if (args.path === 'electron') return { path: args.path, namespace: 'electron-stub' }
    })
    build.onLoad({ filter: /.*/, namespace: 'electron-stub' }, () => ({ contents: 'export const ipcMain={};', loader: 'js' }))
  } }],
})
const api = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`)
const commands = Object.entries(api).filter(([key]) => key.startsWith('PROJECT_GIT_') && key.endsWith('_CHANNEL')
  && key !== 'PROJECT_GIT_HEIGHT_TRACE_CHANNEL').map(([, value]) => value)
const defer = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const sender = () => Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false })
const released = source => {
  for (const event of ['did-navigate', 'render-process-gone', 'destroyed']) assert.equal(source.listenerCount(event), 0)
}
function fixture(load) {
  const invokes = new Map(), events = new Map(), calls = [], errors = []
  let loads = 0
  const register = port => {
    for (const channel of commands) port.handle(channel, (_event, value) => { calls.push([channel, value]); return value })
    port.on(api.PROJECT_GIT_HEIGHT_TRACE_CHANNEL, (_event, value) => calls.push(['trace', value]))
  }
  const lazy = api.createLazyProjectGitIpc({
    handle: (channel, handler) => invokes.set(channel, handler),
    on: (channel, handler) => events.set(channel, handler),
  }, async () => { loads++; return load ? load(register, loads) : register }, error => errors.push(error))
  return { lazy, calls, errors, invokes, events, loads: () => loads,
    invoke: (source, value, channel = api.PROJECT_GIT_STATUS_CHANNEL, frame = source.mainFrame) =>
      invokes.get(channel)({ sender: source, senderFrame: frame }, value),
    event: (source, value) => events.get(api.PROJECT_GIT_HEIGHT_TRACE_CHANNEL)({ sender: source, senderFrame: source.mainFrame }, value) }
}

test('Project Git boot and unused shutdown install routes without evaluating implementations', () => {
  assert.doesNotMatch(Object.keys(built.metafile.inputs).join('\n'), /\/(project-git-ipc|project-git|branch-diff|turn-diff)\.ts$|chokidar|isomorphic-git|worktree-service/m)
  const f = fixture(); f.lazy.register(); f.lazy.register()
  assert.equal(f.invokes.size, 15); assert.equal(f.events.size, 1); assert.equal(f.loads(), 0)
  f.lazy.stop(); assert.equal(f.loads(), 0)
})

test('concurrent reads, mutations, cancellation and diagnostics share one first load', async () => {
  const gate = defer(), f = fixture(async register => { await gate.promise; return register })
  f.lazy.register()
  const source = sender(), first = f.invoke(source, 'status'), second = f.invoke(source, 'checkout', api.PROJECT_GIT_CHECKOUT_BRANCH_CHANNEL)
  const third = f.invoke(source, 'cancel', api.PROJECT_GIT_BRANCH_DIFF_CANCEL_CHANNEL)
  f.event(source, 'height')
  await Promise.resolve()
  assert.equal(f.loads(), 1); assert.deepEqual(f.calls, [])
  gate.resolve()
  assert.deepEqual(await Promise.all([first, second, third]), ['status', 'checkout', 'cancel'])
  assert.deepEqual(f.calls.map(([, value]) => value), ['status', 'checkout', 'cancel', 'height'])
  released(source)
})

for (const event of ['did-navigate', 'render-process-gone', 'destroyed']) {
  test(`retired documents cannot start Git operations after ${event} during loading`, async () => {
    const gate = defer(), f = fixture(async register => { await gate.promise; return register })
    f.lazy.register()
    const source = sender(), request = f.invoke(source, 'obsolete', api.PROJECT_GIT_COMMIT_AND_CHECKOUT_BRANCH_CHANNEL)
    source.emit(event); gate.resolve()
    await assert.rejects(request, /no longer available/)
    assert.deepEqual(f.calls, []); released(source)
    assert.equal(await f.invoke(sender(), 'replacement'), 'replacement')
    assert.equal(f.loads(), 1)
  })
}

test('subframes and destroyed senders cannot trigger first load', async () => {
  const f = fixture(); f.lazy.register(); const source = sender()
  await assert.rejects(f.invoke(source, 'subframe', api.PROJECT_GIT_STATUS_CHANNEL, {}), /owning document/)
  source.isDestroyed = () => true
  await assert.rejects(f.invoke(source, 'closed'), /no longer available/)
  assert.equal(f.loads(), 0); released(source)
})

test('same-document and cancelled navigations retain their pending operation', async () => {
  const gate = defer(), f = fixture(async register => { await gate.promise; return register })
  f.lazy.register(); const source = sender(), request = f.invoke(source, 'kept')
  source.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  source.emit('did-navigate-in-page')
  gate.resolve(); assert.equal(await request, 'kept'); released(source)
})

test('failed or incomplete initialization can retry without leaking partial handlers', async () => {
  for (const fail of [() => { throw Error('load failed') }, () => () => {}]) {
    const f = fixture((register, count) => count === 1 ? fail() : register)
    f.lazy.register(); const source = sender()
    await assert.rejects(f.invoke(source, 'first'), /load failed|Incomplete/)
    assert.deepEqual(f.calls, []); released(source)
    assert.equal(await f.invoke(source, 'retry'), 'retry')
    assert.equal(f.loads(), 2); released(source)
  }
})

test('shutdown prevents a late import from dispatching or registering its implementation', async () => {
  const gate = defer(); let registrations = 0
  const f = fixture(async register => { await gate.promise; return port => { registrations++; register(port) } })
  f.lazy.register(); const source = sender(), request = f.invoke(source, 'late')
  await Promise.resolve(); f.lazy.stop(); gate.resolve()
  await assert.rejects(request, /stopped|no longer available/)
  assert.equal(registrations, 0); assert.deepEqual(f.calls, []); released(source)
  await assert.rejects(f.invoke(source, 'after stop'), /no longer available/)
})
