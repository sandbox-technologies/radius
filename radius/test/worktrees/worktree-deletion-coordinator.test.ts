import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  blockedWorkspaceActivity,
  _clearWorkspaceActivityGuardsForTests,
} from '../../src/main/features/worktrees/workspace-activity-guard.ts'
import {
  setWorkspaceActivityOwners,
  type WorkspaceActivityOwners,
} from '../../src/main/features/worktrees/workspace-activity-owners.ts'
import {
  canOpenWorktreeTab,
  createRadiusWorktree,
  listRadiusWorktrees,
  reconcileInterruptedRadiusWorktreeDeletions,
  recoverRadiusWorktreeAfterFailedDeletion,
  startDeletingRadiusWorktree,
  waitForActiveWorktreeDeletions,
} from '../../src/main/features/worktrees/worktree-service.ts'

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Radius Test',
  GIT_AUTHOR_EMAIL: 'radius-test@example.com',
  GIT_COMMITTER_NAME: 'Radius Test',
  GIT_COMMITTER_EMAIL: 'radius-test@example.com',
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: GIT_ENV,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function createRepo(): string {
  const repoPath = mkdtempSync(path.join(tmpdir(), 'radius-deletion-coordinator-repo-'))
  git(repoPath, ['init'])
  git(repoPath, ['config', 'user.name', 'Radius Test'])
  git(repoPath, ['config', 'user.email', 'radius-test@example.com'])
  writeFileSync(path.join(repoPath, 'tracked.txt'), 'base\n')
  git(repoPath, ['add', '.'])
  git(repoPath, ['commit', '-m', 'initial', '--no-gpg-sign'])
  return repoPath
}

function owners(overrides: Partial<WorkspaceActivityOwners> = {}): WorkspaceActivityOwners {
  const idle = { stoppedCount: 0, remainingCount: 0 }
  return {
    tabs: overrides.tabs ?? { hasActive: () => false, stop: async () => undefined },
    setup: overrides.setup ?? { hasActive: () => false, stop: async () => undefined },
    terminal: overrides.terminal ?? { hasActiveProject: () => false, stopProject: async () => idle },
    chat: overrides.chat ?? { hasActiveProject: () => false, stopProject: async () => idle },
    projectGit: overrides.projectGit ?? {
      hasActiveProjectGitChangeWatch: () => false,
      closeProjectGitChangeWatches: async () => 0,
    },
  }
}

async function withWorkspace(
  action: (workspaceId: string, worktreePath: string, radiusHome: string) => Promise<void>,
): Promise<void> {
  const previousHome = process.env.RADIUS_HOME
  const radiusHome = mkdtempSync(path.join(tmpdir(), 'radius-deletion-coordinator-home-'))
  const repoPath = createRepo()
  process.env.RADIUS_HOME = radiusHome
  try {
    const created = await createRadiusWorktree({
      sourceProjectPath: repoPath,
      label: 'Deletion coordinator',
      startingState: 'head',
    })
    assert.equal(created.success, true)
    if (!created.success) return
    await action(created.workspace.id, created.workspace.worktree?.path ?? created.workspace.rootPath, radiusHome)
  } finally {
    setWorkspaceActivityOwners(null)
    _clearWorkspaceActivityGuardsForTests()
    if (previousHome === undefined) delete process.env.RADIUS_HOME
    else process.env.RADIUS_HOME = previousHome
    rmSync(radiusHome, { recursive: true, force: true })
    rmSync(repoPath, { recursive: true, force: true })
  }
}

test('deletion waits for every activity owner before removing the worktree', async () => {
  await withWorkspace(async (workspaceId, worktreePath) => {
    const calls: string[] = []
    let releaseTerminal: (() => void) | null = null
    const terminalStopped = new Promise<void>((resolve) => {
      releaseTerminal = resolve
    })
    setWorkspaceActivityOwners(owners({
      setup: {
        hasActive: () => true,
        stop: async () => { calls.push('setup') },
      },
      terminal: {
        hasActiveProject: () => true,
        stopProject: async () => {
          calls.push('terminal')
          await terminalStopped
          return { stoppedCount: 1, remainingCount: 0 }
        },
      },
      chat: {
        hasActiveProject: () => true,
        stopProject: async () => {
          calls.push('chat')
          return { stoppedCount: 1, remainingCount: 0 }
        },
      },
      projectGit: {
        hasActiveProjectGitChangeWatch: () => true,
        closeProjectGitChangeWatches: async () => {
          calls.push('git-watcher')
          return 1
        },
      },
    }))

    const deletion = startDeletingRadiusWorktree({ workspaceId })
    assert.equal(deletion.response.success, true)
    assert.ok(blockedWorkspaceActivity(worktreePath))
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(new Set(calls), new Set(['setup', 'terminal', 'chat', 'git-watcher']))
    assert.equal(existsSync(worktreePath), true)

    releaseTerminal?.()
    const completed = await deletion.completion
    assert.equal(completed?.success, true)
    assert.equal(existsSync(worktreePath), false)
    assert.equal(blockedWorkspaceActivity(worktreePath), null)
  })
})

