import { createConnection, createServer } from 'node:net'
import { hello, send, receive, type Request, type Response } from '../../src/main/radiusd/protocol.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { fork } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { call, conversationSocketPath, registerConversations } from '../../src/main/lib/chat/radiusd-client.ts'
import { claudePreferences } from '../../src/main/lib/claude-code/preferences.ts'
import { providerHistory } from '../../src/main/lib/chat/provider-history.ts'
import { defaultAgentChatDbPath, openAgentChatDatabase, ensureAgentChatSchema } from '../../src/main/lib/chat/chat-sqlite.ts'
import { decodeConversation, CONVERSATION_ATTACH, CONVERSATION_DETACH, conversationChannel } from '../../src/shared/chat/conversation.ts'
import { ConversationService } from '../../src/main/radiusd/conversation-service.ts'
import { ConversationStore } from '../../src/renderer/internal-pages/chat/conversation-store.ts'
import type { ConversationUpdate } from '../../src/shared/chat/conversation.ts'

function reader(db: ReturnType<typeof openAgentChatDatabase>) {
  const service = new ConversationService(db)
  return {
    read(...args: Parameters<ConversationService['read']>) {
      const frame = service.read(...args)
      return frame && decodeConversation(frame)
    },
  }
}

function fixture(path = ':memory:') {
  const db = openAgentChatDatabase({ dbPath: path })
  ensureAgentChatSchema(db)
  const service = reader(db)
  const active = new Set<string>()
  const sub = (limit = 8) => ({ limit, conversationId: 'chat', revisions: new Map<string, string>() })
  const event = (turnId: string, seq: number, kind: string, payload: Record<string, unknown> = {}) => {
    db.prepare('INSERT INTO events VALUES (?, ?, ?, ?, ?, ?)').run(turnId, seq, turnId + seq, kind, seq, JSON.stringify({
      protocol: 'radius.agent.event', version: 1, eventId: turnId + seq, conversationId: 'chat',
      runId: turnId, turnId, seq, createdAt: seq, kind, source: 'pi', payload,
    }))
  }
  const begin = (id: string, index: number, parent?: number) => {
    db.prepare("INSERT INTO turns (id, conversation_id, request_id, model, status, active_turn_index, created_at) VALUES (?, 'chat', ?, 'model', 'running', ?, ?)").run(id, id, index, index)
    active.add(id)
    event(id, 1, 'turn.started', parent == null ? {
      userMessage: { role: 'user', id: 'user-' + id, parts: [{ type: 'text', text: 'hello' }] },
    } : { origin: 'agent', parentTurnIndex: parent })
    event(id, 2, 'message.delta', { itemId: id, text: 'A' })
  }
  const finish = (id: string, seq = 3) => {
    event(id, seq, 'message.completed', { itemId: id, text: 'AB' })
    event(id, seq + 1, 'turn.completed')
    db.prepare("UPDATE turns SET status = 'completed' WHERE id = ?").run(id)
    active.delete(id)
  }
  return { db, sub, service, active, begin, finish, event }
}

test('one revision renders identically on live delivery, mid-stream attach and cold restore', () => {
  const { db, service, sub, begin, event, active, finish } = fixture()
  const live = sub()
  let receive!: (value: ConversationUpdate) => void
  const store = new ConversationStore('chat', (_, fn) => { receive = fn; return () => {} })
  const off = store.subscribe(() => {})
  const update = () => receive(structuredClone(service.read(live, active)!))
  update()
  assert.equal(store.getSnapshot().attached, true)
  begin('a', 0)
  finish('a')
  begin('b', 1)
  update()
  const before = store.getSnapshot()
  assert.equal(before.activeTurnId, 'b')
  assert.equal(before.messages.length, 2)
  assert.equal(before.agentRuns.length, 2)
  event('b', 3, 'message.delta', { itemId: 'b', text: 'B' })
  update()
  assert.equal(store.getSnapshot().agentRuns[0], before.agentRuns[0])
  const fresh = service.read(sub(), active)!
  assert.deepEqual(fresh.changed, store.getSnapshot().turns)
  assert.equal(service.read(live, active), undefined)
  finish('b', 4)
  update()
  assert.equal(store.getSnapshot().isStreaming, false)
  const final = store.getSnapshot()
  const cold = reader(db).read(sub(), active)!
  assert.deepEqual(cold.changed, final.turns)
  receive(cold)
  assert.equal(store.getSnapshot(), final)
  off()
  receive(fresh)
  assert.equal(store.getSnapshot(), final)
})

