import assert from 'node:assert/strict'
import test from 'node:test'

import {
  applyProjectGitDiffLiveTurnUpdate,
  parseProjectGitDiffLiveTurnUpdate,
  publishProjectGitDiffLiveTurnUpdate,
  projectGitDiffLiveTurnStorageKey,
  serializeProjectGitDiffLiveTurnUpdate,
} from '../../src/shared/internal-pages/project-git-diff-live-turn.ts'
import type { ProjectGitDiffPageUrlPayload } from '../../src/shared/internal-pages/urls.ts'

const CURRENT_PAYLOAD: ProjectGitDiffPageUrlPayload = {
  projectPath: '/repo/a',
  projectLabel: 'A',
  conversationId: 'conversation-a',
  turnId: 'turn-1',
  turnIndex: 1,
  turnFiles: [{ path: 'test.md', additions: 6, deletions: 0, diffContent: '+old' }],
  mode: null,
  baseBranch: null,
}

test('live turn storage round-trips a scoped conversation update', () => {
  const serialized = serializeProjectGitDiffLiveTurnUpdate({
    conversationId: ' conversation-a ',
    projectPath: ' /repo/a ',
    turnId: ' turn-2 ',
    turnIndex: 2,
  })

  assert.equal(
    projectGitDiffLiveTurnStorageKey('conversation-a'),
    'radius:project-git-diff-live-turn:v1:conversation-a',
  )
  assert.deepEqual(parseProjectGitDiffLiveTurnUpdate(serialized), {
    version: 1,
    conversationId: 'conversation-a',
    projectPath: '/repo/a',
    turnId: 'turn-2',
    turnIndex: 2,
  })
})

test('live turn update advances the same conversation and clears stale fallback files', () => {
  const update = parseProjectGitDiffLiveTurnUpdate(serializeProjectGitDiffLiveTurnUpdate({
    conversationId: 'conversation-a',
    projectPath: '/repo/a',
    turnId: 'turn-2',
    turnIndex: 2,
  }))
  assert.ok(update)

  assert.deepEqual(applyProjectGitDiffLiveTurnUpdate(CURRENT_PAYLOAD, update), {
    ...CURRENT_PAYLOAD,
    turnId: 'turn-2',
    turnIndex: 2,
    turnFiles: [],
  })
})

test('live turn publisher ignores a stale writer for the same conversation and project', () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
  }

  assert.equal(publishProjectGitDiffLiveTurnUpdate(storage, {
    conversationId: 'conversation-a',
    projectPath: '/repo/a',
    turnId: 'turn-3',
    turnIndex: 3,
  }), 'written')
  assert.equal(publishProjectGitDiffLiveTurnUpdate(storage, {
    conversationId: 'conversation-a',
    projectPath: '/repo/a',
    turnId: 'turn-2',
    turnIndex: 2,
  }), 'stale')

  const key = projectGitDiffLiveTurnStorageKey('conversation-a')
  assert.ok(key)
  assert.equal(parseProjectGitDiffLiveTurnUpdate(values.get(key))?.turnId, 'turn-3')
})

test('live turn consumer cannot regress behind its URL turn index', () => {
  const update = parseProjectGitDiffLiveTurnUpdate(serializeProjectGitDiffLiveTurnUpdate({
    conversationId: 'conversation-a',
    projectPath: '/repo/a',
    turnId: 'turn-0',
    turnIndex: 0,
  }))
  assert.ok(update)
  assert.equal(applyProjectGitDiffLiveTurnUpdate(CURRENT_PAYLOAD, update), CURRENT_PAYLOAD)
})

test('live turn update cannot cross conversation or project boundaries', () => {
  const otherConversation = parseProjectGitDiffLiveTurnUpdate(JSON.stringify({
    version: 1,
    conversationId: 'conversation-b',
    projectPath: '/repo/a',
    turnId: 'turn-2',
    turnIndex: 2,
  }))
  const otherProject = parseProjectGitDiffLiveTurnUpdate(JSON.stringify({
    version: 1,
    conversationId: 'conversation-a',
    projectPath: '/repo/b',
    turnId: 'turn-2',
    turnIndex: 2,
  }))
  assert.ok(otherConversation)
  assert.ok(otherProject)

  assert.equal(applyProjectGitDiffLiveTurnUpdate(CURRENT_PAYLOAD, otherConversation), CURRENT_PAYLOAD)
  assert.equal(applyProjectGitDiffLiveTurnUpdate(CURRENT_PAYLOAD, otherProject), CURRENT_PAYLOAD)
  assert.equal(parseProjectGitDiffLiveTurnUpdate('{bad-json'), null)
})

test('live turn update preserves active diff mode and base branch selection', () => {
  const update = parseProjectGitDiffLiveTurnUpdate(serializeProjectGitDiffLiveTurnUpdate({
    conversationId: 'conversation-a',
    projectPath: '/repo/a',
    turnId: 'turn-2',
    turnIndex: 2,
  }))
  assert.ok(update)

  assert.deepEqual(
    applyProjectGitDiffLiveTurnUpdate(CURRENT_PAYLOAD, update, {
      mode: 'unstaged',
      baseBranch: 'main',
    }),
    {
      ...CURRENT_PAYLOAD,
      turnId: 'turn-2',
      turnIndex: 2,
      turnFiles: [],
      mode: 'unstaged',
      baseBranch: null,
    },
  )

  assert.deepEqual(
    applyProjectGitDiffLiveTurnUpdate(CURRENT_PAYLOAD, update, {
      mode: 'branch',
      baseBranch: 'develop',
    }),
    {
      ...CURRENT_PAYLOAD,
      turnId: 'turn-2',
      turnIndex: 2,
      turnFiles: [],
      mode: 'branch',
      baseBranch: 'develop',
    },
  )

  assert.deepEqual(
    applyProjectGitDiffLiveTurnUpdate(
      { ...CURRENT_PAYLOAD, mode: 'branch', baseBranch: 'develop' },
      update,
      { mode: null, baseBranch: null },
    ),
    {
      ...CURRENT_PAYLOAD,
      turnId: 'turn-2',
      turnIndex: 2,
      turnFiles: [],
      mode: null,
      baseBranch: null,
    },
  )
})
