import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'
import { setImmediate } from 'node:timers'

const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')
const root = resolve(import.meta.dirname, '../..')
const bundle = await build({ absWorkingDir: root, bundle: true, write: false, platform: 'node', format: 'cjs',
  tsconfig: 'tsconfig.test.json', stdin: { resolveDir: root, contents: `
    export {WindowTerminalBridge} from './src/main/browser-runtime/window-terminal';
    export * from './src/shared/terminal/contracts';
    export * from './src/shared/radius-core-surfaces/api-bridge';
    export {nativeTerminalChannel} from './src/shared/terminal/native-terminal-bridge';` },
  plugins: [{ name: 'unloaded-service', setup(builder) {
    builder.onResolve({ filter: /lazy-terminal-ipc$/ }, () => ({ path: 'lazy', namespace: 'stub' }))
    builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const nativeTerminalRuntime = {}' }))
  } }],
})
const module = { exports: {} }
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(require, module, module.exports)
const api = module.exports
const flush = () => new Promise(resolve => setImmediate(resolve))
function fixture() {
  const url = 'radius://terminal/?scopeId=own&conversationId=own-chat&terminalInstanceId=one&allowHomeDirectory=1'
  const wc = Object.assign(new EventEmitter(), { id: 10, getURL: () => url, isDestroyed: () => false })
  const tab = { id: 10, webContentsHandleId: 10, webContents: wc, url }
  const calls = [], posted = [], enabled = [], observers = new Set(), errors = []
  let authorized = true, sequence = 0
  const runtime = {
    async invoke(sender, channel, request, current) {
      assert.equal(sender, wc); assert(current())
      calls.push({ channel, request })
      return channel === api.TERMINAL_START_CHANNEL ? { success: true, snapshot: { id: 'pty' } }
        : channel === api.TERMINAL_LIST_CHANNEL ? [{ id: 'pty' }, { id: 'foreign' }] : { success: true }
    },
    async observe(sender, channel, emit, current) {
      assert.equal(sender, wc); assert(current())
      const observer = { channel, emit }; observers.add(observer)
      return () => observers.delete(observer)
    },
  }
  const window = () => {
    const w = Object.assign(new EventEmitter(), { tabs: [tab], isDestroyed: () => false,
      getBrowserTabs: () => w.tabs,
      getBrowserTab: id => w.tabs.find(tab => tab.id === id),
      setBrowserSurfaceMessagesEnabled: (id, value) => { enabled.push([id, value]); return true },
      postBrowserSurfaceMessage: async (...args) => posted.push({ w, args }),
    })
    return w
  }
  const w = window(), bridge = new api.WindowTerminalBridge(w, () => authorized, runtime, error => errors.push(error))
  const message = (channel, args, owner = w, overrides = {}) => owner.emit('browser-surface-message', {}, {
    webContentsHandleId: 10, url, message: { kind: 'message', channel: api.nativeTerminalChannel(channel),
      documentId: 'doc', documentNavigationId: 1, args }, ...overrides,
  })
  const request = async (path, input = {}, options = {}) => {
    const body = { requestId: 'request-' + ++sequence, sequence, path, args: [{ ownerId: 'view', ...input }], ...options }
    message(api.RADIUS_CORE_API_REQUEST_CHANNEL, body)
    await flush()
    return body
  }
  return { wc, w, bridge, window, runtime, calls, posted, enabled, observers, errors, request, message,
    revoke: () => { authorized = false }, destroy: () => { wc.emit('destroyed'); bridge.dispose() } }
}