test('steers, agent follow-ups, resubmit and late replies preserve turn identity', () => {
  const { service, sub, active, begin, finish, event, db } = fixture()
  begin('parent', 0)
  event('parent', 3, 'system.notice', { presentation: 'steering', userMessage: {
    role: 'user', id: 'steer', parts: [{ type: 'text', text: 'also' }], metadata: { delivery: 'steer' },
  } })
  finish('parent', 4)
  begin('child', 1, 0)
  finish('child')
  const watch = sub()
  const first = service.read(watch, active)!
  assert.equal(first.changed[0].messages[1].metadata?.turnId, 'parent')
  assert.equal(first.changed[1].runs[0].parentTurnIndex, 0)
  assert.equal(first.changed[1].messages.length, 0)
  event('child', 5, 'system.notice', { message: 'late' })
  assert.deepEqual(service.read(watch, active)?.changed.map(t => t.id), ['child'])
  db.exec("DELETE FROM turns WHERE active_turn_index >= 0")
  begin('retry', 0)
  const retry = service.read(watch, active)!
  assert.deepEqual(retry.order, ['retry'])
  assert.equal(retry.changed[0].status, 'running')
  assert.equal(service.read(watch, new Set())!.changed[0].status, 'interrupted')
})

test('page extension preserves ready rows and ignores callbacks from a detached subscription', () => {
  const { service, sub, active, begin, finish, db } = fixture()
  for (let i = 0; i < 9; i++) { begin(String(i), i); finish(String(i)) }
  begin('9', 9)
  const subscriptions: Array<(update: ConversationUpdate) => void> = []
  const store = new ConversationStore('chat', (limit, receive, known) => {
    subscriptions.push(receive)
    const update = service.read({ ...sub(limit), revisions: new Map(known), initial: true }, active)!
    assert.equal(update.changed.length, subscriptions.length === 1 ? 8 : 2)
    receive(update)
    return () => {}
  })
  const release = store.subscribe(() => {})
  const initial = store.getSnapshot()
  assert.equal(initial.turns.length, 8)
  store.loadEarlier({ prefetchTurnIndexes: [2] })
  const next = store.getSnapshot()
  assert.equal(next.turns.length, 10)
  assert.equal(next.turns[2], initial.turns[0])
  assert.equal(next.turns[9].status, 'running')
  assert.equal(next.turns[9], initial.turns[7])
  subscriptions[0]({ conversationId: 'chat', order: [], changed: [], hasEarlier: false })
  subscriptions[1]({ conversationId: 'another', order: [], changed: [], hasEarlier: false })
  assert.equal(next, store.getSnapshot())
  release()
})

test('retraction during streaming replays only that turn and cannot revive a withdrawn item', () => {
  const { service, sub, active, begin, finish, event, db } = fixture()
  begin('old', 0)
  finish('old')
  begin('a', 1)
  const watch = sub()
  service.read(watch, active)
  event('a', 3, 'transcript.retracted', { targets: [{ kind: 'message', id: 'a' }] })
  const changed = service.read(watch, active)!.changed
  assert.equal(changed.length, 1)
  assert.equal(changed[0].runs.length, 0)
  event('a', 4, 'message.delta', { itemId: 'a', text: 'tombstoned' })
  event('a', 5, 'message.completed', { itemId: 'next', text: 'replacement' })
  const next = service.read(watch, active)!.changed[0]
  assert.doesNotMatch(JSON.stringify(next), /tombstoned/)
  assert.match(JSON.stringify(next), /replacement/)
  assert.deepEqual(reader(db).read(sub(), active)!.changed[1], next)
})

