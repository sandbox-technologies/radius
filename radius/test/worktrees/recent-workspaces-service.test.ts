import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  _setRecentWorkspacesBroadcasterForTests,
  _setRecentWorkspacesArchiveDeletionHookForTests,
  _setRecentWorkspacesStateWriteHookForTests,
  clearRecentWorkspaces,
  deleteArchivedWorkspace,
  listRecentWorkspaces,
  recordRecentWorkspaceOpen,
  removeRecentWorkspace,
  restoreArchivedWorkspace,
} from '../../src/main/features/workspaces/recent-workspaces-service.ts'
import {
  createRadiusWorktree,
  deleteRadiusWorktree,
  listRadiusWorktrees,
  updateRadiusWorktreeBranch,
} from '../../src/main/features/worktrees/worktree-service.ts'
import type { BrowserShellWorkspaceRecord } from '../../src/shared/worktrees/contracts.ts'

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

function createRepo(prefix: string): string {
  const repoPath = mkdtempSync(path.join(tmpdir(), `radius-recent-workspaces-repo-${prefix}-`))
  git(repoPath, ['init'])
  git(repoPath, ['config', 'user.name', 'Radius Test'])
  git(repoPath, ['config', 'user.email', 'radius-test@example.com'])
  git(repoPath, ['config', 'commit.gpgsign', 'false'])
  writeFileSync(path.join(repoPath, 'tracked.txt'), 'base\n', 'utf8')
  git(repoPath, ['add', '.'])
  git(repoPath, ['commit', '-m', 'initial commit', '--no-gpg-sign'])
  return repoPath
}

async function withRadiusHome<T>(prefix: string, action: (radiusHome: string) => Promise<T> | T): Promise<T> {
  const previousHome = process.env.RADIUS_HOME
  const radiusHome = mkdtempSync(path.join(tmpdir(), `radius-recent-workspaces-${prefix}-`))
  process.env.RADIUS_HOME = radiusHome
  _setRecentWorkspacesBroadcasterForTests(() => {})
  try {
    return await action(radiusHome)
  } finally {
    _setRecentWorkspacesBroadcasterForTests(null)
    _setRecentWorkspacesArchiveDeletionHookForTests(null)
    _setRecentWorkspacesStateWriteHookForTests(null)
    if (previousHome === undefined) {
      delete process.env.RADIUS_HOME
    } else {
      process.env.RADIUS_HOME = previousHome
    }
    rmSync(radiusHome, { recursive: true, force: true })
  }
}

function writeWorktreeMetadata(radiusHome: string, records: BrowserShellWorkspaceRecord[]): void {
  const worktreesRoot = path.join(radiusHome, 'worktrees')
  mkdirSync(worktreesRoot, { recursive: true })
  writeFileSync(path.join(worktreesRoot, 'worktrees.json'), `${JSON.stringify(records, null, 2)}\n`, 'utf8')
}

