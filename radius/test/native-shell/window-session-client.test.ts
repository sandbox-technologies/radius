import assert from 'node:assert/strict'
import test from 'node:test'
import { WindowSessionClient } from '../../src/shared/browser-runtime/window-session-client'
import type { BrowserWindowEvent, BrowserWindowSnapshot, WindowSessionTransport } from '../../src/shared/browser-runtime/window-session'

const snapshot = (revision = 1): BrowserWindowSnapshot => ({ sessionId: 'window', revision,
  model: { revision, layoutRevision: 1, activeTabId: 1, ids: [1], states: [{ id: 1, title: 'One' }], groups: [],
    layout: { slots: [], activeSlotId: null, focusedCellId: null } } })
const change = (previousRevision: number, revision: number): BrowserWindowEvent => ({ type: 'change', change: {
  previousRevision, revision, nativeRevision: revision, layoutRevision: 1, activeTabId: 1,
  upserted: [{ id: 1, title: `Revision ${revision}` }], removed: [],
} })
const tick = async () => { for (let n = 0; n < 5; n++) await Promise.resolve() }
function setup(connect?: WindowSessionTransport['connect']) {
  let serial = 0
  const listeners = new Set<Parameters<WindowSessionTransport['subscribe']>[0]>()
  const tokens: string[] = [], disconnected: string[] = [], errors: unknown[] = []
  const client = new WindowSessionClient({
    connect: async token => { tokens.push(token); return connect ? connect(token) : snapshot() },
    disconnect: async token => { disconnected.push(token) }, command: async (_token, command) => command,
    subscribe: callback => { listeners.add(callback); return () => { listeners.delete(callback) } },
  }, () => `token-${++serial}`, error => { errors.push(error) })
  return { client, tokens, disconnected, errors, listeners,
    emit(event: BrowserWindowEvent, token = tokens.at(-1)!) { for (const listener of [...listeners]) listener({ token, ...event }) } }
}

test('client fences initial events and changes racing the async connection reply', async () => {
  let reply!: (value: BrowserWindowSnapshot) => void
  const f = setup(() => new Promise(resolve => { reply = resolve }))
  const start = f.client.start()
  f.emit({ type: 'snapshot', snapshot: snapshot() })
  f.emit(change(1, 2))
  reply(snapshot())
  assert.equal(await start, true)
  assert.equal(f.client.getSnapshot().revision, 2)
  assert.equal(f.client.getSnapshot().model.states[0].title, 'Revision 2')
  assert.equal(f.client.getSnapshot().sessionId, 'window')
  f.emit(change(1, 2))
  assert.equal(f.client.getSnapshot().revision, 2)
})

test('client applies incremental updates without changing untouched layout identity', async () => {
  const f = setup(); await f.client.start()
  const layout = f.client.getSnapshot().model.layout
  let notifications = 0
  const off = f.client.subscribe(() => { notifications++ })
  f.emit(change(1, 2))
  assert.equal(f.client.getSnapshot().model.layout, layout)
  assert.ok(Object.isFrozen(f.client.getSnapshot().model.states[0]))
  assert.equal(notifications, 1)
  off()
  f.emit(change(2, 3))
  assert.equal(notifications, 1)
  assert.equal(f.disconnected.length, 0, 'adapter unmount must not disconnect the window client')
})

test('revision gaps reconnect with a new token and ignore obsolete events', async () => {
  const f = setup(async token => snapshot(token === 'token-1' ? 1 : 5))
  await f.client.start()
  f.emit(change(3, 4))
  await tick()
  assert.deepEqual(f.tokens, ['token-1', 'token-2'])
  assert.deepEqual(f.disconnected, ['token-1'])
  assert.equal(f.client.getSnapshot().revision, 5)
  f.emit(change(5, 6), 'token-1')
  assert.equal(f.client.getSnapshot().revision, 5)
  f.emit(change(5, 6), 'token-2')
  assert.equal(f.client.getSnapshot().revision, 6)
})

test('disposing during connect cannot resurrect the client', async () => {
  let reply!: (value: BrowserWindowSnapshot) => void
  const f = setup(() => new Promise(resolve => { reply = resolve }))
  const start = f.client.start()
  f.client.dispose(); reply(snapshot())
  assert.equal(await start, false)
  assert.equal(f.listeners.size, 0)
  assert.deepEqual(f.disconnected, ['token-1'])
  await assert.rejects(f.client.execute({ type: 'open' }), /disconnected/)
})

test('standalone windows explicitly report no managed browser session', async () => {
  const f = setup(async () => null)
  assert.equal(await f.client.start(), false)
  assert.equal(f.listeners.size, 0)
})

test('subscriber exceptions do not interrupt later adapters', async () => {
  const f = setup(); await f.client.start()
  let observed = 0
  f.client.subscribe(() => { throw Error('bad UI') })
  f.client.subscribe(() => { observed++ })
  f.emit(change(1, 2))
  assert.equal(observed, 1)
  assert.equal(f.errors.length, 1)
})

test('failed subscription registration can retry instead of retaining a phantom connection', async () => {
  let attempts = 0, connections = 0
  const client = new WindowSessionClient({
    subscribe() { if (++attempts === 1) throw Error('transport unavailable'); return () => {} },
    async connect() { connections++; return snapshot() },
    async disconnect() {}, async command() {},
  })
  await assert.rejects(client.start(), /transport unavailable/)
  assert.equal(await client.start(), true)
  assert.equal(connections, 1)
  assert.equal(client.getSnapshot().revision, 1)
  client.dispose()
})

test('faulty diagnostics and listener cleanup cannot strand client subscriptions', async () => {
  let emit!: Parameters<WindowSessionTransport['subscribe']>[0]
  let disconnected = 0, observed = 0
  const client = new WindowSessionClient({
    subscribe(listener) { emit = listener; return () => { throw Error('bad disposer') } },
    async connect() { return snapshot() },
    async disconnect() { disconnected++ }, async command() {},
  }, () => 'token', () => { throw Error('bad diagnostic sink') })
  await client.start()
  client.subscribe(() => { throw Error('bad adapter') })
  client.subscribe(() => { observed++ })
  emit({ token: 'token', ...change(1, 2) })
  assert.equal(observed, 1)
  client.dispose()
  assert.equal(disconnected, 1)
  assert.throws(client.getSnapshot, /no snapshot/)
})