test('the desktop bridge delivers committed turns through the server to multiple surfaces', { timeout: 12000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'radius-' + 'long-profile-'.repeat(8)))
  const previous = process.env.RADIUS_HOME
  process.env.RADIUS_HOME = home
  const path = defaultAgentChatDbPath()
  const socket = conversationSocketPath()
  if (process.platform !== 'win32') assert.ok(Buffer.byteLength(socket) <= 103)
  const { db, begin, finish } = fixture(path)
  begin('done', 0)
  finish('done')
  begin('orphan', 1)
  const daemon = fork(new URL('../../src/main/radiusd/radiusd.ts', import.meta.url), [socket, path], {
    execArgv: ['--import', 'tsx'], env: { ...process.env, TSX_TSCONFIG_PATH: 'tsconfig.test.json' },
  })
  const ipc = new EventEmitter()
  const sender = Object.assign(new EventEmitter(), {
    id: 42, isDestroyed: () => false,
    send(channel: string, update: import('../../src/shared/chat/conversation').ConversationFrame) { this.emit(channel, decodeConversation(update)) },
  })
  t.after(async () => {
    sender.emit('destroyed')
    if (daemon.exitCode === null && daemon.signalCode === null) {
      const exited = once(daemon, 'exit')
      daemon.kill()
      await exited
    }
    if (previous === undefined) delete process.env.RADIUS_HOME
    else process.env.RADIUS_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  const [ready] = await once(daemon, 'message')
  assert.deepEqual(ready, { ready: true, hello })
  const app = new EventEmitter()
  const disconnected = once(app, 'disconnected')
  const dispose = registerConversations(ipc as never, {
    app: app as never,
    onDisconnect: () => app.emit('disconnected'),
    onEffect() {},
    preferences: () => claudePreferences,
    async handleBrowserRpc() { assert.fail('unexpected browser RPC') },
  })
  app.emit('web-contents-created', {}, sender)
  assert.equal(sender.listenerCount('did-start-navigation'), 1)
  const next = async (key: string) => (await once(sender, conversationChannel(key)))[0] as ConversationUpdate
  const attach = (key: string, limit = 8) => {
    const result = next(key)
    ipc.emit(CONVERSATION_ATTACH, { sender }, key, 'chat', limit)
    return result
  }
  const snapshot = await attach('page')
  assert.deepEqual(snapshot.order, ['done', 'orphan'])
  assert.deepEqual(snapshot.changed.map(row => row.status), ['completed', 'interrupted'])
  assert.deepEqual(await attach('dock'), snapshot)
  const control = await attach('control', 0)
  assert.equal(control.active, null)
  assert.deepEqual(control.changed, [])
  ipc.emit(CONVERSATION_DETACH, { sender }, 'page')
  ipc.emit(CONVERSATION_DETACH, { sender }, 'dock')
  assert.deepEqual(await attach('restored'), snapshot)
  ipc.emit(CONVERSATION_DETACH, { sender }, 'restored')
  ipc.emit(CONVERSATION_DETACH, { sender }, 'control')
  daemon.kill()
  await disconnected
  dispose()
  assert.equal(app.listenerCount('web-contents-created'), 0)
  assert.equal(sender.listenerCount('did-start-navigation'), 0)
  assert.equal(ipc.listenerCount(CONVERSATION_ATTACH), 0)
  assert.equal(ipc.listenerCount(CONVERSATION_DETACH), 0)
  assert.equal(sender.listenerCount('destroyed'), 0)
})

test('provider history follows edits, steering, retractions and the final visible segment from the journal', () => {
  const { db, begin, event, finish } = fixture()
  begin('a', 0)
  event('a', 3, 'system.notice', { userMessage: { role: 'user', id: 'steer', parts: [{ type: 'text', text: 'change' }] } })
  event('a', 4, 'message.completed', { itemId: 'a', text: 'hidden' })
  event('a', 5, 'transcript.retracted', { targets: [{ kind: 'message', id: 'a' }] })
  event('a', 6, 'message.delta', { itemId: 'answer', text: 'yes' })
  event('a', 7, 'message.delta', { itemId: 'answer', text: 'yes' })
  begin('b', 1)
  finish('b')
  const beforeEdit = providerHistory(db, 'chat', 1)
  assert.deepEqual(beforeEdit.map(m => m.id), ['user-a', 'steer', 'assistant-a'])
  assert.deepEqual(beforeEdit[2].parts, [{ type: 'text', text: 'yesyes' }])
  assert.deepEqual(providerHistory(db, 'chat').at(-1)?.parts, [{ type: 'text', text: 'AB' }])
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'chat_messages'").get(), undefined)
})

test('a failed turn has the same recovery message on live and restored surfaces', () => {
  const { db, service, sub, active, begin } = fixture()
  begin('fail', 0)
  const cursor = sub()
  const attachments: ConversationStore[] = []
  for (const live of [true, false]) {
    const store = new ConversationStore('chat', (_, receive) => {
      if (live) {
        receive(service.read(cursor, active)!)
        db.prepare("UPDATE turns SET status = 'failed', error = 'Too many images' WHERE id = 'fail'").run()
        active.clear()
      }
      receive(service.read(live ? cursor : sub(), active)!)
      return () => {}
    })
    store.subscribe(() => {})
    assert.deepEqual(store.getSnapshot().lastTurnEnd, { ok: false, message: 'Too many images' })
    attachments.push(store)
  }
  assert.deepEqual(attachments[0].getSnapshot(), attachments[1].getSnapshot())
})

