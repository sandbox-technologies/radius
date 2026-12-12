import assert from 'node:assert/strict'
import test from 'node:test'

import { turnFilesFromValue } from '../../src/renderer/features/project-git/diff/lib/project-git-diff-turn-files.ts'

test('turn files retain inline patches and normalize paths and counts', () => {
  const patch = { diffContent: '+line', displayDiffContent: 'line', firstChangedLine: 3 }
  assert.deepEqual(turnFilesFromValue([
    { path: ' a.ts ', projectPath: ' /work ', additions: 1, deletions: NaN, ...patch },
    { path: ' ', additions: 1, deletions: 1 },
    { path: 'b.ts', projectPath: ' ', additions: Infinity, deletions: 2, firstChangedLine: NaN },
  ]), [
    { path: 'a.ts', projectPath: '/work', additions: 1, deletions: 0, ...patch },
    { path: 'b.ts', additions: 0, deletions: 2 },
  ])
})

test('missing turn files produce an empty list', () => {
  assert.deepEqual(turnFilesFromValue(null), [])
  assert.deepEqual(turnFilesFromValue(undefined), [])
})
