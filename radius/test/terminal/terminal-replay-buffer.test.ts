import assert from 'node:assert/strict'
import test from 'node:test'

import { TerminalReplayBuffer } from '../../src/main/lib/terminal/terminal-replay-buffer.ts'

test('a truncated replay starts at a whole character without changing its absolute cursor', () => {
  const replay = new TerminalReplayBuffer(4)
  replay.append('😀END')
  assert.deepEqual(replay.snapshot(), { cursor: 5, data: 'END' })
  assert.equal(replay.dataSince(0), 'END')
  replay.append('!')
  assert.deepEqual(replay.snapshot(), { cursor: 6, data: 'END!' })
  assert.equal(replay.dataSince(5), '!')
})

test('a catch-up cursor can complete a surrogate split across live chunks', () => {
  const replay = new TerminalReplayBuffer(32)
  replay.append('A\ud83d')
  const cursor = replay.snapshot().cursor
  replay.append('\ude00B')
  assert.equal(replay.dataSince(1), '😀B')
  assert.equal(replay.dataSince(cursor), '\ude00B')
})

test('terminal replay cursor returns output emitted after the start snapshot', () => {
  const replay = new TerminalReplayBuffer(1024)
  replay.append('startup')
  const startSnapshot = replay.snapshot()

  replay.append('-during-subscribe')

  assert.deepEqual(startSnapshot, { cursor: 7, data: 'startup' })
  assert.equal(replay.dataSince(startSnapshot.cursor), '-during-subscribe')
})

test('terminal replay cursor returns the retained tail when the gap exceeds capacity', () => {
  const replay = new TerminalReplayBuffer(8)
  replay.append('1234')
  const startCursor = replay.snapshot().cursor

  replay.append('567890abcdef')

  assert.deepEqual(replay.snapshot(), { cursor: 16, data: '90abcdef' })
  assert.equal(replay.dataSince(startCursor), '90abcdef')
})
