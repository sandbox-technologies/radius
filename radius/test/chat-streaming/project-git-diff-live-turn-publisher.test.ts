import assert from 'node:assert/strict'
import test from 'node:test'
import { subscribeProjectGitDiffLiveTurnUpdates } from '../../src/renderer/features/chat/host/project-git-diff-live-turn-publisher.ts'
import type { ProjectGitDiffLiveTurnMessage } from '../../src/shared/internal-pages/contracts/diffs'

test('diff notifications reach open panels and the latest update replays on subsequent mounts', t => {
  let receive!: (update: ProjectGitDiffLiveTurnMessage) => void
  let released = false
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { browserShell: {
    onChatDiffReady(listener: typeof receive) { receive = listener; return () => { released = true } },
  } } })
  t.after(() => original ? Object.defineProperty(globalThis, 'window', original) : Reflect.deleteProperty(globalThis, 'window'))
  const results: ProjectGitDiffLiveTurnMessage[] = []
  const off = subscribeProjectGitDiffLiveTurnUpdates(update => results.push(update))
  const update = { turnId: 'b', conversationId: 'chat', projectPath: '/project', turnIndex: 2 }
  receive(update)
  off()
  assert(released)
  subscribeProjectGitDiffLiveTurnUpdates(value => results.push(value))()
  assert.deepEqual(results, [update, update])
})