test('tab admission preserves external worktrees but rejects pending and completed deletions', async () => {
  await withWorkspace(async (workspaceId, worktreePath, radiusHome) => {
    const externalPath = path.join(radiusHome, 'external-worktree')
    mkdirSync(externalPath)
    const external = { workspaceId: 'external', rootPath: externalPath }
    const managed = { workspaceId, rootPath: worktreePath }
    assert.equal(canOpenWorktreeTab(external), true)
    assert.equal(canOpenWorktreeTab(managed), true)
    assert.equal(canOpenWorktreeTab({ workspaceId: 'stale-id', rootPath: worktreePath }), true)
    setWorkspaceActivityOwners(owners())
    const deletion = startDeletingRadiusWorktree({ workspaceId })
    assert.equal(deletion.response.success, true)
    assert.equal(canOpenWorktreeTab(managed), false)
    assert.equal(canOpenWorktreeTab({ workspaceId: 'stale-id', rootPath: worktreePath }), false)
    assert.equal(canOpenWorktreeTab(external), true)
    assert.equal((await deletion.completion)?.success, true)
    assert.equal(canOpenWorktreeTab(managed), false)
    assert.equal(canOpenWorktreeTab(external), true)
    rmSync(externalPath, { recursive: true })
    assert.equal(canOpenWorktreeTab(external), false)
  })
})

test('app shutdown can join an accepted worktree deletion', async () => {
  await withWorkspace(async (workspaceId, worktreePath) => {
    let releaseTerminal: (() => void) | null = null
    const terminalStopped = new Promise<void>((resolve) => {
      releaseTerminal = resolve
    })
    setWorkspaceActivityOwners(owners({
      terminal: {
        hasActiveProject: () => true,
        stopProject: async () => {
          await terminalStopped
          return { stoppedCount: 1, remainingCount: 0 }
        },
      },
    }))

    const deletion = startDeletingRadiusWorktree({ workspaceId })
    let joined = false
    const join = waitForActiveWorktreeDeletions().then(() => {
      joined = true
    })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(joined, false)

    releaseTerminal?.()
    await join
    assert.equal((await deletion.completion)?.success, true)
    assert.equal(existsSync(worktreePath), false)
  })
})

test('unacknowledged activity aborts before Git and leaves a retryable worktree', async () => {
  await withWorkspace(async (workspaceId, worktreePath) => {
    setWorkspaceActivityOwners(owners({
      terminal: {
        hasActiveProject: () => true,
        stopProject: async () => ({ stoppedCount: 0, remainingCount: 1 }),
      },
    }))

    const deletion = startDeletingRadiusWorktree({ workspaceId })
    const completed = await deletion.completion
    assert.equal(completed?.success, false)
    if (completed?.success === false) {
      assert.equal(completed.errorType, 'activity-shutdown-failed')
    }
    assert.equal(existsSync(worktreePath), true)
    assert.ok(blockedWorkspaceActivity(worktreePath))
    assert.equal(listRadiusWorktrees().worktrees[0]?.worktree?.status, 'failed')
  })
})

test('tab destruction is a deletion barrier and repeated requests share one operation', async () => {
  await withWorkspace(async (workspaceId, worktreePath) => {
    let release!: () => void
    const stopped = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    setWorkspaceActivityOwners(owners({ tabs: {
      hasActive: () => true,
      stop: async () => { calls += 1; await stopped },
    } }))
    const first = startDeletingRadiusWorktree({ workspaceId })
    const second = startDeletingRadiusWorktree({ rootPath: worktreePath })
    assert.equal(first.completion, second.completion)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(calls, 1)
    assert.equal(existsSync(worktreePath), true)
    release()
    assert.equal((await first.completion)?.success, true)
    assert.equal(existsSync(worktreePath), false)
  })
})