test('large snapshot frames preserve the same turns, cursor and following messages with and without compression', async t => {
  const server = createServer()
  t.after(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const connection = once(server, 'connection')
  const client = createConnection(address.port, '127.0.0.1')
  const [peer] = await connection
  t.after(() => { client.destroy(); peer.destroy() })
  const snapshot: Response = {
    key: 'page', known: [['turn', '1/completed']],
    update: { conversationId: 'chat', order: ['turn'], hasEarlier: false,
      changed: [JSON.stringify({ output: 'saved output\n'.repeat(50000) })] },
  }
  const end = { id: 1, value: 'done' }
  const received: Response[] = []
  const finished = new Promise<void>(resolve => receive<Response>(client, message => {
    received.push(message)
    if (received.length === 3) resolve()
  }))
  send(peer, snapshot)
  const plain = peer.bytesWritten
  send(peer, snapshot, true)
  assert.ok(peer.bytesWritten - plain < plain / 2)
  send(peer, end, true)
  await finished
  assert.deepEqual(received, [snapshot, snapshot, end])
})

test('an updated desktop can replace an idle radiusd and reopen a fresh database', { timeout: 15000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'radius-update-'))
  const path = join(home, 'chat.sqlite')
  const socket = process.platform === 'win32' ? conversationSocketPath() : join(home, 'test.sock')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  for (const build of ['updated', hello.build]) {
    const daemon = fork(new URL('../../src/main/radiusd/radiusd.ts', import.meta.url), [socket, path], {
      execArgv: ['--import', 'tsx'], env: { ...process.env, TSX_TSCONFIG_PATH: 'tsconfig.test.json' },
    })
    t.after(() => { if (daemon.exitCode === null) daemon.kill() })
    const exited = once(daemon, 'exit')
    await once(daemon, 'message')
    if (build !== hello.build) {
      // An overlapping desktop keeps the old service busy. The new client
      // must be able to read until the old one leaves and handoff is safe.
      const owner = createConnection(socket)
      const attached = new Promise<Response>(resolve => receive<Response>(owner, resolve))
      send(owner, hello)
      assert.deepEqual(await attached, { hello: 'accepted', protocol: hello.protocol, build: hello.build, idleHandoff: false })
      const updated = createConnection(socket)
      const messages = new EventEmitter()
      receive<Response>(updated, message => messages.emit('response', message))
      const accepted = once(messages, 'response')
      send(updated, { ...hello, build })
      assert.deepEqual((await accepted)[0], { hello: 'accepted', protocol: hello.protocol, build: hello.build, idleHandoff: true })
      const read = once(messages, 'response')
      send(updated, { op: 'command', method: 'listRecent', args: [10], id: 42 })
      assert.deepEqual((await read)[0], { id: 42, value: [] })
      const idle = once(messages, 'response')
      owner.destroy()
      assert.deepEqual((await idle)[0], { idle: true })
      const closed = once(updated, 'close')
      updated.destroy()
      await closed
    }
    const client = createConnection(socket)
    const reply = new Promise<Response>(resolve => receive<Response>(client, resolve))
    send(client, { ...hello, build })
    assert.deepEqual(await reply, { hello: build === hello.build ? 'accepted' : 'replacing', protocol: hello.protocol, build: hello.build, idleHandoff: build !== hello.build })
    const closed = once(client, 'close')
    client.destroy()
    await closed
    assert.equal(client.listenerCount('readable'), 0)
    if (build === hello.build) daemon.kill()
    else assert.equal((await exited)[0], 0)
  }
})

test('a build handoff drains a racing command and holds the next one for the new server', { timeout: 5000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'handoff-'))
  const previous = process.env.RADIUS_HOME
  process.env.RADIUS_HOME = home
  const dispose = registerConversations(new EventEmitter() as never)
  const calls: number[] = []
  let connections = 0
  const server = createServer(socket => {
    const generation = ++connections
    receive<Request>(socket, message => {
      if (message.op === 'hello') {
        send(socket, { hello: 'accepted', protocol: hello.protocol, build: generation === 1 ? 'old' : hello.build,
          idleHandoff: generation === 1 })
      } else if (message.op === 'command') {
        calls.push(generation)
        if (generation === 1) send(socket, { idle: true })
        send(socket, { id: message.id, value: [{ label: String(generation) }] })
      }
    })
  })
  t.after(() => {
    dispose()
    server.close()
    if (previous === undefined) delete process.env.RADIUS_HOME
    else process.env.RADIUS_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  server.listen(conversationSocketPath())
  await once(server, 'listening')
  assert.equal((await call('listRecent', 1))[0].label, '1')
  assert.equal((await call('listRecent', 2))[0].label, '2')
  assert.deepEqual(calls, [1, 2])
})
