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
import { receive, send } from '../../../src/main/radiusd/protocol.ts'
import { applyItemPatch } from '../../../src/shared/chat/conversation.ts'
import { packagedHeavyChatConfig } from './packaged-heavy-chat-probe.mjs'

test('compiled radiusd delivers a real live socket frame and exact durable replay', { timeout: 60000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'radius-replay-'))
  const socket = join(home, 'd.sock')
  const child = fork(new URL('./radiusd-replay-child.mjs', import.meta.url),
    [socket, join(home, 'state', 'agent-chat.sqlite'), resolve(import.meta.dirname, '../../../out/main')],
    { env: { ...process.env, RADIUS_HOME: home }, execArgv: [] })
  let client
  const exited = once(child, 'exit')
  t.after(async () => {
    client?.destroy()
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
  const base = packagedHeavyChatConfig(true, true)
  const durationSeconds = process.env.RADIUS_REPLAY_LONG_SAMPLE === '1' ? 10 : 2
  const config = { ...base, durationSeconds }
  const ticks = durationSeconds * config.hz
  const names = base.conversationIds
  assert.equal((await call('init', config)).pid, child.pid)
  for (const name of names) assert.equal(await call('seed', name), 625)
  client = createConnection(socket)
  await once(client, 'connect')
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
      for (const name of names) send(client, { op: 'attach', key: name, id: name, limit: 8, known: [], itemPatches })
      return
    }
    const name = msg.key
    assert.ok(names.includes(name))
    assert.equal(msg.update.conversationId, name)
    frames++
    const rows = msg.update.changed.map(row => {
      bytes += Buffer.byteLength(row)
      const turn = JSON.parse(row)
      const bucket = !opened.has(name) ? 'history' : turn.status === 'running' ? 'liveFull' : 'terminal'
      traffic[bucket] += Buffer.byteLength(row)
      return turn
    })
    if (!opened.has(name)) {
      assert.equal(rows.length, 8)
      assert.equal(rows[0].messages[0].parts[0].text, 'Question 617')
      assert.equal(rows[7].id, name + '-history-624')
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
  assert.deepEqual(await call('verifyHistory', names[0]),
    Array.from({ length:625 }, (_,i)=>names[0]+'-history-'+i))
  await assert.rejects(call('verifyHistory', 'heavy-fixture-999'), /Foreign conversation/)
  for (const turn of verified.turns) {
    assert.equal(turn.events, ticks + Math.ceil(ticks / 64) + 4)
    assert.match(turn.sha256, /^[0-9a-f]{64}$/)
  }
  t.diagnostic(JSON.stringify({ scope: 'compiled-daemon-socket-only', durationSeconds, history: 5000, active: active.size,
    liveHashes: names.map(name => liveHashes.get(name).digest('hex')),
    completed: finished.size, frames, patches, traffic, itemBytes, changedRowBytes: bytes, before, after, verified: verified.turns }))
  await call('cleanup')
})
