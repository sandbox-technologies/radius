import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import process from 'node:process'
import { clearTimeout, setTimeout } from 'node:timers'
import { URL } from 'node:url'
import { fork } from 'node:child_process'
import { createConnection } from 'node:net'
import { createHash } from 'node:crypto'
import { receive, send } from '../../src/main/radiusd/protocol.ts'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

// Exercises production chunks without loading Electron or any real profile.
test('built radiusd restores committed history after restart and lets the desktop release a DB lock', { timeout: 30000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-chat-storage-'))
  const database = join(dir, 'state', 'agent-chat.sqlite')
  let daemon, socket, generation = 0
  async function stop() {
    socket?.destroy()
    if (daemon && daemon.exitCode === null && daemon.signalCode === null) {
      const exited = once(daemon, 'exit')
      daemon.kill()
      await exited
    }
  }
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true }) })
  async function start() {
    const path = join(dir, 'd' + ++generation + '.sock')
    daemon = fork(new URL('../../out/main/radiusd.js', import.meta.url), [path, database], {
      env: { ...process.env, RADIUS_HOME: dir }, execArgv: [],
    })
    const [ready] = await Promise.race([once(daemon, 'message'), once(daemon, 'exit')])
    assert.equal(ready.ready, true)
    assert.equal(ready.hello.op, 'hello')
    socket = createConnection(path)
    await once(socket, 'connect')
    let id = 0
    const pending = new Map()
    const connected = Promise.withResolvers()
    receive(socket, reply => {
      if (reply.hello) {
        if (reply.hello === 'accepted' && reply.build === ready.hello.build) connected.resolve()
        else connected.reject(Error('Mismatched daemon build'))
        return
      }
      const request = pending.get(reply.id)
      if (!request) return
      pending.delete(reply.id)
      clearTimeout(request.timer)
      if (reply.error) request.reject(Error(reply.error))
      else request.resolve(reply.value)
    })
    socket.on('close', () => {
      for (const request of pending.values()) { clearTimeout(request.timer); request.reject(Error('Daemon socket closed')) }
      pending.clear()
    })
    send(socket, ready.hello)
    await connected.promise
    return (method, ...args) => new Promise((resolve, reject) => {
      const next = ++id
      const timer = setTimeout(() => reject(Error('Daemon request timed out: ' + method)), 15000)
      pending.set(next, { resolve, reject, timer })
      send(socket, { op: 'command', id: next, method, args })
    })
  }
  let call = await start()
  assert.deepEqual(await call('listRecent', 45), [])
  const identity = { scopeId: 'no-project:profile:chat', sessionId: 'worker-chat', persistenceRootPath: 'worker-chat' }
  const entry = { ...identity, conversationId: 'worker-chat', label: 'Worker persistence',
    createdAt: 1, updatedAt: 2, lastUsedAt: 2, workspaceKind: 'no-project', profileId: 'profile' }
  const messages = [{ id: 'user-one', role: 'user', parts: [{ type: 'text', text: 'durable worker input' }] }]
  await call('upsertConversations', { conversations: [entry] })
  const snapshotEntries = Array.from({ length: 500 }, (_, i) => ({ ...entry,
    conversationId: `snapshot-${i}`, sessionId: `snapshot-${i}`, label: `Snapshot ${i}` }))
  await call('upsertConversations', { conversations: [...snapshotEntries,
    { ...entry, conversationId: 'foreign-snapshot', profileId: 'other' }] })
  const snapshotRequest = { profileId: 'profile', conversationIds: [
    ...snapshotEntries.map(e => e.conversationId), 'foreign-snapshot', 'missing-snapshot',
  ] }
  assert.deepEqual((await call('lookupConversations', snapshotRequest)).map(e => e.label), snapshotEntries.map(e => e.label))
  await call('upsertConversations', { conversations: [{ ...snapshotEntries[0], label: 'Newer durable name' }] })
  await call('upsertConversations', { conversations: [snapshotEntries[0]], cachedMetadata: true, cachedMetadataProfileId: 'profile', backfillRuntime: true })
  assert.equal((await call('lookupConversation', 'snapshot-0')).label, 'Newer durable name')
  await assert.rejects(call('upsertConversations', { conversations: [{ ...entry, conversationId: 'deleted-checkpoint' }],
    cachedMetadata: true, cachedMetadataProfileId: 'profile', backfillRuntime: true }), /ownership changed/)
  assert.equal(await call('lookupConversation', 'deleted-checkpoint'), null)
  await assert.rejects(call('lookupConversations', { ...snapshotRequest, conversationIds: Array(4097).fill('too-many') }), /Invalid conversation snapshot/)
  const seed = new DatabaseSync(database)
  const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 24)
  try {
    seed.prepare('INSERT INTO chat_sessions(scope_hash,session_hash,scope_id,session_id,persistence_root_path,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(hash(identity.persistenceRootPath), hash(identity.sessionId), identity.scopeId, identity.sessionId, identity.persistenceRootPath, 1, 2)
    seed.prepare("INSERT INTO turns (id,conversation_id,request_id,status,model,created_at,active_turn_index) VALUES ('seed','worker-chat','seed','completed','fixture',1,0)").run()
    seed.prepare("INSERT INTO events VALUES ('seed',1,'seed:1','turn.started',1,?)")
      .run(JSON.stringify({ kind: 'turn.started', payload: { userMessage: messages[0] } }))
  } finally { seed.close() }
  messages[0].metadata = { activeTurnIndex: 0, turnId: 'seed' }
  const save = call('upsertConversations', { conversations: [{ ...entry, updatedAt: 20, lastUsedAt: 20, lastMessageAt: 20 }] })
  const loaded = call('loadHistory', identity)
  await save
  assert.deepEqual((await loaded).messages, messages)
  assert.equal((await call('lookupConversation', 'worker-chat')).label, entry.label)
  await assert.rejects(call('saveVisualization', { conversationId: 'worker-chat', artifactId: 'a'.repeat(64) }), /does not belong/)
  assert.equal((await call('listRecent', 45))[0].conversationId, 'worker-chat')

  const attachment = { kind: 'link', key: 'https://example.org/', target: 'https://example.org/', label: 'Reference', createdAt: 1 }
  const inspectorState = {
    attachments: [attachment], preferences: { primary: null, dismissed: ['ignored-pr'] },
    syncedThread: 'native-thread', owedRemovals: [],
  }
  await call('saveInspectorSnapshot', 'worker-chat', [attachment], inspectorState.syncedThread)
  await call('setInspectorPreferences', 'worker-chat', null, inspectorState.preferences.dismissed)
  assert.deepEqual(await call('readInspectorState', 'worker-chat'), inspectorState)

  const file = { kind: 'file', key: join(dir, 'logo.svg'), target: join(dir, 'logo.svg'), label: 'Logo', createdAt: 2 }
  await call('saveInspectorSnapshot', 'outputs', [file], null)
  const { changedFolders: [folder] } = await call('readInspectorChanges', 'outputs', { folders: [], files: [] })
  assert.equal(folder.path, dir)
  assert.deepEqual(folder.files, [])
  const { changedFolders: [opened] } = await call('readInspectorChanges', 'outputs', { folders: [dir], files: [] })
  assert.equal(opened.files[0].path, file.target)

  const db = new DatabaseSync(join(dir, 'state', 'agent-chat.sqlite'))
  const visualization = { conversationId: 'worker-chat', sourceId: 'completed-run', path: join(dir, 'fragment.html') }
  try {
    const turn = db.prepare('INSERT INTO turns (id, conversation_id, request_id, status, model, created_at, remote_host) VALUES (?, ?, ?, ?, ?, ?, ?)')
    const tool = db.prepare('INSERT INTO events (turn_id, seq, event_id, kind, created_at, payload_json) VALUES (?, 1, ?, ?, ?, ?)')
    for (const [id, chat, host, cwd, at] of [
      ['local', 'worker-chat', null, '/feature/src', 1], ['later', 'worker-chat', null, '/main', 2],
      ['away', 'worker-chat', 'other-mac', '/remote', 3], ['other', 'another-chat', null, '/other', 4],
    ]) {
      turn.run(id, chat, id, 'completed', 'fixture', at, host)
      tool.run(id, id, 'tool.started', at, JSON.stringify({ payload: { toolName: 'CodexCommandExec', args: { cwd } } }))
    }
    assert.deepEqual(await call('inspectorWorkDirectories', 'worker-chat'), ['/main', '/feature/src'])

    // An older chat may have only its patch event, with no indexed edit or command cwd.
    const editTurn = 'nested-edit'
    const editChat = 'edit-only-chat'
    turn.run(editTurn, editChat, editTurn, 'completed', 'fixture', 5, null)
    const patchEvent = {
      protocol: 'radius.agent.event', version: 1, kind: 'file.patch.updated',
      turnId: editTurn, conversationId: editChat, eventId: 'edit:1', seq: 1, createdAt: 5,
      source: 'pi', runId: 'edit-run', payload: {
        projectPath: dir, toolId: 'patch',
        file: { path: 'worktree/src/file.ts', kind: 'modify', patch: '@@ -1 +1 @@\n-old\n+new' },
      },
    }
    tool.run(editTurn, patchEvent.eventId, patchEvent.kind, patchEvent.createdAt, JSON.stringify(patchEvent))
    db.prepare('UPDATE turns SET file_index_current = 0 WHERE id = ?').run(editTurn)
    assert.deepEqual(await call('inspectorWorkDirectories', editChat), [join(dir, 'worktree', 'src')])
    assert.equal(db.prepare('SELECT file_index_current FROM turns WHERE id = ?').get(editTurn).file_index_current, 1)
    db.prepare('INSERT INTO chat_visualizations (id, conversation_id, source_id, path, html, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('b'.repeat(64), visualization.conversationId, visualization.sourceId, visualization.path, '<button>Saved artifact</button>', 1)
    assert.equal((await call('loadVisualization', visualization)).html, '<button>Saved artifact</button>')
    await call('saveVisualization', { conversationId: 'worker-chat', artifactId: 'b'.repeat(64), designState: { note: 'retained' } })
    await assert.rejects(call('saveVisualization', { conversationId: 'other', artifactId: 'b'.repeat(64) }), /does not belong/)
    db.exec('BEGIN IMMEDIATE')
    let parentTimerRan = false
    const release = setTimeout(() => { parentTimerRan = true; db.exec('COMMIT') }, 100)
    try { await call('upsertConversations', { conversations: [{ ...entry, label: 'Saved after lock', updatedAt: 21 }] }) }
    finally { clearTimeout(release) }
    assert.equal(parentTimerRan, true, 'Main event loop must release the lock while daemon SQLite is waiting')
  } finally { db.close() }
  await stop()
  call = await start()
  assert.equal((await call('lookupConversations', snapshotRequest)).length, 500)
  assert.equal((await call('lookupConversation', 'worker-chat')).label, 'Saved after lock')
  assert.deepEqual((await call('loadHistory', identity)).messages, messages)
  assert.deepEqual((await call('loadVisualization', visualization)).designState, { note: 'retained' })
  assert.deepEqual(await call('readInspectorState', 'worker-chat'), inspectorState)
  await call('deleteInspectorAttachments', 'worker-chat')
  assert.deepEqual(await call('readInspectorState', 'worker-chat'), {
    attachments: [], preferences: { primary: null, dismissed: [] }, syncedThread: null, owedRemovals: [],
  })
  await stop()
})
