import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { CodexCanonicalEventNormalizer } from '../../src/main/lib/codex/codex-canonical-events.ts'
import { CodexCommandOutputStore, type CommandOutputArchive } from '../../src/main/lib/codex/command-output-store.ts'
import { readCodexRecoveryHistory } from '../../src/main/lib/codex/thread-recovery.ts'
import { openChatTurnJournal } from '../../src/main/lib/chat/chat-turn-journal.ts'

async function commandEvent(output: string) {
  const { createCanonicalRadiusAgentEvent } = await import('@inspector/chat-core/agent/canonical-radius-events')
  const normalizer = new CodexCanonicalEventNormalizer('r')
  const [event] = normalizer.normalize({ method: 'item/completed', params: { threadId: 'native-thread',
    item: { type: 'commandExecution', id: '../native-command', command: 'cat results', status: 'completed', aggregatedOutput: output, exitCode: 0 } } })
  return createCanonicalRadiusAgentEvent({ ...event, conversationId: '../conversation', turnId: 'turn', runId: 'r', seq: 1 })
}

test('large output survives journal caps, reload and recovery; replacing a turn removes its archive', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codex-output-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new CodexCommandOutputStore(join(root, 'codex-command-output'))
  const journal = openChatTurnJournal({ dbPath: join(root, 'journal.sqlite') })
  const output = `FIRST\n${'😀important line\n'.repeat(20_000)}LAST\n`
  const event = await commandEvent(output)
  journal.createTurn({ id: 'turn', conversationId: event.conversationId, requestId: 'request', status: 'running', model: 'test', activeTurnIndex: 0, createdAt: 1 })
  const filed = journal.fileBackEventImages(event)
  const success = (filed.payload.result as { success: { stdout: string; outputArchive: CommandOutputArchive } }).success
  assert.ok(success.stdout.length < 34_000)
  assert.equal(readFileSync(success.outputArchive.path, 'utf8'), output)
  assert.equal(success.outputArchive.bytes, Buffer.byteLength(output))
  assert.equal(statSync(success.outputArchive.path).mode & 0o777, 0o600)
  assert.deepEqual(store.find(event.conversationId, 'native-thread', '../native-command'), success.outputArchive)
  assert.equal(store.find('another-conversation', 'native-thread', '../native-command'), null)
  assert.deepEqual(journal.fileBackEventImages(filed).payload, filed.payload)
  journal.appendEvents([filed])
  journal.completeTurn('turn', 'completed', undefined, 2)
  const saved = journal.getEventsAfter(event.turnId, -1)[0]
  assert.deepEqual((saved.payload.result as { success: unknown }).success, success)
  const client = { request: async () => ({ thread: { id: 'native-thread', turns: [{ items: [{
    type: 'commandExecution', id: '../native-command', aggregatedOutput: '... command output truncated for persistence ...',
  }] }] } }) }
  const history = await readCodexRecoveryHistory(client as never, 'native-thread', { conversationId: event.conversationId, store })
  assert.deepEqual(history.items[0].outputArchive, success.outputArchive)
  assert.ok(history.text.includes('do not rerun'))
  journal.createTurn({ id: 'replacement', conversationId: event.conversationId, requestId: 'new', status: 'running', model: 'test', activeTurnIndex: 0, replaceFromTurnIndex: 0, createdAt: 3 })
  assert.equal(store.find(event.conversationId, 'native-thread', '../native-command'), null)
})

test('missing output and filesystem failures remain explicit and never claim complete preservation', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codex-output-failure-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const blocked = join(root, 'blocked')
  writeFileSync(blocked, 'file in place of directory')
  for (const [store, output] of [
    [new CodexCommandOutputStore(blocked), 'x'.repeat(100_000)],
    [new CodexCommandOutputStore(root), 'head\n... command output truncated for persistence ...\ntail'],
  ] as const) {
    const event = await commandEvent(output)
    const filed = store.preserve(event)
    const success = (filed.payload.result as { success: Record<string, unknown> }).success
    assert.equal(success.outputArchiveUnavailable, true)
    assert.equal(success.outputArchive, undefined)
    assert.equal(success.stdout, output)
    assert.equal(filed.status, 'completed')
  }
})

test('conversation deletion removes only its own private output', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codex-output-delete-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new CodexCommandOutputStore(root)
  const event = await commandEvent('x'.repeat(70_000))
  store.preserve(event)
  store.preserve({ ...event, conversationId: 'keep' })
  store.deleteConversation(event.conversationId)
  assert.equal(store.find(event.conversationId, 'native-thread', '../native-command'), null)
  assert.ok(store.find('keep', 'native-thread', '../native-command'))
})