test('terminal transport is lazy, scopes requests and deduplicates retried mutations', async () => {
  const f = fixture()
  try {
    assert.equal(f.calls.length, 0)
    assert.deepEqual(f.enabled, [[10, true]])
    f.message(api.RADIUS_CORE_API_READY_REQUEST_CHANNEL, {})
    assert.equal(f.calls.length, 0)
    const start = await f.request('terminal.start')
    f.message(api.RADIUS_CORE_API_REQUEST_CHANNEL, start)
    await flush()
    assert.equal(f.calls.length, 1)
    assert.equal(f.calls[0].request.scopeId, 'own')
    assert.equal(f.calls[0].request.conversationId, 'own-chat')
    await f.request('terminal.write', { terminalId: 'foreign', data: 'unsafe' })
    await f.request('terminal.start', { scopeId: 'foreign' })
    await f.request('terminal.write', { terminalId: 'pty', ownerId: undefined })
    await f.request('auth.getSession')
    assert.equal(f.calls.length, 1)
    await f.request('terminal.write', { terminalId: 'pty', data: 'once' })
    assert.equal(f.calls.length, 2)
    await f.request('terminal.list')
    assert.deepEqual(f.posted.at(-1).args[3].result, [{ id: 'pty' }])
  } finally { f.destroy() }
})

test('receipt eviction never repeats an old mutation or limits a long-lived terminal', async () => {
  const f = fixture()
  try {
    const start = await f.request('terminal.start')
    for (let i = 0; i < 300; i++) await f.request('terminal.write', { terminalId: 'pty', data: 'x' })
    assert.equal(f.calls.length, 301)
    f.message(api.RADIUS_CORE_API_REQUEST_CHANNEL, start)
    await flush()
    assert.equal(f.calls.length, 301)
    assert.equal(f.posted.at(-1).args[3].success, false)
  } finally { f.destroy() }
})

test('a transferred document keeps its observer but routes output only through its native owner', async () => {
  const f = fixture()
  let destination
  try {
    await f.request('terminal.start')
    f.message(api.RADIUS_CORE_API_SUBSCRIBE_CHANNEL, { subscriptionId: 'data', path: 'terminal.onData', args: ['pty'] })
    await flush()
    assert.equal(f.observers.size, 1)
    const observer = [...f.observers][0]
    f.w.tabs = []
    const before = f.posted.length
    observer.emit({ data: 'between owners' })
    assert.equal(f.posted.length, before)
    const target = f.window()
    destination = new api.WindowTerminalBridge(target, () => true, f.runtime)
    f.bridge.dispose()
    assert.equal(f.posted.at(-1).args[2], api.nativeTerminalChannel(api.RADIUS_CORE_API_READY_CHANNEL))
    const afterReady = f.posted.length
    observer.emit({ data: 'after transfer' })
    assert.equal(f.posted.at(-1).w, target)
    assert.equal(f.posted.at(-1).args[1], 'doc:1')
    f.wc.emit('did-navigate')
    assert.equal(f.observers.size, 0)
    observer.emit({ data: 'obsolete document' })
    assert.equal(f.posted.length, afterReady + 1)
    for (const event of ['did-navigate', 'destroyed', 'render-process-gone']) assert.equal(f.wc.listenerCount(event), 0)
  } finally { destination?.dispose(); f.destroy() }
})

test('unsubscribe during asynchronous observer installation retires the late observer', async () => {
  const f = fixture()
  try {
    await f.request('terminal.start')
    f.message(api.RADIUS_CORE_API_SUBSCRIBE_CHANNEL, { subscriptionId: 'data', path: 'terminal.onData', args: ['pty'] })
    f.message(api.RADIUS_CORE_API_UNSUBSCRIBE_CHANNEL, { subscriptionId: 'data' })
    await flush()
    assert.equal(f.observers.size, 0)
    f.revoke()
    const before = f.calls.length
    await f.request('terminal.write', { terminalId: 'pty', data: 'revoked' })
    assert.equal(f.calls.length, before)
  } finally { f.destroy() }
})

test('external URLs and non-owned native handles cannot use the capability', async () => {
  const f = fixture()
  try {
    const request = { requestId: 'unsafe', sequence: 1, path: 'terminal.start', args: [{ ownerId: 'view' }] }
    f.message(api.RADIUS_CORE_API_REQUEST_CHANNEL, request, f.w, { url: 'https://example.com/' })
    f.message(api.RADIUS_CORE_API_REQUEST_CHANNEL, request, f.w, { webContentsHandleId: 99 })
    await flush()
    assert.equal(f.calls.length, 0)
  } finally { f.destroy() }
})
