import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import process from 'node:process'
import { URL } from 'node:url'
import test from 'node:test'
import { advanceCursor, receive, send } from '../../../src/main/radiusd/protocol.ts'
import { applyItemPatch, turnRevision } from '../../../src/shared/chat/conversation.ts'
import { packagedChatCycleConfig, packagedHeavyChatConfig } from './packaged-heavy-chat-probe.mjs'
import { verifyPersistedTurns } from './radiusd-replay.mjs'

async function launch(t) {
  const home = await mkdtemp(join(tmpdir(), 'radius-replay-'))
  const socket = join(home, 'd.sock')
  const child = fork(new URL('./radiusd-replay-child.mjs', import.meta.url),
    [socket, join(home, 'state', 'agent-chat.sqlite'), resolve(import.meta.dirname, '../../../out/main')],
    { env: { ...process.env, RADIUS_HOME: home }, execArgv: [] })
  const clients = []
  const connect = async () => {
    const client = createConnection(socket)
    clients.push(client)
    await once(client, 'connect')
    return client
  }
  const exited = once(child, 'exit')
  t.after(async () => {
    for (const client of clients) client.destroy()
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await exited
    await rm(home, { recursive: true, force: true })
  })
  const response = async () => {
    const [msg] = await Promise.race([once(child, 'message'), exited])
    assert.ok(msg && typeof msg === 'object', 'daemon exited: ' + msg)
    assert.ok(!msg.error, msg.error)
    return msg
  }
  const { ready, hello } = await response()
  assert.ok(ready)
  assert.equal(hello.op, 'hello')
  let id = 0
  async function call(action, arg) {
    child.send({ id: ++id, action, arg })
    const msg = await response()
    assert.equal(msg.id, id)
    return msg.value
  }
  return { call, connect, hello, child, database: join(home, 'state', 'agent-chat.sqlite') }
}

// The writer can coalesce multiple ticks per transaction. Check the exact
// delivered prefix at its journal sequence, not a particular frame cadence.
function checkPrefix(turn, index, ticks) {
  const offset = turn.seq - 2 // turn.started and tool.started
  const end = ticks + Math.ceil(ticks / 64) + 4
  assert.ok(Number.isSafeInteger(turn.seq) && offset >= 0 && turn.seq <= end)
  if (turn.status === 'completed') assert.equal(turn.seq, end)
  const count = Math.min(ticks, Math.floor(offset / 65) * 64 + offset % 65)
  const expected = { assistant: '', tool: '' }
  for (let i = 1; i <= count; i++) {
    expected[i % 4 ? 'assistant' : 'tool'] += ` H${index}Tick${i}End ` + 's'.repeat(240)
  }
  const items = turn.runs.flatMap(run => run.items)
    .flatMap(item => item.kind === 'interleaved-explore' ? item.items : [item])
  const assistant = items.filter(item => item.kind === 'assistant').map(item => item.text).join('')
  const tool = items.filter(item => item.kind === 'tool').map(item => item.payload?.streamingOutput ?? '').join('')
  for (const [kind, text] of Object.entries({ assistant, tool })) {
    assert.ok(text === expected[kind], `${kind} mismatch at ${turn.id} seq ${turn.seq}: got ${text.length}, expected ${expected[kind].length}`)
  }
}

test('prefix checks reject a duplicate tool chunk, a stale answer and a premature terminal', () => {
  const delta = i => ` H0Tick${i}End ` + 's'.repeat(240)
  const assistant = { kind: 'assistant', text: delta(1) + delta(2) + delta(3) }
  const tool = { kind: 'tool', payload: { streamingOutput: delta(4) } }
  const turn = { id: 'check', status: 'running', seq: 6, runs: [{ items: [assistant, tool] }] }
  checkPrefix(turn, 0, 120)
  assert.throws(() => checkPrefix({ ...turn, status: 'completed' }, 0, 120), assert.AssertionError)
  tool.payload.streamingOutput += delta(4)
  assert.throws(() => checkPrefix(turn, 0, 120), /tool mismatch/)
  tool.payload.streamingOutput = delta(4)
  assistant.text = delta(1) + delta(2) + delta(2)
  assert.throws(() => checkPrefix(turn, 0, 120), /assistant mismatch/)
})

test('close-cycle producer rejects skips, shortened clocks, duplicate starts and unverified release', async t => {
  const { call, child } = await launch(t)
  const first = packagedChatCycleConfig(0)
  await assert.rejects(call('init', packagedChatCycleConfig(1)), /AssertionError/)
  await assert.rejects(call('init', { ...first, durationSeconds: 1 }), /AssertionError/)
  assert.equal((await call('init', first)).pid, child.pid)
  await assert.rejects(call('releaseCycle', 0), /AssertionError/)
  await assert.rejects(call('verifyClosedCycles'), /AssertionError/)
  await assert.rejects(call('init', first), /AssertionError/)
  assert.equal((await call('state')).count, 0)
  await call('cleanup')
})

