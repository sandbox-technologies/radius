import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import {
  readConversationJournalPage,
  STALE_RUNNING_TURN_ERROR,
} from '../../src/main/lib/chat/chat-conversation-journal-read.ts'
import { openChatTurnJournal, type ChatTurnJournal } from '../../src/main/lib/chat/chat-turn-journal.ts'
import { openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'

function event(turnId: string, seq: number, text = 'x'): CanonicalRadiusAgentEvent {
  return {
    protocol: 'radius.agent.event', version: 1, eventId: `${turnId}:${seq}`, conversationId: 'conv', turnId, seq,
    createdAt: seq, kind: 'message.delta', source: 'claude-code', runId: 'run', payload: { text },
  }
}

async function withJournal(run: (journal: ChatTurnJournal) => void): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'radius-journal-read-'))
  try {
    const db = openAgentChatDatabase({ dbPath: join(dir, 'agent-chat.sqlite') })
    const journal = openChatTurnJournal({ db, blobDir: join(dir, 'chat-blobs') })
    journal.createTurn({ id: 'turn-a', conversationId: 'conv', requestId: 'req-a', status: 'completed', model: 'm', activeTurnIndex: 0, createdAt: 1 })
    journal.createTurn({ id: 'turn-b', conversationId: 'conv', requestId: 'req-b', status: 'running', model: 'm', activeTurnIndex: 1, createdAt: 2 })
    journal.appendEvents([0, 1, 2].map((seq) => event('turn-a', seq)))
    journal.appendEvents([0, 1, 2, 3].map((seq) => event('turn-b', seq)))
    run(journal)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const seqs = (events: CanonicalRadiusAgentEvent[]): string[] => events.map((entry) => `${entry.turnId.at(-1)}${entry.seq}`)

test('a turn the journal calls running with nothing running it is reported failed; a live one stays running', async () => {
  await withJournal((journal) => {
    const crashed = readConversationJournalPage(journal, () => false, 'conv', null, 0)
    assert.deepEqual(crashed?.turns.map((turn) => [turn.id, turn.status, turn.error]), [
      ['turn-a', 'completed', undefined],
      ['turn-b', 'failed', STALE_RUNNING_TURN_ERROR],
    ])
    const live = readConversationJournalPage(journal, (turnId) => turnId === 'turn-b', 'conv', null, 0)
    assert.deepEqual(live?.turns.map((turn) => turn.status), ['completed', 'running'])
    assert.equal(readConversationJournalPage(journal, () => false, 'nobody', null, 10), null)
  })
})

test('a status read loads no events, and a page reads only what it returns', async () => {
  await withJournal((journal) => {
    const reads: number[] = []
    const counting = {
      listConversationTurns: journal.listConversationTurns.bind(journal),
      readEventsAfter: (...args: Parameters<ChatTurnJournal['readEventsAfter']>) => {
        const page = journal.readEventsAfter(...args)
        reads.push(page.events.length)
        return page
      },
    }
    const status = readConversationJournalPage(counting, () => true, 'conv', null, 0)
    assert.deepEqual([status?.events.length, status?.truncated, reads.length], [0, false, 0])

    // Two events fit: the first turn has a third, so later turns are not touched.
    const first = readConversationJournalPage(counting, () => true, 'conv', null, 2)
    assert.deepEqual(seqs(first?.events ?? []), ['a0', 'a1'])
    assert.equal(first?.truncated, true)
    assert.deepEqual(reads, [2])
  })
})

test('paging by cursor walks every event once, across turns, and ends untruncated', async () => {
  await withJournal((journal) => {
    const seen: string[] = []
    let after: { turnId: string; seq: number } | null = null
    for (let reads = 0; reads < 10; reads += 1) {
      const page = readConversationJournalPage(journal, () => true, 'conv', after, 3)
      assert.ok(page)
      seen.push(...seqs(page.events))
      const last = page.events.at(-1)
      if (last) after = { turnId: last.turnId, seq: last.seq }
      if (!page.truncated) break
    }
    assert.deepEqual(seen, ['a0', 'a1', 'a2', 'b0', 'b1', 'b2', 'b3'])
    // A page that ends exactly at a turn boundary still says there may be more.
    const boundary = readConversationJournalPage(journal, () => true, 'conv', null, 3)
    assert.deepEqual([seqs(boundary?.events ?? []), boundary?.truncated], [['a0', 'a1', 'a2'], true])
    // A cursor from a turn that no longer exists reads from the beginning.
    assert.deepEqual(seqs(readConversationJournalPage(journal, () => true, 'conv', { turnId: 'gone', seq: 9 }, 2)?.events ?? []), ['a0', 'a1'])
  })
})

test('a byte budget ends a page early but never returns nothing', async () => {
  await withJournal((journal) => {
    journal.createTurn({ id: 'turn-c', conversationId: 'conv', requestId: 'req-c', status: 'completed', model: 'm', activeTurnIndex: 2, createdAt: 3 })
    journal.appendEvents([0, 1, 2].map((seq) => event('turn-c', seq, 'y'.repeat(2_000))))
    const page = readConversationJournalPage(journal, () => true, 'conv', { turnId: 'turn-b', seq: 3 }, 100, 3_000)
    assert.deepEqual(seqs(page?.events ?? []), ['c0'])
    assert.equal(page?.truncated, true)
    const tiny = readConversationJournalPage(journal, () => true, 'conv', { turnId: 'turn-c', seq: 0 }, 100, 1)
    assert.deepEqual(seqs(tiny?.events ?? []), ['c1'])
  })
})

test('only the first event of the whole page can exceed the remaining byte budget', async () => {
  await withJournal((journal) => {
    const last = event('turn-b', 3)
    const next = event('turn-c', 0, '界'.repeat(1000))
    journal.createTurn({ id: 'turn-c', conversationId: 'conv', requestId: 'req-c', status: 'completed', model: 'm', activeTurnIndex: 2, createdAt: 3 })
    journal.appendEvents([next])
    const size = (entry: CanonicalRadiusAgentEvent) => Buffer.byteLength(JSON.stringify(entry))
    const read = (maxBytes: number, seq = 2) => readConversationJournalPage(
      journal, () => true, 'conv', { turnId: 'turn-b', seq }, 10, maxBytes,
    )
    const check = () => {
      const both = size(last) + size(next)
      const partial = read(both - 1)
      assert.deepEqual(partial?.events, [last])
      assert.equal(partial?.truncated, true)
      assert.deepEqual(read(both)?.events, [last, next])
      const resumed = read(1, 3)
      assert.deepEqual(resumed?.events, [next])
      assert.equal(resumed?.truncated, false)
    }
    check()
    journal.flushAll()
    check()
  })
})

test('events not yet written to disk are read after the stored ones, never ahead of them', async () => {
  await withJournal((journal) => {
    // appendEvents batches: these are still pending when read.
    journal.appendEvents([4, 5].map((seq) => event('turn-b', seq)))
    const page = journal.readEventsAfter('turn-b', 1, { limit: 10, maxBytes: 1_000_000 })
    assert.deepEqual(page.events.map((entry) => entry.seq), [2, 3, 4, 5])
    assert.equal(page.more, false)
    const bounded = journal.readEventsAfter('turn-b', -1, { limit: 2, maxBytes: 1_000_000 })
    assert.deepEqual([bounded.events.map((entry) => entry.seq), bounded.more], [[0, 1], true])
    assert.deepEqual(journal.readEventsAfter('turn-b', -1, { limit: 0, maxBytes: 1 }), { events: [], bytes: 0, more: false })
  })
})