test('a synchronous tab shutdown failure still stops all other owners and preserves files', async () => {
  await withWorkspace(async (workspaceId, worktreePath) => {
    let terminalStopped = false
    setWorkspaceActivityOwners(owners({
      tabs: { hasActive: () => true, stop: () => { throw new Error('native close failed') } },
      terminal: {
        hasActiveProject: () => true,
        stopProject: async () => { terminalStopped = true; return { stoppedCount: 1, remainingCount: 0 } },
      },
    }))
    const deletion = startDeletingRadiusWorktree({ workspaceId })
    assert.equal((await deletion.completion)?.success, false)
    assert.equal(terminalStopped, true)
    assert.equal(existsSync(worktreePath), true)
    assert.ok(blockedWorkspaceActivity(worktreePath))
    assert.ok(listRadiusWorktrees().worktrees[0]?.worktree?.deletionRequestedAt)
    assert.equal(await recoverRadiusWorktreeAfterFailedDeletion({ workspaceId }), true)
    assert.equal(blockedWorkspaceActivity(worktreePath), null)
    assert.equal(listRadiusWorktrees().worktrees[0]?.worktree?.deletionRequestedAt, undefined)
  })
})

test('a timed-out shutdown remains tracked, blocks retry overlap, and is joined by app quit', async (context) => {
  await withWorkspace(async (workspaceId, worktreePath) => {
    let release!: () => void
    const stopped = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    setWorkspaceActivityOwners(owners({ tabs: {
      hasActive: () => true,
      stop: async () => { calls += 1; await stopped },
    } }))
    context.mock.timers.enable({ apis: ['setTimeout'] })
    try {
      const deletion = startDeletingRadiusWorktree({ workspaceId })
      await new Promise((resolve) => setImmediate(resolve))
      context.mock.timers.tick(5_001)
      assert.equal((await deletion.completion)?.success, false)
      assert.equal(existsSync(worktreePath), true)
      assert.ok(blockedWorkspaceActivity(worktreePath))
      assert.equal(startDeletingRadiusWorktree({ workspaceId }).completion, deletion.completion)
      assert.equal(await recoverRadiusWorktreeAfterFailedDeletion({ workspaceId }), false)
      let joined = false
      const joining = waitForActiveWorktreeDeletions().then(() => { joined = true })
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(joined, false)
      assert.equal(calls, 1)
      release()
      await joining
      assert.equal(joined, true)
      assert.ok(blockedWorkspaceActivity(worktreePath))
    } finally {
      release()
      context.mock.timers.reset()
    }
  })
})

test('archive cleanup terminates background children before removing the worktree', async () => {
  await withWorkspace(async (workspaceId, worktreePath, radiusHome) => {
    const workspace = listRadiusWorktrees().worktrees.find((record) => record.id === workspaceId)!
    const settingsDirectory = path.join(workspace.sourceProjectPath!, '.radius')
    const pidFile = path.join(radiusHome, 'archive-child.pid')
    const archiveScript = path.join(radiusHome, 'archive script.cjs')
    writeFileSync(archiveScript, [
      "const { spawn } = require('node:child_process');",
      "const { writeFileSync } = require('node:fs');",
      `const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: ${process.platform === 'win32'}, stdio: 'ignore' });`,
      `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
      'child.unref();',
    ].join('\n'))
    const command = `"${process.execPath}" "${archiveScript}"`
    mkdirSync(settingsDirectory, { recursive: true })
    writeFileSync(path.join(settingsDirectory, 'settings.toml'), [
      'version = 1', '[scripts]',
      `archive = ${JSON.stringify(command)}`,
    ].join('\n'))
    const deletion = startDeletingRadiusWorktree({ workspaceId })
    assert.equal((await deletion.completion)?.success, true)
    const childPid = Number(readFileSync(pidFile, 'utf8').trim())
    assert.ok(Number.isInteger(childPid) && childPid > 0)
    assert.throws(() => process.kill(childPid, 0), { code: 'ESRCH' })
    assert.equal(existsSync(worktreePath), false)
  })
})

test('startup reconciliation preserves existing paths and finalizes missing paths', async () => {
  await withWorkspace(async (workspaceId, worktreePath, radiusHome) => {
    const metadataPath = path.join(radiusHome, 'worktrees', 'worktrees.json')
    const markDeleting = (): void => {
      const record = listRadiusWorktrees().worktrees.find((workspace) => workspace.id === workspaceId)
      assert.ok(record?.worktree)
      writeFileSync(metadataPath, JSON.stringify([{
        ...record,
        worktree: { ...record.worktree, status: 'deleting' },
      }]))
    }

    markDeleting()
    const preserved = await reconcileInterruptedRadiusWorktreeDeletions()
    assert.deepEqual(preserved, { finalizedCount: 0, failedCount: 1 })
    assert.equal(listRadiusWorktrees().worktrees[0]?.worktree?.status, 'failed')
    assert.equal(existsSync(worktreePath), true)

    markDeleting()
    rmSync(worktreePath, { recursive: true, force: true })
    const finalized = await reconcileInterruptedRadiusWorktreeDeletions()
    assert.deepEqual(finalized, { finalizedCount: 1, failedCount: 0 })
    assert.equal(listRadiusWorktrees().worktrees.length, 0)
  })
})
