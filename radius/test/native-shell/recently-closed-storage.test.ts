import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Worker } from 'node:worker_threads'
import { createUndoLedgerStorage } from '../../src/main/features/tabs/recently-closed-storage-service'
import { createUndoLedgerClient } from '../../src/main/features/tabs/recently-closed-storage-client'
import type { UndoLedgerRecord, UndoLedgerRequest } from '../../src/main/features/tabs/recently-closed-storage-contracts'

const capture = '{"schemaVersion":1,"window":{"tabs":[],"groups":[]}}'
const tab = (id: string, closedAt = 1): Extract<UndoLedgerRecord, { type: 'tab' }> => ({ type: 'tab',
  entry: { id, closedAt, url: 'https://undo.test/' + id, title: id, nativeSessionJSON: capture } })
const file = (profile: string) => join(profile, 'browser-shell', 'recently-closed-tabs.json')

test('a closed window survives ledger restart with the active tab and opener intact', t => {
  const root = mkdtempSync(join(tmpdir(), 'radius-undo-window-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const entry = {
    id: 'closed-window', closedAt: 3,
    window: {
      id: 'window-1', updatedAt: 2, activeTabId: 'child', groups: [],
      tabs: [
        { id: 'parent', url: 'https://undo.test/parent', pinned: true },
        { id: 'child', url: 'https://undo.test/child', openerTabId: 'parent' },
      ],
    },
  }
  createUndoLedgerStorage().record(root, [{ type: 'window', entry }])
  const reopened = createUndoLedgerStorage()
  assert.deepEqual(reopened.list(root).windows, [entry])
  const target = reopened.lookup(root)
  assert.ok(target?.type === 'window')
  assert.deepEqual(target.entry, entry)
  reopened.remove(root, { type: 'window', id: entry.id })
  assert.equal(createUndoLedgerStorage().lookup(root), null)
})

test('one atomic batch preserves native captures, timestamp ties, profile isolation and restart compatibility', t => {
  const root = mkdtempSync(join(tmpdir(), 'radius-undo-ledger-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const profile = join(root, 'one'), other = join(root, 'two'), storage = createUndoLedgerStorage()
  assert.deepEqual(storage.list(profile), { version: 1, tabs: [], tabGroups: [], windows: [] })
  assert.equal(existsSync(file(profile)), false, 'Read-only discovery must not create profile files')
  storage.record(profile, [tab('first'), tab('second')])
  storage.record(other, [tab('other')])
  assert.deepEqual(storage.list(profile).tabs.map(entry => entry.id), ['second', 'first'])
  assert.equal(storage.lookup(profile)?.id, 'second')
  assert.equal(storage.lookup(other)?.id, 'other')
  const entry = storage.lookup(profile, { id: 'first', type: 'tab' })
  assert.ok(entry?.type === 'tab')
  assert.equal(entry.entry.nativeSessionJSON, capture)
  assert.equal('nativeSessionJSON' in storage.list(profile).tabs[0], false)
  assert.equal(createUndoLedgerStorage().lookup(profile)?.id, 'second')
  assert.equal(JSON.parse(readFileSync(file(profile), 'utf8')).tabs[0].nativeSessionJSON, capture)
})

test('group summaries omit nested native payloads while targeted undo keeps the complete capture', t => {
  const root = mkdtempSync(join(tmpdir(), 'radius-undo-group-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const storage = createUndoLedgerStorage()
  storage.record(root, [{ type: 'tabGroup', entry: { id: 'closed-group', groupId: 'native-group', title: 'Research',
    closedAt: 2, nativeSessionJSON: capture, tabs: [tab('child').entry] } }])
  const summary = storage.list(root).tabGroups[0]
  assert.equal('nativeSessionJSON' in summary, false)
  assert.equal('nativeSessionJSON' in summary.tabs[0], false)
  const target = storage.lookup(root)
  assert.ok(target?.type === 'tabGroup')
  assert.equal(target.entry.nativeSessionJSON, capture)
  storage.remove(root, { id: 'closed-group', type: 'tabGroup' })
  assert.equal(storage.lookup(root), null)
})

test('invalid batches cannot partially mutate; corrupt ledgers are preserved until an explicit clear', t => {
  const root = mkdtempSync(join(tmpdir(), 'radius-undo-invalid-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const storage = createUndoLedgerStorage()
  storage.record(root, [tab('kept')])
  const before = readFileSync(file(root), 'utf8')
  assert.throws(() => storage.record(root, [tab('new'), tab('new')]), /duplicate/)
  assert.throws(() => storage.record(root, [tab('new'), { type: 'tab', entry: {} } as UndoLedgerRecord]), /Invalid/)
  assert.equal(readFileSync(file(root), 'utf8'), before)
  writeFileSync(file(root), '{broken')
  assert.throws(() => storage.record(root, [tab('new')]))
  assert.equal(readFileSync(file(root), 'utf8'), '{broken')
  storage.clear(root)
  assert.equal(storage.lookup(root), null)
  assert.throws(() => storage.list('relative-profile'), /persistent Session/)
  assert.throws(() => storage.remove(root, { id: '', type: 'tab' }), /Invalid/)
})

test('recording retains the newest 100 tabs and typed removal cannot consume another entry type', t => {
  const root = mkdtempSync(join(tmpdir(), 'radius-undo-retention-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const storage = createUndoLedgerStorage()
  storage.record(root, Array.from({ length: 120 }, (_, index) => tab(String(index), index)))
  assert.equal(storage.list(root).tabs.length, 100)
  assert.deepEqual(storage.list(root, { maxEntries: 2 }).tabs.map(entry => entry.id), ['119', '118'])
  storage.remove(root, { id: '119', type: 'window' })
  assert.equal(storage.lookup(root)?.id, '119')
  storage.remove(root, { id: '119', type: 'tab' })
  assert.equal(storage.lookup(root)?.id, '118')
})

test('filesystem errors do not fall back to a blank ledger or destroy an existing path', t => {
  const root = mkdtempSync(join(tmpdir(), 'radius-undo-io-failure-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(file(root), { recursive: true })
  const storage = createUndoLedgerStorage()
  assert.throws(() => storage.list(root))
  assert.throws(() => storage.record(root, [tab('new')]))
  assert.throws(() => storage.clear(root))
  assert.equal(existsSync(file(root)), true)
})

function clientFixture(timeout?: number) {
  const events = new EventEmitter(), requests: UndoLedgerRequest[] = []
  let spawns = 0, terminations = 0
  const worker = Object.assign(events, { postMessage(request: UndoLedgerRequest) { requests.push(request) },
    async terminate() { terminations++; return 0 } }) as unknown as Worker
  return { ...createUndoLedgerClient(() => { spawns++; return worker }, timeout), events, requests,
    spawns: () => spawns, terminations: () => terminations,
    reply(index: number, value?: unknown) { events.emit('message', { id: requests[index].id, ok: true, value }) } }
}

test('unused undo storage does not start a worker at boot or quit', async () => {
  const f = clientFixture()
  assert.equal(f.spawns(), 0)
  await f.close()
  await assert.rejects(f.service.lookup('/native/profile'), /closing/)
  assert.equal(f.spawns(), 0)
})

test('all profiles share one ordered worker and close drains accepted operations without replay', async () => {
  const f = clientFixture(), write = f.service.record('/one', [tab('saved')]), read = f.service.lookup('/two')
  const close = f.close()
  assert.equal(f.close(), close)
  assert.equal(f.spawns(), 1)
  assert.deepEqual(f.requests.map(request => request.method), ['record', 'lookup', 'close'])
  await assert.rejects(f.service.clear('/one'), /closing/)
  f.reply(0); f.reply(1, null); f.reply(2)
  await write; assert.equal(await read, null); await close
})

for (const event of ['error', 'exit']) test(`worker ${event} fails pending calls and never silently restarts a potentially committed write`, async () => {
  const f = clientFixture(), write = f.service.record('/one', [tab('saved')]), read = f.service.lookup('/two')
  f.events.emit(event, event === 'error' ? Error('worker crashed') : 1)
  await assert.rejects(write); await assert.rejects(read)
  await assert.rejects(f.close())
  assert.equal(f.spawns(), 1)
  assert.equal(f.requests.length, 2)
})

test('a wedged undo worker times out without reissuing uncertain writes', async () => {
  const f = clientFixture(5)
  await assert.rejects(f.service.record('/one', [tab('saved')]), /may have committed.*not retried/)
  await assert.rejects(f.service.lookup('/one'), /timed out/)
  assert.equal(f.terminations(), 1)
  assert.equal(f.spawns(), 1)
})

test('an operation error rejects that call without restarting or poisoning later commands', async () => {
  const f = clientFixture()
  const failed = f.service.record('/one', [tab('saved')])
  f.events.emit('message', { id: f.requests[0].id, ok: false, error: 'disk denied' })
  await assert.rejects(failed, /disk denied/)
  const read = f.service.lookup('/two')
  f.reply(1, null)
  assert.equal(await read, null)
  const closed = f.close()
  f.reply(2)
  await closed
  assert.equal(f.spawns(), 1)
  assert.deepEqual(f.requests.map(request => request.method), ['record', 'lookup', 'close'])
})
