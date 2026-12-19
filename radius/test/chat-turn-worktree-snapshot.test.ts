import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  captureTurnWorktreeSnapshot,
  diffTurnWorktreeSnapshots,
  disposeTurnWorktreeSnapshot,
} from '../src/main/lib/chat/turn-worktree-snapshot.ts'

function git(dir: string, args: string[]): string {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
}

test('turn worktree snapshots preserve terminal-driven deletion patches without touching the real index', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-turn-worktree-test-'))
  try {
    git(dir, ['init', '-q'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
    await writeFile(join(dir, 'tracked.md'), '# Before\n')
    git(dir, ['add', 'tracked.md'])
    git(dir, ['commit', '-qm', 'initial'])

    await writeFile(join(dir, 'delete-me.md'), '# Delete me\n\nOne\nTwo\n')
    const before = await captureTurnWorktreeSnapshot(dir)
    assert.ok(before)

    await unlink(join(dir, 'delete-me.md'))
    await writeFile(join(dir, 'tracked.md'), '# After\n')
    const after = await captureTurnWorktreeSnapshot(dir)
    assert.ok(after)

    const { changes, complete } = await diffTurnWorktreeSnapshots(before, after)
    await Promise.all([
      disposeTurnWorktreeSnapshot(before),
      disposeTurnWorktreeSnapshot(after),
    ])
    assert.equal(complete, true)
    assert.deepEqual(changes.map((change) => ({
      path: change.path,
      kind: change.kind,
      linesAdded: change.linesAdded,
      linesRemoved: change.linesRemoved,
    })), [
      { path: 'delete-me.md', kind: 'delete', linesAdded: 0, linesRemoved: 4 },
      { path: 'tracked.md', kind: 'modify', linesAdded: 1, linesRemoved: 1 },
    ])
    assert.match(changes[0]?.patch ?? '', /^diff --git a\/delete-me\.md b\/delete-me\.md/m)
    assert.match(changes[0]?.patch ?? '', /^--- a\/delete-me\.md$/m)
    assert.match(changes[0]?.patch ?? '', /^\+\+\+ \/dev\/null$/m)
    assert.match(changes[0]?.patch ?? '', /deleted file mode/)
    assert.match(changes[0]?.patch ?? '', /-# Delete me/)
    assert.equal(git(dir, ['diff', '--cached', '--name-only']), '')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('turn worktree snapshots count changed lines that start with -- or ++', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-turn-worktree-dashes-test-'))
  try {
    git(dir, ['init', '-q'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
    await writeFile(join(dir, 'schema.sql'), '-- TODO: add email\nSELECT 1;\n')
    await writeFile(join(dir, 'post.md'), '---\ntitle: Hello\n---\nBody\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-qm', 'initial'])

    const before = await captureTurnWorktreeSnapshot(dir)
    assert.ok(before)
    await writeFile(join(dir, 'schema.sql'), '-- email is required\nSELECT 1;\n')
    await writeFile(join(dir, 'post.md'), 'Body\n')
    const after = await captureTurnWorktreeSnapshot(dir)
    assert.ok(after)

    const { changes } = await diffTurnWorktreeSnapshots(before, after)
    await Promise.all([
      disposeTurnWorktreeSnapshot(before),
      disposeTurnWorktreeSnapshot(after),
    ])
    assert.deepEqual(changes.map((change) => [change.path, change.linesAdded, change.linesRemoved]), [
      ['post.md', 0, 3],
      ['schema.sql', 1, 1],
    ])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('turn worktree snapshots scope paths to an attached nested project', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-turn-worktree-scope-test-'))
  try {
    git(dir, ['init', '-q'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
    await writeFile(join(dir, 'outside.md'), '# Outside\n')
    await mkdir(join(dir, 'app'), { recursive: true })
    await writeFile(join(dir, 'app', 'inside.md'), '# Inside\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-qm', 'initial'])

    const projectPath = join(dir, 'app')
    const before = await captureTurnWorktreeSnapshot(projectPath)
    assert.ok(before)
    await writeFile(join(dir, 'outside.md'), '# Outside changed\n')
    await unlink(join(projectPath, 'inside.md'))
    const after = await captureTurnWorktreeSnapshot(projectPath)
    assert.ok(after)

    const { changes, complete } = await diffTurnWorktreeSnapshots(before, after)
    await Promise.all([
      disposeTurnWorktreeSnapshot(before),
      disposeTurnWorktreeSnapshot(after),
    ])
    assert.equal(complete, true)
    assert.deepEqual(changes.map((change) => [change.path, change.kind]), [
      ['inside.md', 'delete'],
    ])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('turn worktree snapshots retain changes committed before the turn ends', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-turn-worktree-commit-test-'))
  try {
    git(dir, ['init', '-q'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
    await writeFile(join(dir, 'tracked.md'), '# Before\n')
    git(dir, ['add', 'tracked.md'])
    git(dir, ['commit', '-qm', 'initial'])

    const before = await captureTurnWorktreeSnapshot(dir)
    assert.ok(before)
    await writeFile(join(dir, 'tracked.md'), '# After\n\nCommitted during the turn.\n')
    git(dir, ['add', 'tracked.md'])
    git(dir, ['commit', '-qm', 'turn change'])
    const after = await captureTurnWorktreeSnapshot(dir)
    assert.ok(after)

    const result = await diffTurnWorktreeSnapshots(before, after)
    await Promise.all([
      disposeTurnWorktreeSnapshot(before),
      disposeTurnWorktreeSnapshot(after),
    ])
    assert.equal(result.complete, true)
    assert.deepEqual(result.changes.map((change) => ({
      path: change.path,
      kind: change.kind,
      linesAdded: change.linesAdded,
      linesRemoved: change.linesRemoved,
    })), [{
      path: 'tracked.md',
      kind: 'modify',
      linesAdded: 3,
      linesRemoved: 1,
    }])
    assert.match(result.changes[0]?.patch ?? '', /-# Before/)
    assert.match(result.changes[0]?.patch ?? '', /\+# After/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('turn worktree snapshots preserve conflict-marker resolution after a merge commit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-turn-worktree-conflict-test-'))
  try {
    git(dir, ['init', '-q'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
    await writeFile(join(dir, 'conflict.md'), '# Status\nbase\n')
    git(dir, ['add', 'conflict.md'])
    git(dir, ['commit', '-qm', 'initial'])
    git(dir, ['branch', 'feature'])

    await writeFile(join(dir, 'conflict.md'), '# Status\nmain\n')
    git(dir, ['commit', '-qam', 'main change'])
    git(dir, ['checkout', '-q', 'feature'])
    await writeFile(join(dir, 'conflict.md'), '# Status\nfeature\n')
    git(dir, ['commit', '-qam', 'feature change'])
    git(dir, ['checkout', '-q', '-'])
    assert.throws(() => git(dir, ['merge', 'feature']))

    const before = await captureTurnWorktreeSnapshot(dir)
    assert.ok(before)
    await writeFile(join(dir, 'conflict.md'), '# Status\nmain and feature\n')
    git(dir, ['add', 'conflict.md'])
    git(dir, ['commit', '-qm', 'resolve merge'])
    const after = await captureTurnWorktreeSnapshot(dir)
    assert.ok(after)

    const result = await diffTurnWorktreeSnapshots(before, after)
    await Promise.all([
      disposeTurnWorktreeSnapshot(before),
      disposeTurnWorktreeSnapshot(after),
    ])
    assert.equal(result.complete, true)
    assert.deepEqual(result.changes.map((change) => change.path), ['conflict.md'])
    assert.match(result.changes[0]?.patch ?? '', /-<<<<<<< HEAD/)
    assert.match(result.changes[0]?.patch ?? '', /-=======/)
    assert.match(result.changes[0]?.patch ?? '', /->>>>>>> feature/)
    assert.match(result.changes[0]?.patch ?? '', /\+main and feature/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('turn worktree snapshots refuse to publish a truncated committed snapshot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-turn-worktree-limit-test-'))
  try {
    git(dir, ['init', '-q'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    git(dir, ['config', 'user.name', 'Test'])
    await writeFile(join(dir, 'seed.txt'), 'seed\n')
    git(dir, ['add', 'seed.txt'])
    git(dir, ['commit', '-qm', 'initial'])

    const before = await captureTurnWorktreeSnapshot(dir)
    assert.ok(before)
    await Promise.all(Array.from({ length: 501 }, (_, index) => (
      writeFile(join(dir, `generated-${index}.txt`), `${index}\n`)
    )))
    git(dir, ['add', '.'])
    git(dir, ['commit', '-qm', 'large turn'])
    const after = await captureTurnWorktreeSnapshot(dir)
    assert.ok(after)

    const result = await diffTurnWorktreeSnapshots(before, after)
    await Promise.all([
      disposeTurnWorktreeSnapshot(before),
      disposeTurnWorktreeSnapshot(after),
    ])
    assert.equal(result.complete, false)
    assert.deepEqual(result.changes, [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