test('compiled radiusd delivers a real live socket frame and exact durable replay', { timeout: 60000 }, async t => {
  const { call, connect, hello, child, database } = await launch(t)
  const base = packagedHeavyChatConfig(true, true)
  const durationSeconds = process.env.RADIUS_REPLAY_LONG_SAMPLE === '1' ? 10 : 2
  const config = { ...base, durationSeconds }
  const ticks = durationSeconds * config.hz
  const names = base.conversationIds
  const limit = process.env.RADIUS_REPLAY_LARGE_WINDOW === '1' ? 512 : 8
  const history = new Map(names.map(name => [name, Array.from({ length: limit }, (_, i) =>
    [name + '-history-' + (625 - limit + i), '3/completed'])]))
  assert.equal((await call('init', config)).pid, child.pid)
  for (const name of names) assert.equal(await call('seed', name), 625)
  const client = await connect()
  const active = new Set(), finished = new Set(), opened = new Set()
  const previous = new Map()
  const traffic = { history: 0, liveFull: 0, terminal: 0, patches: 0 }
  const itemBytes = {}
  const liveHashes = new Map(names.map(name => [name, createHash('sha256')]))
  const itemPatches = process.env.RADIUS_REPLAY_FULL_ROWS !== '1'
  let bytes = 0, frames = 0, patches = 0
  const done = Promise.withResolvers()
  const initial = Promise.withResolvers()
  receive(client, msg => {
    if (msg.hello) {
      assert.equal(msg.hello, 'accepted')
      assert.equal(msg.build, hello.build)
      send(client, { op: 'command', method: 'readConversationJournal', args: [names[0], null, 1], id: 1 })
      return
    }
    if (msg.error) throw Error(msg.error)
    if (msg.id === 1) {
      for (const name of names) send(client, { op: 'attach', key: name, id: name, limit, known: [], itemPatches })
      return
    }
    const name = msg.key
    assert.ok(names.includes(name))
    assert.equal(msg.update.conversationId, name)
    assert.equal(msg.update.hasEarlier, true)
    assert.deepEqual(msg.update.order, msg.known.map(([id]) => id))
    frames++
    const rows = msg.update.changed.map(row => {
      bytes += Buffer.byteLength(row)
      const turn = JSON.parse(row)
      const bucket = !opened.has(name) ? 'history' : turn.status === 'running' ? 'liveFull' : 'terminal'
      traffic[bucket] += Buffer.byteLength(row)
      return turn
    })
    if (!opened.has(name)) {
      assert.equal(rows.length, limit)
      assert.deepEqual(msg.known, history.get(name))
      assert.deepEqual(rows.map(row => [row.id, turnRevision(row)]), msg.known)
      assert.equal(rows[0].messages[0].parts[0].text, 'Question ' + (625 - limit))
      assert.equal(rows[limit - 1].id, name + '-history-624')
      opened.add(name)
      if (opened.size === names.length) initial.resolve()
      return
    }
    for (const row of msg.update.itemPatches ?? []) {
      bytes += Buffer.byteLength(row)
      traffic.patches += Buffer.byteLength(row)
      patches++
      const patch = JSON.parse(row)
      for (const [, item, prefix] of patch.items) {
        const kind = item.kind + (prefix ? ':suffix' : ':full')
        itemBytes[kind] = (itemBytes[kind] ?? 0) + Buffer.byteLength(JSON.stringify(item))
      }
      const restored = applyItemPatch(previous.get(name), patch)
      assert.ok(restored)
      rows.push(restored)
    }
    const live = rows.find(row => row.id === name + '-live')
    if (!live) return
    assert.deepEqual(msg.known, [...history.get(name).slice(1), [live.id, turnRevision(live)]])
    assert.equal(rows.length, 1, 'ordinary updates must not retransmit settled history')
    checkPrefix(live, names.indexOf(name), ticks)
    assert.ok(live.seq >= (previous.get(name)?.seq ?? 0))
    liveHashes.get(name).update(JSON.stringify(live, (_key, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value) + '\n')
    previous.set(name, live)
    assert.notEqual(live.status, 'interrupted')
    if (live.status === 'running') {
      assert.equal(msg.update.active.turnId, live.id)
      active.add(name)
    } else {
      assert.equal(live.status, 'completed')
      assert.equal(msg.update.active, null)
      assert.ok(JSON.stringify(live.runs).includes('H' + names.indexOf(name) + 'Tick' + (ticks - 1) + 'End'))
      finished.add(name)
      if (finished.size === names.length) done.resolve()
    }
  })
  // This bounded read initializes the execution module before publication.
  send(client, hello)
  await initial.promise
  for (const name of names) assert.equal(await call('attach', name), name + '-live')
  const before = await call('metrics')
  await call('start')
  await done.promise
  const after = await call('metrics')
  assert.equal(active.size, 8)
  assert.equal(patches > 0, itemPatches)
  const verified = await call('verify')
  assert.equal(verified.verificationSource, 'independent-read-only-sqlite')
  assert.deepEqual(verified.turns.map(turn => turn.conversationId), names)
  assert.deepEqual(verifyPersistedTurns(database, verified.turns), verified.turns)
  const first = verified.turns[0]
  assert.throws(() => verifyPersistedTurns(database, [{ ...first, sha256: '0'.repeat(64) }]), /Persisted output differs/)
  assert.throws(() => verifyPersistedTurns(database, [{ ...first, events: first.events - 1 }]), /Persisted output differs/)
  assert.throws(() => verifyPersistedTurns(database, [{ ...first, conversationId: names[1] }]), /Persisted output differs/)
  assert.deepEqual(await call('verifyHistory', names[0]),
    Array.from({ length:625 }, (_,i)=>names[0]+'-history-'+i))
  await assert.rejects(call('verifyHistory', 'heavy-fixture-999'), /Foreign conversation/)
  for (const turn of verified.turns) {
    assert.equal(turn.events, ticks + Math.ceil(ticks / 64) + 4)
    assert.match(turn.sha256, /^[0-9a-f]{64}$/)
  }
  t.diagnostic(JSON.stringify({ scope: 'compiled-daemon-socket-only', durationSeconds, history: 5000, limit, active: active.size,
    liveHashes: names.map(name => liveHashes.get(name).digest('hex')),
    completed: finished.size, frames, patches, traffic, itemBytes, changedRowBytes: bytes, before, after, verified: verified.turns }))
  await call('cleanup')
})

test('queue snapshots are reused only by opted-in subscribers and reset on fresh attach and clear', { timeout: 15000 }, async t => {
  const { call, connect, hello } = await launch(t)
  const id = 'heavy-fixture-0'
  await call('init', { conversationIds: [id], historyTurnsPerConversation: 12, hz: 60, durationSeconds: 1 })
  await call('seed', id)
  const client = await connect()
  const ready = Promise.withResolvers(), initial = Promise.withResolvers()
  const finished = Promise.withResolvers(), cleared = Promise.withResolvers()
  const seen = new Set(), ended = new Set(), empty = new Set()
  const count = { reuse: 0, legacy: 0, compact: 0 }
  const cursors = new Map()
  const attach = key => send(client, { op: 'attach', key, id, limit: 8, itemPatches: true,
    ...(key === 'legacy' ? {} : { queueDeltas: true, tailRevisions: true }) })
  receive(client, msg => {
    if (msg.hello) return assert.equal(msg.hello, 'accepted')
    if (msg.error) throw Error(msg.error)
    if (msg.id === 1) return ready.resolve()
    const { key } = msg
    if (!seen.has(key) || key === 'legacy' || !msg.update.active) assert.ok('known' in msg)
    if ('tailRevision' in msg) {
      assert.equal(msg.known, undefined)
      assert.deepEqual(msg.update.order, [])
      count.compact++
    }
    const cursor = cursors.get(key) ?? { known: [] }
    cursors.set(key, cursor)
    const update = advanceCursor(cursor, msg)
    // attach reserves the live row before start emits its first journal event.
    // It takes a window slot but isn't publishable until it has a sequence.
    const expected = Array.from({ length: 7 }, (_, i) => id + '-history-' + (5 + i))
    if (seen.has(key) || key === 'reattached') expected.push(id + '-live')
    assert.deepEqual(update.order, expected)
    assert.deepEqual(update.order, cursor.known.map(([turn]) => turn))
    for (const encoded of [...update.changed, ...(update.itemPatches ?? [])]) {
      const row = JSON.parse(encoded)
      const turn = row.turn ?? row
      assert.equal(new Map(cursor.known).get(turn.id), turnRevision(turn))
    }
    assert.equal(update.conversationId, id)
    if (!seen.has(key)) {
      assert.equal(update.queued[0].html, '<p>Next</p>')
      assert.equal(update.queueUnchanged, undefined)
      seen.add(key)
      if (seen.size === 2) initial.resolve()
    } else if (update.active) {
      if (key === 'legacy') {
        assert.equal(update.queued[0].id, 'follow')
        assert.equal(update.queueUnchanged, undefined)
        count.legacy++
      } else {
        assert.equal(update.queueUnchanged, true)
        assert.equal(update.queued, undefined)
        if (++count.reuse === 1) attach('reattached')
      }
    } else if (update.queued?.length === 0) {
      assert(ended.has(key))
      empty.add(key)
      if (empty.size === 3) cleared.resolve()
    } else {
      assert.equal(update.queued[0].id, 'follow')
      ended.add(key)
      if (ended.size === 3) finished.resolve()
    }
  })
  send(client, hello)
  send(client, { op: 'command', method: 'readConversationJournal', args: [id, null, 1], id: 1 })
  await ready.promise
  await call('attach', id)
  assert.equal(await call('queueFixture', 'add'), 1)
  attach('opted')
  attach('legacy')
  await initial.promise
  await call('start')
  await finished.promise
  assert(count.reuse > 1 && count.legacy > 1)
  assert(count.compact > 1)
  assert.equal(await call('queueFixture', 'clear'), 0)
  await cleared.promise
  t.diagnostic(JSON.stringify(count))
  await call('verify')
  await call('cleanup')
})

async function stalledSocket(t, zstd) {
  const { call, connect, hello } = await launch(t)
  const [a, b] = packagedHeavyChatConfig(true, true).conversationIds
  await call('init', { conversationIds: [a, b], historyTurnsPerConversation: 625, socketPressureHistory: true, hz: 60, durationSeconds: 1 })
  for (const id of [a, b]) assert.equal(await call('seed', id), 625)
  const fast = await connect()
  const slow = await connect()
  const initialized = Promise.withResolvers()
  const observed = Promise.withResolvers()
  receive(fast, msg => {
    if (msg.hello) assert.equal(msg.hello, 'accepted')
    else if (msg.id === 1) {
      assert.ok(!msg.error)
      initialized.resolve()
    } else {
      assert.equal(msg.key, 'reused')
      assert.equal(msg.update.conversationId, a)
      if (msg.update.changed.some(row => JSON.parse(row).status === 'completed' && JSON.parse(row).id === a + '-live')) {
        observed.resolve()
      }
    }
  })
  send(fast, hello)
  send(fast, { op: 'command', method: 'readConversationJournal', args: [a, null, 1], id: 1 })
  await initialized.promise
  const attach = (socket, key, id, limit = 8) => send(socket, { op: 'attach', key, id, limit })
  attach(fast, 'reused', a)
  // Leave the second connection unread through the terminal commits. Its
  // initial 625-turn response is larger than the local socket buffers.
  send(slow, { ...hello, zstd })
  attach(slow, 'bulk', a, 625)
  attach(slow, 'removed', a)
  send(slow, { op: 'detach', key: 'removed' })
  attach(slow, 'reused', a)
  attach(slow, 'reused', b)
  for (const id of [a, b]) await call('attach', id)
  await call('start')
  await observed.promise
  const verified = await call('verify')
  assert.equal(verified.turns.length, 2)
  const drained = Promise.withResolvers()
  const complete = new Set()
  let bulk = false
  // Peek past the hello only after the other desktop reached completion.
  // Put the bytes back so the production receiver still decodes every frame.
  const header = slow.read(4)
  assert.ok(header)
  const greetingAndSize = slow.read(header.readUInt32BE(0) + 4)
  assert.ok(greetingAndSize)
  const size = greetingAndSize.readUInt32BE(greetingAndSize.length - 4)
  assert.equal(Boolean(size >>> 31), zstd)
  assert.ok((size & 0x7fffffff) > 1024 * 1024, 'bulk snapshot must exceed the socket buffer')
  t.diagnostic(JSON.stringify({ zstd, wireBytes: size & 0x7fffffff }))
  slow.unshift(Buffer.concat([header, greetingAndSize]))
  receive(slow, msg => {
    if (msg.hello) return
    assert.ok(['bulk', 'reused'].includes(msg.key))
    const id = msg.key === 'bulk' ? a : b
    assert.equal(msg.update.conversationId, id)
    if (msg.key === 'bulk' && !bulk) {
      assert.equal(msg.update.order.length, 625)
      bulk = true
    }
    for (const raw of msg.update.changed) {
      const row = JSON.parse(raw)
      if (row.id === id + '-live' && row.status === 'completed') complete.add(id)
    }
    if (complete.size === 2) drained.resolve()
  })
  await drained.promise
  assert.ok(bulk)
  await call('cleanup')
}

for (const zstd of [false, true]) {
  test(`a stalled socket drains only current keys and cannot delay a second desktop (zstd=${zstd})`,
    { timeout: 30000 }, t => stalledSocket(t, zstd))
}
