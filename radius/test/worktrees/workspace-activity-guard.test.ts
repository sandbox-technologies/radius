import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import {
  _clearWorkspaceActivityGuardsForTests,
  assertWorkspaceActivityAllowed,
  blockedWorkspaceActivity,
  blockWorkspaceActivity,
  isPathWithinWorkspace,
  unblockWorkspaceActivity,
} from '../../src/main/lib/workspace-activity-guard.ts'

test.afterEach(() => {
  _clearWorkspaceActivityGuardsForTests()
})

test('workspace activity guard blocks the root and descendants only', () => {
  const root = path.resolve('/tmp/radius-worktree-guard/project')
  const sibling = path.resolve('/tmp/radius-worktree-guard/project-other')
  blockWorkspaceActivity('workspace-1', [root])

  assert.deepEqual(blockedWorkspaceActivity(root), { workspaceId: 'workspace-1', rootPath: root })
  assert.deepEqual(blockedWorkspaceActivity(path.join(root, 'nested', 'file.ts')), {
    workspaceId: 'workspace-1',
    rootPath: root,
  })
  assert.equal(blockedWorkspaceActivity(sibling), null)
  assert.throws(
    () => assertWorkspaceActivityAllowed(path.join(root, 'nested')),
    /workspace is being deleted/i,
  )
  assert.doesNotThrow(() => assertWorkspaceActivityAllowed(sibling))
})

test('workspace activity guard releases one workspace without affecting another', () => {
  const first = path.resolve('/tmp/radius-worktree-guard/first')
  const second = path.resolve('/tmp/radius-worktree-guard/second')
  blockWorkspaceActivity('workspace-1', [first])
  blockWorkspaceActivity('workspace-2', [second])

  unblockWorkspaceActivity('workspace-1')

  assert.equal(blockedWorkspaceActivity(first), null)
  assert.equal(blockedWorkspaceActivity(second)?.workspaceId, 'workspace-2')
})

test('workspace path matching does not confuse prefix siblings', () => {
  const root = path.resolve('/tmp/radius-worktree-guard/repo')
  assert.equal(isPathWithinWorkspace(path.join(root, 'src'), root), true)
  assert.equal(isPathWithinWorkspace(`${root}-copy`, root), false)
})