test('deleting a managed worktree cannot resurrect its persisted recent entry', async () => {
  await withRadiusHome('deleted-recent', async () => {
    const repoPath = createRepo('deleted-recent')
    try {
      const created = await createRadiusWorktree({ sourceProjectPath: repoPath, label: 'Deleted recent' })
      assert.equal(created.success, true)
      if (!created.success) return
      const { workspace } = created
      recordRecentWorkspaceOpen({ path: workspace.rootPath, name: workspace.label,
        kind: 'worktree', workspaceId: workspace.id })
      recordRecentWorkspaceOpen({ path: repoPath, name: 'Source', kind: 'project' })
      assert.equal(listRecentWorkspaces().recentWorkspaces.some(entry => entry.workspaceId === workspace.id), true)
      const deleted = await deleteRadiusWorktree({ workspaceId: workspace.id })
      assert.equal(deleted.success, true)
      for (let read = 0; read < 2; read += 1) {
        const recent = listRecentWorkspaces().recentWorkspaces
        assert.equal(recent.some(entry => entry.path === workspace.rootPath), false)
        assert.equal(recent.some(entry => entry.path === repoPath), true)
      }
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('recent workspace opens persist to Radius state with a backup file', async () => {
  await withRadiusHome('persist', (radiusHome) => {
    const firstPath = path.join(radiusHome, 'projects', 'alpha')
    const secondPath = path.join(radiusHome, 'projects', 'beta')

    recordRecentWorkspaceOpen({ path: firstPath, name: 'Alpha', lastOpened: 100 })
    recordRecentWorkspaceOpen({ path: secondPath, name: 'Beta', lastOpened: 200 })
    recordRecentWorkspaceOpen({ path: firstPath, name: 'Alpha Renamed', lastOpened: 300 })

    const response = listRecentWorkspaces()
    assert.deepEqual(
      response.recentWorkspaces.map((entry) => [entry.path, entry.name, entry.lastOpened]),
      [
        [firstPath, 'Alpha Renamed', 300],
        [secondPath, 'Beta', 200],
      ],
    )

    const statePath = path.join(radiusHome, 'state', 'recent-workspaces.json')
    assert.equal(existsSync(statePath), true)
    assert.equal(existsSync(`${statePath}.bak`), true)
    const persisted = JSON.parse(readFileSync(statePath, 'utf8')) as {
      recentWorkspaces: Array<{ path: string }>
    }
    assert.deepEqual(persisted.recentWorkspaces.map((entry) => entry.path), [firstPath, secondPath])
  })
})

test('recent workspaces expose worktree creation lifecycle', async () => {
  await withRadiusHome('creation-lifecycle', async () => {
    const repoPath = createRepo('creation-lifecycle')
    try {
      let preparedStatus: string | undefined
      const created = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Lifecycle Worktree',
      }, {
        onPrepared: (workspace) => {
          preparedStatus = listRecentWorkspaces().recentWorkspaces.find(
            (entry) => entry.workspaceId === workspace.id,
          )?.worktreeStatus
        },
      })

      assert.equal(preparedStatus, 'creating')
      assert.equal(created.success, true)
      if (!created.success) return
      assert.equal(
        listRecentWorkspaces().recentWorkspaces.find(
          (entry) => entry.workspaceId === created.workspace.id,
        )?.worktreeStatus,
        'ready',
      )
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('archive write failure discards the prepared snapshot and keeps the session worktree', async () => {
  await withRadiusHome('archive-write-failure', async (radiusHome) => {
    const repoPath = createRepo('archive-write-failure')
    try {
      const created = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Archive Write Failure',
        origin: 'session',
      })
      assert.equal(created.success, true)
      if (!created.success) return
      writeFileSync(path.join(created.workspace.rootPath, 'tracked.txt'), 'dirty\n', 'utf8')

      _setRecentWorkspacesStateWriteHookForTests(() => {
        throw new Error('injected recent-workspaces write failure')
      })
      await assert.rejects(
        removeRecentWorkspace({ path: created.workspace.rootPath }),
        /injected recent-workspaces write failure/,
      )
      _setRecentWorkspacesStateWriteHookForTests(null)

      assert.equal(existsSync(created.workspace.rootPath), true)
      assert.equal(listRadiusWorktrees().worktrees.some((entry) => entry.id === created.workspace.id), true)
      const archivesRoot = path.join(radiusHome, 'worktrees', 'archives')
      assert.deepEqual(existsSync(archivesRoot) ? readdirSync(archivesRoot) : [], [])
      assert.equal(git(repoPath, ['for-each-ref', '--format=%(refname)', 'refs/radius/archives']).trim(), '')
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('archive deletion failure rolls history back to the live session worktree', async () => {
  await withRadiusHome('archive-delete-failure', async (radiusHome) => {
    const repoPath = createRepo('archive-delete-failure')
    try {
      const created = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Archive Delete Failure',
        origin: 'session',
      })
      assert.equal(created.success, true)
      if (!created.success) return
      writeFileSync(path.join(created.workspace.rootPath, 'tracked.txt'), 'dirty\n', 'utf8')

      _setRecentWorkspacesArchiveDeletionHookForTests(async () => ({
        success: false,
        error: 'injected worktree deletion failure',
        errorType: 'git-command-failed',
      }))
      const response = await removeRecentWorkspace({ path: created.workspace.rootPath })
      _setRecentWorkspacesArchiveDeletionHookForTests(null)

      assert.deepEqual(response.archivedWorkspaces, [])
      assert.deepEqual(
        response.recentWorkspaces.map((entry) => entry.path),
        [created.workspace.rootPath],
      )
      assert.equal(existsSync(created.workspace.rootPath), true)
      assert.equal(
        listRadiusWorktrees().worktrees.find((entry) => entry.id === created.workspace.id)?.worktree?.status,
        'ready',
      )
      assert.deepEqual(readdirSync(path.join(radiusHome, 'worktrees', 'archives')), [])
      assert.equal(git(repoPath, ['for-each-ref', '--format=%(refname)', 'refs/radius/archives']).trim(), '')
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('restore write failure removes the recreated worktree and retains archive history', async () => {
  await withRadiusHome('restore-write-failure', async (radiusHome) => {
    const repoPath = createRepo('restore-write-failure')
    try {
      const created = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Restore Write Failure',
        origin: 'session',
      })
      assert.equal(created.success, true)
      if (!created.success) return
      await removeRecentWorkspace({ path: created.workspace.rootPath })
      assert.equal(listRadiusWorktrees().worktrees.length, 0)

      _setRecentWorkspacesStateWriteHookForTests(() => {
        throw new Error('injected recent-workspaces write failure')
      })
      await assert.rejects(
        restoreArchivedWorkspace({ path: created.workspace.rootPath }),
        /injected recent-workspaces write failure/,
      )
      _setRecentWorkspacesStateWriteHookForTests(null)

      assert.equal(listRadiusWorktrees().worktrees.length, 0)
      assert.deepEqual(
        listRecentWorkspaces().archivedWorkspaces.map((entry) => entry.path),
        [created.workspace.rootPath],
      )
      assert.equal(readdirSync(path.join(radiusHome, 'worktrees', 'archives')).length, 1)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('delete write failure leaves the archived snapshot available', async () => {
  await withRadiusHome('delete-write-failure', async (radiusHome) => {
    const repoPath = createRepo('delete-write-failure')
    try {
      const created = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Delete Write Failure',
        origin: 'session',
      })
      assert.equal(created.success, true)
      if (!created.success) return
      await removeRecentWorkspace({ path: created.workspace.rootPath })

      _setRecentWorkspacesStateWriteHookForTests(() => {
        throw new Error('injected recent-workspaces write failure')
      })
      await assert.rejects(
        deleteArchivedWorkspace({ path: created.workspace.rootPath }),
        /injected recent-workspaces write failure/,
      )
      _setRecentWorkspacesStateWriteHookForTests(null)

      assert.deepEqual(
        listRecentWorkspaces().archivedWorkspaces.map((entry) => entry.path),
        [created.workspace.rootPath],
      )
      assert.equal(readdirSync(path.join(radiusHome, 'worktrees', 'archives')).length, 1)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('recent workspace list includes durable worktree metadata even before explicit open', async () => {
  await withRadiusHome('worktree-merge', (radiusHome) => {
    const worktreeRoot = path.join(radiusHome, 'worktrees', 'abcd1234', 'inspector')
    const workspace: BrowserShellWorkspaceRecord = {
      id: `worktree:${encodeURIComponent(worktreeRoot)}`,
      kind: 'worktree',
      rootPath: worktreeRoot,
      label: 'radiusWorktrees',
      createdAt: 10,
      lastUsedAt: 20,
      updatedAt: 30,
      sourceProjectPath: '/Users/example/inspector',
      worktree: {
        path: worktreeRoot,
        gitRoot: '/Users/example/inspector',
        branch: 'codex/archive-hover',
        managedBy: 'radius',
        createdBy: 'radius',
        status: 'ready',
      },
    }
    writeWorktreeMetadata(radiusHome, [workspace])

    const response = listRecentWorkspaces()
    assert.deepEqual(response.recentWorkspaces, [{
      path: worktreeRoot,
      name: 'radiusWorktrees',
      lastOpened: 20,
      kind: 'worktree',
      branch: 'codex/archive-hover',
      workspaceId: workspace.id,
      sourceProjectPath: '/Users/example/inspector',
      worktreeStatus: 'ready',
      worktreeOrigin: 'user',
    }])
  })
})

test('recent workspace list reflects branch metadata refreshed by Git status', async () => {
  await withRadiusHome('worktree-branch-refresh', (radiusHome) => {
    const worktreeRoot = path.join(radiusHome, 'worktrees', 'branch1234', 'inspector')
    const workspace: BrowserShellWorkspaceRecord = {
      id: `worktree:${encodeURIComponent(worktreeRoot)}`,
      kind: 'worktree',
      rootPath: worktreeRoot,
      label: 'Branch Worktree',
      createdAt: 10,
      lastUsedAt: 20,
      updatedAt: 30,
      worktree: {
        path: worktreeRoot,
        gitRoot: '/Users/example/inspector',
        branch: 'old-branch',
        managedBy: 'radius',
        createdBy: 'radius',
        status: 'ready',
      },
    }
    writeWorktreeMetadata(radiusHome, [workspace])

    updateRadiusWorktreeBranch({ rootPath: worktreeRoot, branch: 'new-branch' })

    assert.equal(listRecentWorkspaces().recentWorkspaces[0]?.branch, 'new-branch')
    assert.equal(listRadiusWorktrees().worktrees[0]?.worktree?.branch, 'new-branch')
  })
})

test('recent workspace list hides worktrees while deletion is in progress', async () => {
  await withRadiusHome('hide-deleting-worktree', (radiusHome) => {
    const readyRoot = path.join(radiusHome, 'worktrees', 'ready1234', 'inspector')
    const deletingRoot = path.join(radiusHome, 'worktrees', 'deleting1234', 'inspector')
    const readyWorkspace: BrowserShellWorkspaceRecord = {
      id: `worktree:${encodeURIComponent(readyRoot)}`,
      kind: 'worktree',
      rootPath: readyRoot,
      label: 'Ready Worktree',
      createdAt: 10,
      lastUsedAt: 20,
      updatedAt: 30,
      worktree: {
        path: readyRoot,
        gitRoot: '/Users/example/inspector',
        managedBy: 'radius',
        createdBy: 'radius',
        status: 'ready',
      },
    }
    const deletingWorkspace: BrowserShellWorkspaceRecord = {
      id: `worktree:${encodeURIComponent(deletingRoot)}`,
      kind: 'worktree',
      rootPath: deletingRoot,
      label: 'Deleting Worktree',
      createdAt: 40,
      lastUsedAt: 50,
      updatedAt: 60,
      worktree: {
        path: deletingRoot,
        gitRoot: '/Users/example/inspector',
        managedBy: 'radius',
        createdBy: 'radius',
        status: 'deleting',
      },
    }
    writeWorktreeMetadata(radiusHome, [readyWorkspace, deletingWorkspace])
    recordRecentWorkspaceOpen({
      path: deletingRoot,
      name: 'Deleting Worktree',
      lastOpened: 100,
      kind: 'worktree',
      workspaceId: deletingWorkspace.id,
    })

    const response = listRecentWorkspaces()
    assert.deepEqual(response.recentWorkspaces.map((entry) => entry.path), [readyRoot])
  })
})

test('recording a worktree open updates worktree last-used metadata', async () => {
  await withRadiusHome('touch-worktree', (radiusHome) => {
    const worktreeRoot = path.join(radiusHome, 'worktrees', 'abcd1234', 'inspector')
    const workspace: BrowserShellWorkspaceRecord = {
      id: `worktree:${encodeURIComponent(worktreeRoot)}`,
      kind: 'worktree',
      rootPath: worktreeRoot,
      label: 'Original Label',
      createdAt: 1,
      lastUsedAt: 1,
      updatedAt: 1,
      sourceProjectPath: '/Users/example/inspector',
      worktree: {
        path: worktreeRoot,
        gitRoot: '/Users/example/inspector',
        managedBy: 'radius',
        createdBy: 'radius',
        status: 'ready',
      },
    }
    writeWorktreeMetadata(radiusHome, [workspace])

    recordRecentWorkspaceOpen({
      path: worktreeRoot,
      name: 'Recent Label',
      lastOpened: 50,
      kind: 'worktree',
      workspaceId: workspace.id,
      sourceProjectPath: workspace.sourceProjectPath,
    })

    const metadata = JSON.parse(
      readFileSync(path.join(radiusHome, 'worktrees', 'worktrees.json'), 'utf8'),
    ) as BrowserShellWorkspaceRecord[]
    assert.equal(metadata[0]?.lastUsedAt !== undefined && metadata[0].lastUsedAt > 1, true)

    const response = listRecentWorkspaces()
    assert.equal(response.recentWorkspaces[0]?.name, 'Original Label')
    assert.equal(response.recentWorkspaces[0]?.workspaceId, workspace.id)
  })
})

test('clearing explicit recents keeps worktree candidates available', async () => {
  await withRadiusHome('clear-keeps-worktree', (radiusHome) => {
    const projectPath = path.join(radiusHome, 'projects', 'alpha')
    const worktreeRoot = path.join(radiusHome, 'worktrees', 'abcd1234', 'inspector')
    writeWorktreeMetadata(radiusHome, [{
      id: `worktree:${encodeURIComponent(worktreeRoot)}`,
      kind: 'worktree',
      rootPath: worktreeRoot,
      label: 'Worktree',
      createdAt: 1,
      lastUsedAt: 2,
      updatedAt: 2,
      worktree: {
        path: worktreeRoot,
        gitRoot: '/Users/example/inspector',
        managedBy: 'radius',
        createdBy: 'radius',
        status: 'ready',
      },
    }])
    recordRecentWorkspaceOpen({ path: projectPath, name: 'Alpha', lastOpened: 10 })

    clearRecentWorkspaces()

    assert.deepEqual(listRecentWorkspaces().recentWorkspaces.map((entry) => entry.path), [worktreeRoot])
  })
})

test('archiving a permanent worktree moves it to history without deleting it', async () => {
  await withRadiusHome('archive-worktree', async (radiusHome) => {
    const worktreeRoot = path.join(radiusHome, 'worktrees', 'abcd1234', 'inspector')
    const workspace: BrowserShellWorkspaceRecord = {
      id: `worktree:${encodeURIComponent(worktreeRoot)}`,
      kind: 'worktree',
      rootPath: worktreeRoot,
      label: 'Archived Worktree',
      createdAt: 1,
      lastUsedAt: 2,
      updatedAt: 2,
      worktree: {
        path: worktreeRoot,
        gitRoot: '/Users/example/inspector',
        managedBy: 'radius',
        createdBy: 'radius',
        status: 'ready',
      },
    }
    writeWorktreeMetadata(radiusHome, [workspace])

    await removeRecentWorkspace({ path: worktreeRoot })
    assert.deepEqual(listRecentWorkspaces().recentWorkspaces, [])
    assert.deepEqual(
      listRecentWorkspaces().archivedWorkspaces.map((entry) => entry.path),
      [worktreeRoot],
    )

    const persisted = JSON.parse(
      readFileSync(path.join(radiusHome, 'state', 'recent-workspaces.json'), 'utf8'),
    ) as { archivedWorkspaces: Array<{ path: string; archiveSnapshotId?: string }> }
    assert.deepEqual(persisted.archivedWorkspaces.map((entry) => entry.path), [worktreeRoot])
    assert.equal(persisted.archivedWorkspaces[0]?.archiveSnapshotId, undefined)
    assert.equal(
      existsSync(path.join(radiusHome, 'worktrees', 'worktrees.json')),
      true,
    )

    await restoreArchivedWorkspace({ path: worktreeRoot })
    assert.deepEqual(
      listRecentWorkspaces().recentWorkspaces.map((entry) => entry.path),
      [worktreeRoot],
    )
    assert.deepEqual(listRecentWorkspaces().archivedWorkspaces, [])
  })
})

test('a recent entry replaced by a file is missing, and a restored folder clears the flag', async () => {
  await withRadiusHome('missing-folder-restored', (radiusHome) => {
    const restoredPath = mkdtempSync(path.join(radiusHome, 'restored-project-'))
    const replacedPath = path.join(radiusHome, 'replaced-project')
    mkdirSync(replacedPath)
    recordRecentWorkspaceOpen({ path: restoredPath, name: 'Restored', kind: 'project' })
    recordRecentWorkspaceOpen({ path: replacedPath, name: 'Replaced', kind: 'project' })
    assert.equal(
      listRecentWorkspaces().recentWorkspaces.find((entry) => entry.path === restoredPath)?.missing,
      undefined,
    )

    rmSync(replacedPath, { recursive: true })
    writeFileSync(replacedPath, 'not a folder\n', 'utf8')
    assert.equal(
      listRecentWorkspaces().recentWorkspaces.find((entry) => entry.path === replacedPath)?.missing,
      true,
    )

    rmSync(restoredPath, { recursive: true })
    assert.equal(
      listRecentWorkspaces().recentWorkspaces.find((entry) => entry.path === restoredPath)?.missing,
      true,
    )
    mkdirSync(restoredPath)
    assert.equal(
      listRecentWorkspaces().recentWorkspaces.find((entry) => entry.path === restoredPath)?.missing,
      undefined,
    )
  })
})

test('a recent entry whose folder was deleted is marked missing and kept', async () => {
  await withRadiusHome('missing-folder', (radiusHome) => {
    const projectPath = mkdtempSync(path.join(radiusHome, 'moved-project-'))
    const livePath = mkdtempSync(path.join(radiusHome, 'live-project-'))
    recordRecentWorkspaceOpen({ path: projectPath, name: 'Moved', kind: 'project' })
    recordRecentWorkspaceOpen({ path: livePath, name: 'Live', kind: 'project' })

    rmSync(projectPath, { recursive: true })

    const recent = listRecentWorkspaces().recentWorkspaces
    assert.equal(existsSync(projectPath), false)
    const moved = recent.find((entry) => entry.path === projectPath)
    assert.equal(moved?.name, 'Moved')
    assert.equal(moved?.kind, 'project')
    assert.equal(moved?.missing, true)
    assert.equal(recent.find((entry) => entry.path === livePath)?.missing, undefined)

    // The saved entry is still the user's: only the folder's absence is reported.
    const persisted = JSON.parse(
      readFileSync(path.join(radiusHome, 'state', 'recent-workspaces.json'), 'utf8'),
    ) as { recentWorkspaces: Array<{ path: string; missing?: boolean }> }
    assert.deepEqual(persisted.recentWorkspaces.map((entry) => entry.path).sort(), [livePath, projectPath].sort())
    assert.equal(persisted.recentWorkspaces.some((entry) => entry.missing !== undefined), false)
  })
})
