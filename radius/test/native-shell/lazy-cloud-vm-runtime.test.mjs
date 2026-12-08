import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { EventEmitter, once } from 'node:events'
import { readFile, stat, access } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')
const root = resolve(import.meta.dirname, '../..')
const built = await build({ absWorkingDir: root, bundle: true, write: false, metafile: true,
  platform: 'node', format: 'esm', tsconfig: 'tsconfig.test.json',
  stdin: { resolveDir: root, contents: `
    export {createLazyCloudVmRuntime} from './src/main/features/cloud-agents/lazy-cloud-vm-runtime.ts';
    export {CloudExecutionBridge} from './src/main/features/cloud-agents/cloud-execution-bridge.ts';
    export * from './src/shared/cloud-agents/viewer-contracts.ts';` },
  plugins: [{ name: 'unloaded-cloud-runtime', setup(build) {
    build.onResolve({ filter: /.*/ }, args => {
      if (args.kind === 'dynamic-import') return { path: args.path, external: true }
      if (args.path === 'electron') return { path: args.path, namespace: 'electron-stub' }
      if (args.path === '@main/lib/remote-macs/host') return { path: args.path, namespace: 'host-stub' }
    })
    build.onLoad({ filter: /.*/, namespace: 'electron-stub' }, () => ({
      contents: 'export const ipcMain={};export const app={once(){},removeListener(){}};', loader: 'js' }))
    build.onLoad({ filter: /.*/, namespace: 'host-stub' }, () => ({
      contents: 'export const registerCloudHostBridge=()=>{};export const shellQuote=value=>JSON.stringify(value);', loader: 'js' }))
  } }],
})
const api = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`)
const commands = Object.entries(api).filter(([key]) => key.endsWith('_CHANNEL')).map(([, channel]) => channel)
const sender = () => Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false })
const defer = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function fixture({ load, configured = true } = {}) {
  const handlers = new Map(), calls = [], errors = []
  let loads = 0, bridge, loaded, stops = 0
  const runtime = {
    getCachedCloudHosts: () => ['cached'],
    isAccountEnabled: () => true,
    listVms: async () => { calls.push('list') },
    ensurePeerMeshConnected: async () => { calls.push('mesh') },
    ensureCloudHost: async options => { calls.push(['ensure', options]); return 'host' },
    updateConversationMachine: (...args) => calls.push(['machine', ...args]),
    syncWorkspaceBeforeTurn: async args => calls.push(['before', args]),
    syncWorkspaceAfterTurn: async args => calls.push(['after', args]),
    materializeSessionForResume: async args => calls.push(['resume', args]),
  }
  const module = { cloudVmController: runtime, registerCloudVmCommands: port => {
    for (const channel of commands) port.handle(channel, (_event, input) => { calls.push([channel, input]); return input })
  } }
  const lazy = api.createLazyCloudVmRuntime({
    ipc: { handle: (channel, handler) => handlers.set(channel, handler) },
    load: async () => { loads++; const value = load ? await load(module, loads) : module; loaded = value.cloudVmController; return value },
    peek: () => loaded, configured: () => configured,
    bridge: value => { bridge = value },
    execution: () => ({ cloudHostCommand: (...args) => ({ program: 'launcher', args }), spawnCloudScript: () => 'stream' }),
    stopExecution: () => { stops++ }, report: error => errors.push(error),
  })
  const invoke = (source, value, channel = api.CLOUD_VM_CREATE_CHANNEL, frame = source.mainFrame) =>
    Promise.resolve().then(() => handlers.get(channel)({ sender: source, senderFrame: frame }, value))
  return { lazy, calls, errors, invoke, handlers, bridge: () => bridge, loads: () => loads, stops: () => stops,
    publishLoaded: () => { loaded = runtime } }
}
function released(source) {
  for (const name of ['did-navigate', 'render-process-gone', 'destroyed']) assert.equal(source.listenerCount(name), 0)
}

test('cloud boot registers all descriptions and synchronous handles without implementations', async () => {
  assert.doesNotMatch(Object.keys(built.metafile.inputs).join('\n'), /\/cloud-vm-controller\.ts$|cloud-env-service|device-pop|credential-sync|sync-coordinator/m)
  const f = fixture({ configured: false }); f.lazy.register(); f.lazy.register()
  assert.equal(f.handlers.size, 22)
  assert.equal(f.bridge().isCloudMacsEnabled(), false)
  assert.deepEqual(f.bridge().listCloudHosts(), [])
  assert.equal(f.bridge().spawnCloudScript('vm', 'script', 'name', []), 'stream')
  assert.deepEqual(f.bridge().cloudHostCommand('vm', 'echo'), { program: 'launcher', args: ['vm', 'echo'] })
  await f.lazy.warm(); await f.bridge().syncWorkspaceBeforeTurn({ cwd: '/repo' })
  await f.bridge().syncWorkspaceAfterTurn({ cwd: '/repo' }); await f.bridge().materializeSessionForResume({ cwd: '/repo' })
  assert.equal(f.loads(), 0); f.lazy.stop(); assert.equal(f.loads(), 0); assert.equal(f.stops(), 1)
})
test('concurrent commands, host operations and warmup share one initialization', async () => {
  const gate = defer(), f = fixture({ load: async module => { await gate.promise; return module } }), source = sender()
  f.lazy.register()
  const a = f.invoke(source, 'create'), b = f.invoke(source, 'list', api.CLOUD_VM_LIST_CHANNEL)
  const c = f.bridge().ensureCloudHost({ vmId: 'vm' }), warm = f.lazy.warm()
  await tick(); assert.equal(f.loads(), 1); assert.deepEqual(f.calls, [])
  gate.resolve()
  assert.deepEqual(await Promise.all([a, b, c]), ['create', 'list', 'host'])
  await warm; await f.lazy.warm()
  assert.equal(f.calls.filter(x => x === 'list').length, 1)
  assert.equal(f.calls.filter(x => x === 'mesh').length, 1)
  assert.deepEqual(f.bridge().listCloudHosts(), ['cached']); released(source)
})
for (const event of ['did-navigate', 'render-process-gone', 'destroyed']) {
  test(`retired cloud document cannot mutate after loading: ${event}`, async () => {
    const gate = defer(), f = fixture({ load: async module => { await gate.promise; return module } }), source = sender()
    f.lazy.register(); const request = f.invoke(source, 'obsolete')
    await tick(); source.emit(event); gate.resolve()
    await assert.rejects(request, /no longer available/); assert.deepEqual(f.calls, []); released(source)
    assert.equal(await f.invoke(sender(), 'replacement'), 'replacement'); assert.equal(f.loads(), 1)
  })
}
test('failed or incomplete cloud initialization can retry without partial handlers', async () => {
  for (const fail of [() => { throw Error('load failed') }, module => ({ ...module, registerCloudVmCommands() {} })]) {
    const f = fixture({ load: (module, attempt) => attempt === 1 ? fail(module) : module }), source = sender()
    f.lazy.register(); await assert.rejects(f.invoke(source, 'bad'), /failed|Incomplete/)
    assert.deepEqual(f.calls, []); released(source)
    assert.equal(await f.invoke(source, 'good'), 'good'); assert.equal(f.loads(), 2); released(source)
  }
})
test('shutdown blocks pending VM/host mutations and warmup without cold evaluation', async () => {
  const gate = defer(), f = fixture({ load: async module => { await gate.promise; return module } }), source = sender()
  f.lazy.register()
  const request = f.invoke(source, 'create'), host = f.bridge().ensureCloudHost({}), warm = f.lazy.warm()
  await tick(); f.lazy.stop(); gate.resolve()
  await assert.rejects(request, /stopped|available/); await assert.rejects(host, /stopped/)
  await warm; assert.deepEqual(f.calls, []); released(source); assert.equal(f.bridge(), null)
  const cold = fixture(); cold.lazy.register(); const pending = cold.invoke(sender(), 'create'); cold.lazy.stop()
  await assert.rejects(pending, /available/); assert.equal(cold.loads(), 0)
})
test('host-change notifications preserve captured intent and loaded synchronous delivery', async () => {
  const gate = defer(), f = fixture({ load: async module => { await gate.promise; return module } })
  f.lazy.register()
  const host = { name: 'Before', target: 'ssh:before' }
  f.bridge().onConversationHostChanged('chat', host, '/repo'); host.name = 'After'; gate.resolve()
  await tick()
  assert.deepEqual(f.calls[0], ['machine', 'chat', { name: 'Before', target: 'ssh:before' }, '/repo'])
  f.bridge().onConversationHostChanged('chat', null, '/new')
  assert.deepEqual(f.calls[1], ['machine', 'chat', null, '/new'])
})
test('subframes and destroyed cloud senders cannot start loading', async () => {
  const f = fixture(), source = sender(); f.lazy.register()
  await assert.rejects(f.invoke(source, 'bad', api.CLOUD_VM_CREATE_CHANNEL, {}), /owning document/)
  source.isDestroyed = () => true
  await assert.rejects(f.invoke(source, 'bad'), /available/)
  assert.equal(f.loads(), 0); released(source)
})

test('a newly loaded controller cannot let later host changes overtake queued intent', async () => {
  const gate = defer(), f = fixture({ load: async module => { await gate.promise; return module } })
  f.lazy.register()
  f.bridge().onConversationHostChanged('chat', null, '/first')
  f.publishLoaded()
  f.bridge().onConversationHostChanged('chat', null, '/second')
  assert.deepEqual(f.calls, [])
  gate.resolve(); await tick()
  assert.deepEqual(f.calls.map(call => call.at(-1)), ['/first', '/second'])
})

test('synchronous script handle buffers input and EOF until lazy transport resolves', async () => {
  const gate = defer(), writes = [], spawns = [], remote = new EventEmitter()
  Object.assign(remote, { writeStdin: data => writes.push(String(data)), endStdin: () => writes.push('EOF'), kill() {} })
  const bridge = new api.CloudExecutionBridge(() => gate.promise)
  const child = bridge.spawnCloudScript('vm', 'echo script', 'name', ['arg'])
  const output = []; child.stdout.on('data', data => output.push(String(data))); child.stderr.resume()
  child.stdin.write('input'); child.stdin.end()
  await tick()
  gate.resolve({ spawn: async (...args) => { spawns.push(args); return remote } })
  await tick()
  assert.deepEqual(writes, ['input', 'EOF'])
  assert.deepEqual(spawns[0], ['/bin/sh', ['-c', 'echo script', 'name', 'arg'], { binary: true }])
  const closed = once(child, 'close'); remote.emit('stdout', 'output'); remote.emit('exit', 0)
  assert.deepEqual(await closed, [0]); assert.deepEqual(output, ['output']); bridge.dispose()
})
test('kill/dispose during lazy transport cannot spawn a cloud process', async () => {
  for (const action of ['kill', 'dispose']) {
    const gate = defer(); let spawns = 0
    const bridge = new api.CloudExecutionBridge(() => gate.promise)
    const child = bridge.spawnCloudScript('vm', 'script', 'name', [])
    const closed = once(child, 'close'); child.stdout.resume(); child.stderr.resume()
    if (action === 'kill') child.kill(); else bridge.dispose()
    gate.resolve({ spawn: async () => { spawns++; throw Error('must not spawn') } })
    assert.deepEqual(await closed, [null]); assert.equal(spawns, 0); bridge.dispose()
  }
})
test('stdio command description stays synchronous and authenticates before loading transport', async () => {
  let transports = 0
  const bridge = new api.CloudExecutionBridge(async () => { transports++; throw Error('not expected') })
  const command = bridge.cloudHostCommand('vm', 'echo hello')
  const [socket, token] = command.args
  try {
    assert.equal((await stat(token)).mode & 0o777, 0o600)
    assert.equal((await stat(command.program)).mode & 0o777, 0o700)
    for (let attempt = 0; attempt < 100; attempt++) {
      try { await access(socket); break } catch { await tick() }
    }
    const connection = createConnection(socket), output = []
    connection.on('data', data => output.push(String(data)))
    await once(connection, 'connect')
    connection.write(JSON.stringify({ t: 'start', token: 'invalid', vmId: 'vm', commandLine: 'echo hello' }) + '\n')
    await once(connection, 'close')
    assert.match(output.join(''), /"code":1/)
    assert.equal(transports, 0)
    assert.equal((await readFile(token, 'utf8')).length, 64)
  } finally { bridge.dispose() }
  await assert.rejects(access(token))
})

test('authorized stdio bridge forwards buffered input, output and exit after lazy transport', async () => {
  const gate = defer(), began = defer(), writes = [], spawns = [], remote = new EventEmitter()
  Object.assign(remote, { writeStdin: data => writes.push(String(data)), endStdin: () => writes.push('EOF'), kill() {} })
  const bridge = new api.CloudExecutionBridge(async vmId => {
    assert.equal(vmId, 'vm'); began.resolve(); return gate.promise
  })
  const command = bridge.cloudHostCommand('vm', 'echo hello'), [socket, tokenPath] = command.args
  let connection
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      try { await access(socket); break } catch { await tick() }
    }
    connection = createConnection(socket)
    const output = []; connection.on('data', data => output.push(String(data)))
    await once(connection, 'connect')
    connection.write([
      { t: 'start', token: await readFile(tokenPath, 'utf8'), vmId: 'vm', commandLine: 'echo hello' },
      { t: 'stdin', b64: Buffer.from('buffered').toString('base64') }, { t: 'eof' },
    ].map(value => JSON.stringify(value) + '\n').join(''))
    await began.promise
    gate.resolve({ spawn: async (...args) => { spawns.push(args); return remote } })
    await tick()
    assert.deepEqual(writes, ['buffered', 'EOF'])
    assert.deepEqual(spawns, [['/bin/sh', ['-c', 'echo hello'], { binary: true }]])
    const closed = once(connection, 'close')
    remote.emit('stdout', Buffer.from('result')); remote.emit('exit', 0)
    await closed
    const frames = output.join('').trim().split('\n').map(value => JSON.parse(value))
    assert.equal(Buffer.from(frames.find(value => value.t === 'stdout').b64, 'base64').toString(), 'result')
    assert.equal(frames.find(value => value.t === 'exit').code, 0)
  } finally { connection?.destroy(); bridge.dispose() }
})
