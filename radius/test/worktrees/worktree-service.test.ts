import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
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

import { setWorkspaceActivityOwners } from '../../src/main/features/worktrees/workspace-activity-owners.ts'
import type { BrowserShellWorkspaceRecord } from '../../src/shared/worktrees/contracts.ts'

import {
  _clearNewbornWorktreeProtectionsForTests,
  _resetGitHubAuthTestFailureForTests,
  archiveRadiusWorktreeForHistory,
  canOpenWorktreeTab,
  cleanupRadiusWorktrees,
  createRadiusWorktree,
  deleteRadiusWorktree,
  listRadiusWorktrees,
  renameRadiusWorktree,
  restoreRadiusWorktreeFromHistory,
  setWorktreeDeletionAcceptedListener,
  startDeletingRadiusWorktree,
  updateRadiusWorktreeSetupStatus,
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

function writeRepoFile(repoPath: string, relativePath: string, contents: string): void {
  const target = path.join(repoPath, relativePath)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, contents, 'utf8')
}

function createRepo(prefix: string): string {
  const repoPath = mkdtempSync(path.join(tmpdir(), `radius-worktree-${prefix}-`))
  git(repoPath, ['init'])
  git(repoPath, ['config', 'user.name', 'Radius Test'])
  git(repoPath, ['config', 'user.email', 'radius-test@example.com'])
  git(repoPath, ['config', 'commit.gpgsign', 'false'])
  return repoPath
}

function commitAll(repoPath: string, message: string): string {
  git(repoPath, ['add', '.'])
  git(repoPath, ['commit', '-m', message, '--no-gpg-sign'])
  return git(repoPath, ['rev-parse', 'HEAD']).trim()
}

function restoreEnvironmentVariable(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

async function withRadiusHome<T>(prefix: string, action: (radiusHome: string) => Promise<T>): Promise<T> {
  const previousHome = process.env.RADIUS_HOME
  const radiusHome = mkdtempSync(path.join(tmpdir(), `radius-browser-${prefix}-`))
  process.env.RADIUS_HOME = radiusHome
  try {
    return await action(radiusHome)
  } finally {
    if (previousHome === undefined) {
      delete process.env.RADIUS_HOME
    } else {
      process.env.RADIUS_HOME = previousHome
    }
    rmSync(radiusHome, { recursive: true, force: true })
  }
}

test('worktree paths use generated ids instead of labels', async () => {
  await withRadiusHome('paths', async (radiusHome) => {
    const repoPath = createRepo('paths')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')

      const first = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Friendly Feature Label',
        startingState: 'head',
      })
      const second = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Another Feature Label',
        startingState: 'head',
      })

      assert.equal(first.success, true)
      assert.equal(second.success, true)
      if (!first.success || !second.success) return

      const firstPath = first.workspace.worktree?.path ?? ''
      const secondPath = second.workspace.worktree?.path ?? ''
      assert.notEqual(firstPath, secondPath)
      assert.ok(firstPath.startsWith(path.join(radiusHome, 'worktrees')))
      assert.ok(secondPath.startsWith(path.join(radiusHome, 'worktrees')))
      assert.equal(path.basename(firstPath), path.basename(repoPath).toLowerCase())
      assert.equal(path.basename(secondPath), path.basename(repoPath).toLowerCase())
      assert.doesNotMatch(firstPath, /friendly-feature-label/i)
      assert.doesNotMatch(secondPath, /another-feature-label/i)
      assert.equal(listRadiusWorktrees().worktrees.length, 2)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('worktree creation publishes its stable workspace before Git finishes', async () => {
  await withRadiusHome('prepared-workspace', async () => {
    const repoPath = createRepo('prepared-workspace')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')
      let preparedWorkspace: BrowserShellWorkspaceRecord | null = null

      const response = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Prepared Workspace',
        startingState: 'head',
      }, {
        onPrepared: (workspace) => {
          preparedWorkspace = workspace
          assert.equal(workspace.worktree?.status, 'creating')
          assert.equal(existsSync(workspace.rootPath), false)
          assert.equal(
            listRadiusWorktrees().worktrees.find((record) => record.id === workspace.id)?.worktree?.status,
            'creating',
          )
        },
      })

      assert.equal(response.success, true)
      assert.ok(preparedWorkspace)
      if (!response.success || !preparedWorkspace) return
      assert.equal(response.workspace.id, preparedWorkspace.id)
      assert.equal(response.workspace.rootPath, preparedWorkspace.rootPath)
      assert.equal(response.workspace.worktree?.status, 'ready')
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('worktree creation debug scenarios exercise preflight and optimistic rollback states', async () => {
  await withRadiusHome('debug-failures', async () => {
    const repoPath = createRepo('debug-failures')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')

      let preparedBeforeFailure = false
      const preflightFailure = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Preflight Failure',
        debugScenario: 'fail-before-prepared',
      }, {
        onPrepared: () => { preparedBeforeFailure = true },
      })
      assert.equal(preflightFailure.success, false)
      assert.equal(preparedBeforeFailure, false)

      let preparedWorkspace: BrowserShellWorkspaceRecord | null = null
      const optimisticFailure = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Optimistic Failure',
        debugScenario: 'fail-after-prepared',
      }, {
        onPrepared: (workspace) => { preparedWorkspace = workspace },
      })
      assert.equal(optimisticFailure.success, false)
      assert.ok(preparedWorkspace)
      assert.equal(listRadiusWorktrees().worktrees.length, 0)
      assert.equal(existsSync(preparedWorkspace?.rootPath ?? ''), false)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('worktree creation debug scenarios retain recoverable checkout failures', async () => {
  await withRadiusHome('debug-recoverable-failure', async () => {
    const repoPath = createRepo('debug-recoverable-failure')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')

      const checkoutFailure = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Checkout Failure',
        debugScenario: 'fail-after-checkout',
      })
      assert.equal(checkoutFailure.success, false)
      const failedWorkspace = listRadiusWorktrees().worktrees[0]
      assert.equal(failedWorkspace?.worktree?.status, 'failed')
      assert.equal(existsSync(failedWorkspace?.rootPath ?? ''), true)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('worktree nicknames must be unique (case-insensitive) across worktrees', async () => {
  await withRadiusHome('duplicate-label', async () => {
    const repoPath = createRepo('duplicate-label')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')

      const first = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Feature X',
        startingState: 'head',
      })
      assert.equal(first.success, true)

      // Same nickname with different casing/spacing must be rejected.
      const duplicate = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: '  feature   x ',
        startingState: 'head',
      })
      assert.equal(duplicate.success, false)
      if (duplicate.success) return
      assert.equal(duplicate.errorType, 'duplicate-label')
      assert.match(duplicate.error, /already exists/i)
      assert.equal(listRadiusWorktrees().worktrees.length, 1)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('concurrent worktree creation reserves duplicate nicknames before preparing', async () => {
  await withRadiusHome('concurrent-duplicate-label', async () => {
    const repoPath = createRepo('concurrent-duplicate-label')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')

      const responses = await Promise.all([
        createRadiusWorktree({
          sourceProjectPath: repoPath,
          label: 'Parallel Feature',
          startingState: 'head',
        }),
        createRadiusWorktree({
          sourceProjectPath: repoPath,
          label: ' parallel   feature ',
          startingState: 'head',
        }),
      ])

      const successful = responses.filter((response) => response.success)
      const duplicates = responses.filter((response) => !response.success && response.errorType === 'duplicate-label')
      assert.equal(successful.length, 1)
      assert.equal(duplicates.length, 1)
      assert.equal(listRadiusWorktrees().worktrees.length, 1)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('concurrent worktree creation allows distinct nicknames', async () => {
  await withRadiusHome('concurrent-distinct-labels', async () => {
    const repoPath = createRepo('concurrent-distinct-labels')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')

      const responses = await Promise.all([
        createRadiusWorktree({
          sourceProjectPath: repoPath,
          label: 'Parallel One',
          startingState: 'head',
        }),
        createRadiusWorktree({
          sourceProjectPath: repoPath,
          label: 'Parallel Two',
          startingState: 'head',
        }),
      ])

      assert.equal(responses.every((response) => response.success), true)
      assert.equal(listRadiusWorktrees().worktrees.length, 2)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('automatic worktree names are reserved for a burst larger than the former retry limit', async () => {
  await withRadiusHome('automatic-burst', async () => {
    const repoPath = createRepo('automatic-burst')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')
      const existing = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: ' PARALLEL   PROJECT_2 ',
      })
      assert.equal(existing.success, true)
      const preparedLabels: string[] = []
      const responses = await Promise.all(Array.from({ length: 12 }, () => createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Parallel Project',
        autoLabel: true,
      }, {
        onPrepared: (workspace) => preparedLabels.push(workspace.label),
      })))

      for (const response of responses) assert.equal(response.success, true, JSON.stringify(response))
      assert.deepEqual(new Set(preparedLabels), new Set(
        Array.from({ length: 12 }, (_, index) => `Parallel Project_${index + 3}`),
      ))
      assert.equal(listRadiusWorktrees().worktrees.length, 13)
      for (const response of responses) {
        if (response.success) assert.ok(preparedLabels.includes(response.workspace.label))
      }
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('concurrent remote-backed creations share configuration writes across source worktrees', async () => {
  await withRadiusHome('remote-concurrent', async () => {
    const repoPath = createRepo('remote-concurrent')
    const remotePath = createRepo('remote-concurrent-upstream')
    const linkedParent = mkdtempSync(path.join(tmpdir(), 'radius-worktree-linked-'))
    const linkedPath = path.join(linkedParent, 'source')
    try {
      writeRepoFile(remotePath, 'tracked.txt', 'remote base\n')
      commitAll(remotePath, 'remote initial commit')
      git(remotePath, ['branch', '-M', 'main'])
      git(repoPath, ['remote', 'add', 'origin', remotePath])
      git(repoPath, ['fetch', 'origin'])
      git(repoPath, ['checkout', '-b', 'main', 'origin/main'])
      git(repoPath, ['worktree', 'add', '--detach', linkedPath, 'HEAD'])

      const responses = await Promise.all(Array.from({ length: 12 }, (_, index) => createRadiusWorktree({
        sourceProjectPath: index % 2 === 0 ? repoPath : linkedPath,
        label: 'Remote Project',
        autoLabel: true,
      })))

      for (const response of responses) assert.equal(response.success, true, JSON.stringify(response))
      assert.equal(listRadiusWorktrees().worktrees.length, 12)
      assert.equal(git(repoPath, ['config', 'remote.pushDefault']).trim(), 'origin')
      assert.equal(git(linkedPath, ['config', 'push.autoSetupRemote']).trim(), 'true')
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
      rmSync(remotePath, { recursive: true, force: true })
      rmSync(linkedParent, { recursive: true, force: true })
    }
  })
})

test('a failed shared configuration write releases waiting worktree creations', async () => {
  await withRadiusHome('config-write-failure', async () => {
    const repoPath = createRepo('config-write-failure')
    const wrapperPath = mkdtempSync(path.join(tmpdir(), 'radius-config-git-wrapper-'))
    const realGitPath = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    const previousPath = process.env.PATH
    const previousRealGit = process.env.RADIUS_TEST_REAL_GIT
    const previousWriteState = process.env.RADIUS_TEST_CONFIG_STATE
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')
      git(repoPath, ['remote', 'add', 'origin', repoPath])
      writeFileSync(path.join(wrapperPath, 'git'), `#!/bin/sh
case " $* " in
  *" config remote.pushDefault "*|*" config push.autoSetupRemote "*)
    if ! mkdir "$RADIUS_TEST_CONFIG_STATE/active" 2>/dev/null; then
      printf 'overlapping config writes' >> "$RADIUS_TEST_CONFIG_STATE/overlap"
      exit 73
    fi
    trap 'rmdir "$RADIUS_TEST_CONFIG_STATE/active"' EXIT
    sleep 0.02
    if mkdir "$RADIUS_TEST_CONFIG_STATE/failed-once" 2>/dev/null; then
      printf 'injected configuration failure' >&2
      exit 42
    fi
    "$RADIUS_TEST_REAL_GIT" "$@"
    exit $?
    ;;
esac
exec "$RADIUS_TEST_REAL_GIT" "$@"
`)
      chmodSync(path.join(wrapperPath, 'git'), 0o755)
      process.env.PATH = `${wrapperPath}${path.delimiter}${previousPath ?? ''}`
      process.env.RADIUS_TEST_REAL_GIT = realGitPath
      process.env.RADIUS_TEST_CONFIG_STATE = wrapperPath

      const responses = await Promise.all(Array.from({ length: 4 }, () => createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Config Failure',
        autoLabel: true,
        startingRef: 'HEAD',
      })))
      const failures = responses.filter((response) => !response.success)
      assert.equal(failures.length, 1, JSON.stringify(responses))
      assert.match(failures[0].error, /injected configuration failure/)
      assert.equal(existsSync(path.join(wrapperPath, 'overlap')), false)
      assert.equal(listRadiusWorktrees().worktrees.length, 3)

      const next = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Config Failure',
        autoLabel: true,
        startingRef: 'HEAD',
      })
      assert.equal(next.success, true, JSON.stringify(next))
      assert.equal(listRadiusWorktrees().worktrees.length, 4)
    } finally {
      restoreEnvironmentVariable('PATH', previousPath)
      restoreEnvironmentVariable('RADIUS_TEST_REAL_GIT', previousRealGit)
      restoreEnvironmentVariable('RADIUS_TEST_CONFIG_STATE', previousWriteState)
      rmSync(repoPath, { recursive: true, force: true })
      rmSync(wrapperPath, { recursive: true, force: true })
    }
  })
})

test('rename updates a Radius-managed worktree label without moving the worktree path', async () => {
  await withRadiusHome('rename-label', async () => {
    const repoPath = createRepo('rename-label')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')

      const response = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Original Label',
        startingState: 'head',
      })
      assert.equal(response.success, true)
      if (!response.success) return
      const originalPath = response.workspace.rootPath

      const rename = renameRadiusWorktree({
        workspaceId: response.workspace.id,
        label: '  Better   Label  ',
      })
      assert.equal(rename.success, true)
      if (!rename.success) return

      assert.equal(rename.workspace.label, 'Better Label')
      assert.equal(rename.workspace.rootPath, originalPath)
      assert.equal(rename.workspace.worktree?.path, response.workspace.worktree?.path)
      assert.equal(listRadiusWorktrees().worktrees[0]?.label, 'Better Label')
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('rename rejects duplicate worktree nicknames', async () => {
  await withRadiusHome('rename-duplicate-label', async () => {
    const repoPath = createRepo('rename-duplicate-label')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')

      const first = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Feature One',
        startingState: 'head',
      })
      const second = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Feature Two',
        startingState: 'head',
      })
      assert.equal(first.success, true)
      assert.equal(second.success, true)
      if (!first.success || !second.success) return

      const duplicate = renameRadiusWorktree({
        workspaceId: second.workspace.id,
        label: ' feature   one ',
      })
      assert.equal(duplicate.success, false)
      if (duplicate.success) return
      assert.equal(duplicate.errorType, 'duplicate-label')
      assert.equal(listRadiusWorktrees().worktrees.find((record) => record.id === second.workspace.id)?.label, 'Feature Two')
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('default creation uses HEAD and does not copy dirty source state', async () => {
  await withRadiusHome('head-default', async () => {
    const repoPath = createRepo('head-default')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')
      writeRepoFile(repoPath, 'tracked.txt', 'dirty\n')
      writeRepoFile(repoPath, 'new.txt', 'untracked\n')

      const response = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Head Copy',
      })

      assert.equal(response.success, true)
      if (!response.success) return

      assert.equal(response.workspace.worktree?.startingState, 'head')
      assert.equal(readFileSync(path.join(response.workspace.rootPath, 'tracked.txt'), 'utf8'), 'base\n')
      assert.equal(existsSync(path.join(response.workspace.rootPath, 'new.txt')), false)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('project settings select ignored files, base ref, and setup lifecycle state', async () => {
  await withRadiusHome('project-settings', async () => {
    const repoPath = createRepo('project-settings')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      writeRepoFile(repoPath, '.gitignore', '.env.local\n.radius/settings.local.toml\n')
      writeRepoFile(repoPath, '.radius/settings.toml', [
        'version = 1',
        '',
        '[files]',
        'include = [".env.local"]',
        '',
        '[git]',
        'base_ref = "HEAD"',
        'remote = "origin"',
        'push_auto_setup_remote = true',
        '',
        '[scripts]',
        'setup = "pnpm install"',
        '',
      ].join('\n'))
      commitAll(repoPath, 'initial commit')
      writeRepoFile(repoPath, '.env.local', 'TOKEN=local-only\n')
      writeRepoFile(repoPath, '.radius/settings.local.toml', 'version = 1\n')

      const response = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Configured Worktree',
      })
      assert.equal(response.success, true)
      if (!response.success) return

      assert.equal(response.workspace.worktree?.startingRef, 'HEAD')
      assert.equal(response.workspace.worktree?.setup?.status, 'pending')
      assert.equal(
        readFileSync(path.join(response.workspace.rootPath, '.env.local'), 'utf8'),
        'TOKEN=local-only\n',
      )
      assert.equal(existsSync(path.join(response.workspace.rootPath, '.radius/settings.local.toml')), false)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('configured branch creation fetches and uses the latest remote commit without changing the source checkout', async () => {
  await withRadiusHome('remote-configured-branch', async () => {
    const remotePath = createRepo('remote-configured-bare')
    const seedPath = createRepo('remote-configured-seed')
    const cloneParent = mkdtempSync(path.join(tmpdir(), 'radius-worktree-remote-configured-clone-'))
    const repoPath = path.join(cloneParent, 'project')
    try {
      rmSync(remotePath, { recursive: true, force: true })
      mkdirSync(remotePath, { recursive: true })
      git(remotePath, ['init', '--bare'])

      writeRepoFile(seedPath, 'tracked.txt', 'remote v1\n')
      commitAll(seedPath, 'remote v1')
      git(seedPath, ['branch', '-M', 'main'])
      git(seedPath, ['remote', 'add', 'origin', remotePath])
      git(seedPath, ['push', '-u', 'origin', 'main'])
      git(remotePath, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
      git(cloneParent, ['clone', remotePath, repoPath])
      git(repoPath, ['config', 'user.name', 'Radius Test'])
      git(repoPath, ['config', 'user.email', 'radius-test@example.com'])
      const staleSourceHead = git(repoPath, ['rev-parse', 'HEAD']).trim()

      writeRepoFile(seedPath, 'tracked.txt', 'remote v2\n')
      const latestRemoteHead = commitAll(seedPath, 'remote v2')
      git(seedPath, ['push', 'origin', 'main'])
      writeRepoFile(repoPath, 'tracked.txt', 'dirty local source\n')
      writeRepoFile(repoPath, '.radius/settings.local.toml', [
        'version = 1',
        '[git]',
        'base_ref = "main"',
        'remote = "origin"',
        '',
      ].join('\n'))

      const response = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Latest Configured Branch',
      })

      assert.equal(response.success, true)
      if (!response.success) return
      assert.equal(response.workspace.worktree?.startingRef, 'origin/main')
      assert.equal(git(response.workspace.rootPath, ['rev-parse', 'HEAD']).trim(), latestRemoteHead)
      assert.equal(readFileSync(path.join(response.workspace.rootPath, 'tracked.txt'), 'utf8'), 'remote v2\n')
      assert.equal(git(repoPath, ['rev-parse', 'HEAD']).trim(), staleSourceHead)
      assert.equal(readFileSync(path.join(repoPath, 'tracked.txt'), 'utf8'), 'dirty local source\n')
    } finally {
      rmSync(remotePath, { recursive: true, force: true })
      rmSync(seedPath, { recursive: true, force: true })
      rmSync(cloneParent, { recursive: true, force: true })
    }
  })
})

test('GitHub remote sync retries stored credentials when an environment token is rejected', async () => {
  await withRadiusHome('github-token-fallback', async () => {
    const repoPath = createRepo('github-token-fallback')
    const wrapperPath = mkdtempSync(path.join(tmpdir(), 'radius-git-wrapper-'))
    const gitLogPath = path.join(wrapperPath, 'calls.log')
    const gitWrapperPath = path.join(wrapperPath, 'git')
    const realGitPath = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    const previousEnvironment = {
      GH_TOKEN: process.env.GH_TOKEN,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN,
      GH_ENTERPRISE_TOKEN: process.env.GH_ENTERPRISE_TOKEN,
      GITHUB_ENTERPRISE_TOKEN: process.env.GITHUB_ENTERPRISE_TOKEN,
      PATH: process.env.PATH,
      RADIUS_TEST_GIT_LOG: process.env.RADIUS_TEST_GIT_LOG,
      RADIUS_TEST_REAL_GIT: process.env.RADIUS_TEST_REAL_GIT,
      RADIUS_TEST_REMOTE_COMMIT: process.env.RADIUS_TEST_REMOTE_COMMIT,
    }
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'remote branch\n')
      const remoteCommit = commitAll(repoPath, 'remote commit')
      git(repoPath, ['branch', '-M', 'main'])
      git(repoPath, ['remote', 'add', 'origin', 'https://github.com/example/private.git'])
      writeRepoFile(repoPath, '.radius/settings.local.toml', [
        'version = 1',
        '[git]',
        'base_ref = "main"',
        'remote = "origin"',
        '',
      ].join('\n'))
      writeFileSync(gitWrapperPath, `#!/bin/sh
case " $* " in
  *" ls-remote --symref origin HEAD "*)
    if [ -n "\${GH_TOKEN:-}\${GITHUB_TOKEN:-}\${GH_ENTERPRISE_TOKEN:-}\${GITHUB_ENTERPRISE_TOKEN:-}" ]; then
      printf 'ls-remote:token\\n' >> "$RADIUS_TEST_GIT_LOG"
      printf 'remote: Invalid username or token.\\n' >&2
      exit 128
    fi
    printf 'ls-remote:stored\\n' >> "$RADIUS_TEST_GIT_LOG"
    printf 'ref: refs/heads/main\\tHEAD\\n%s\\tHEAD\\n' "$RADIUS_TEST_REMOTE_COMMIT"
    exit 0
    ;;
  *" fetch --prune --no-tags origin "*)
    if [ -n "\${GH_TOKEN:-}\${GITHUB_TOKEN:-}\${GH_ENTERPRISE_TOKEN:-}\${GITHUB_ENTERPRISE_TOKEN:-}" ]; then
      printf 'fetch:token\\n' >> "$RADIUS_TEST_GIT_LOG"
      exit 128
    fi
    printf 'fetch:stored\\n' >> "$RADIUS_TEST_GIT_LOG"
    exec "$RADIUS_TEST_REAL_GIT" -C "$2" update-ref refs/remotes/origin/main "$RADIUS_TEST_REMOTE_COMMIT"
    ;;
esac
exec "$RADIUS_TEST_REAL_GIT" "$@"
`, 'utf8')
      chmodSync(gitWrapperPath, 0o755)

      process.env.PATH = `${wrapperPath}:${previousEnvironment.PATH ?? ''}`
      process.env.GH_TOKEN = 'expired-token'
      delete process.env.GITHUB_TOKEN
      delete process.env.GH_ENTERPRISE_TOKEN
      delete process.env.GITHUB_ENTERPRISE_TOKEN
      process.env.RADIUS_TEST_GIT_LOG = gitLogPath
      process.env.RADIUS_TEST_REAL_GIT = realGitPath
      process.env.RADIUS_TEST_REMOTE_COMMIT = remoteCommit

      const response = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Stored Credential Fallback',
      })

      assert.equal(response.success, true)
      if (!response.success) return
      assert.equal(response.workspace.worktree?.startingRef, 'origin/main')
      assert.equal(git(response.workspace.rootPath, ['rev-parse', 'HEAD']).trim(), remoteCommit)
      assert.deepEqual(readFileSync(gitLogPath, 'utf8').trim().split('\n'), [
        'ls-remote:token',
        'ls-remote:stored',
        'fetch:stored',
      ])
    } finally {
      for (const [name, value] of Object.entries(previousEnvironment)) {
        restoreEnvironmentVariable(name, value)
      }
      rmSync(repoPath, { recursive: true, force: true })
      rmSync(wrapperPath, { recursive: true, force: true })
    }
  })
})

test('GitHub auth recovery dev mode deterministically injects one remote failure', async () => {
  await withRadiusHome('github-auth-test-mode', async () => {
    const repoPath = createRepo('github-auth-test-mode')
    const previousMode = process.env.RADIUS_GITHUB_CLI_TEST_MODE
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'cached branch\n')
      const cachedCommit = commitAll(repoPath, 'cached commit')
      git(repoPath, ['branch', '-M', 'main'])
      git(repoPath, ['remote', 'add', 'origin', 'https://github.com/example/private.git'])
      git(repoPath, ['update-ref', 'refs/remotes/origin/main', cachedCommit])
      writeRepoFile(repoPath, '.radius/settings.local.toml', [
        'version = 1',
        '[git]',
        'base_ref = "main"',
        'remote = "origin"',
        '',
      ].join('\n'))
      process.env.RADIUS_GITHUB_CLI_TEST_MODE = 'missing'
      _resetGitHubAuthTestFailureForTests()

      const response = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Injected GitHub Failure',
      })

      assert.equal(response.success, false)
      if (response.success) return
      assert.equal(response.errorType, 'remote-sync-failed')
      assert.equal(response.remoteHttpsHostname, 'github.com')
      assert.equal(response.localFallbackRef, 'origin/main')
      assert.match(response.error, /Invalid username or token/)
    } finally {
      restoreEnvironmentVariable('RADIUS_GITHUB_CLI_TEST_MODE', previousMode)
      _resetGitHubAuthTestFailureForTests()
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('remote sync failures expose a cached ref that can be used only through explicit local fallback', async () => {
  await withRadiusHome('remote-sync-fallback', async () => {
    const remotePath = createRepo('remote-sync-fallback-bare')
    const seedPath = createRepo('remote-sync-fallback-seed')
    const cloneParent = mkdtempSync(path.join(tmpdir(), 'radius-worktree-remote-sync-fallback-clone-'))
    const repoPath = path.join(cloneParent, 'project')
    try {
      rmSync(remotePath, { recursive: true, force: true })
      mkdirSync(remotePath, { recursive: true })
      git(remotePath, ['init', '--bare'])

      writeRepoFile(seedPath, 'tracked.txt', 'cached remote copy\n')
      const cachedRemoteHead = commitAll(seedPath, 'cached remote commit')
      git(seedPath, ['branch', '-M', 'main'])
      git(seedPath, ['remote', 'add', 'origin', remotePath])
      git(seedPath, ['push', '-u', 'origin', 'main'])
      git(remotePath, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
      git(cloneParent, ['clone', remotePath, repoPath])
      writeRepoFile(repoPath, '.radius/settings.local.toml', [
        'version = 1',
        '[git]',
        'base_ref = "main"',
        'remote = "origin"',
        '',
      ].join('\n'))
      rmSync(remotePath, { recursive: true, force: true })

      const request = {
        requestId: '6b85a4d5-26a2-4f2b-9ea5-82b006ed6929',
        sourceProjectPath: repoPath,
        label: 'Needs Remote Access',
      }
      const preparedWorkspaces: BrowserShellWorkspaceRecord[] = []
      const failed = await createRadiusWorktree(request, {
        onPrepared: (workspace) => preparedWorkspaces.push(workspace),
      })
      assert.equal(failed.success, false)
      if (failed.success) return
      assert.equal(failed.errorType, 'remote-sync-failed')
      assert.equal(failed.remote, 'origin')
      assert.equal(failed.remoteHttpsHostname, null)
      assert.equal(failed.requestedRef, 'main')
      assert.equal(failed.localFallbackRef, 'origin/main')
      assert.equal(listRadiusWorktrees().worktrees.length, 0)

      const continued = await createRadiusWorktree(request, {
        allowStaleRemote: true,
        onPrepared: (workspace) => preparedWorkspaces.push(workspace),
      })
      assert.equal(continued.success, true)
      if (!continued.success) return
      assert.equal(preparedWorkspaces.length, 2)
      assert.equal(preparedWorkspaces[0]?.worktree?.status, 'creating')
      assert.equal(preparedWorkspaces[1]?.worktree?.status, 'creating')
      assert.equal(preparedWorkspaces[0]?.id, preparedWorkspaces[1]?.id)
      assert.equal(preparedWorkspaces[0]?.rootPath, preparedWorkspaces[1]?.rootPath)
      assert.equal(continued.workspace.id, preparedWorkspaces[0]?.id)
      assert.equal(continued.workspace.rootPath, preparedWorkspaces[0]?.rootPath)
      assert.equal(continued.workspace.worktree?.startingRef, 'origin/main')
      assert.equal(git(continued.workspace.rootPath, ['rev-parse', 'HEAD']).trim(), cachedRemoteHead)
    } finally {
      rmSync(remotePath, { recursive: true, force: true })
      rmSync(seedPath, { recursive: true, force: true })
      rmSync(cloneParent, { recursive: true, force: true })
    }
  })
})

test('auto-detected creation follows the current remote HEAD instead of a stale local origin HEAD', async () => {
  await withRadiusHome('remote-default-branch', async () => {
    const remotePath = createRepo('remote-default-bare')
    const seedPath = createRepo('remote-default-seed')
    const cloneParent = mkdtempSync(path.join(tmpdir(), 'radius-worktree-remote-default-clone-'))
    const repoPath = path.join(cloneParent, 'project')
    try {
      rmSync(remotePath, { recursive: true, force: true })
      mkdirSync(remotePath, { recursive: true })
      git(remotePath, ['init', '--bare'])

      writeRepoFile(seedPath, 'tracked.txt', 'main branch\n')
      commitAll(seedPath, 'main commit')
      git(seedPath, ['branch', '-M', 'main'])
      git(seedPath, ['remote', 'add', 'origin', remotePath])
      git(seedPath, ['push', '-u', 'origin', 'main'])
      git(remotePath, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
      git(cloneParent, ['clone', remotePath, repoPath])

      git(seedPath, ['checkout', '-b', 'nightly'])
      writeRepoFile(seedPath, 'tracked.txt', 'nightly branch\n')
      const latestRemoteHead = commitAll(seedPath, 'nightly commit')
      git(seedPath, ['push', '-u', 'origin', 'nightly'])
      git(remotePath, ['symbolic-ref', 'HEAD', 'refs/heads/nightly'])
      assert.equal(git(repoPath, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).trim(), 'origin/main')

      const response = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Current Remote Default',
      })

      assert.equal(response.success, true)
      if (!response.success) return
      assert.equal(response.workspace.worktree?.startingRef, 'origin/nightly')
      assert.equal(git(response.workspace.rootPath, ['rev-parse', 'HEAD']).trim(), latestRemoteHead)
      assert.equal(readFileSync(path.join(response.workspace.rootPath, 'tracked.txt'), 'utf8'), 'nightly branch\n')
    } finally {
      rmSync(remotePath, { recursive: true, force: true })
      rmSync(seedPath, { recursive: true, force: true })
      rmSync(cloneParent, { recursive: true, force: true })
    }
  })
})

test('a failing archive script blocks worktree deletion', async () => {
  await withRadiusHome('archive-script', async () => {
    const repoPath = createRepo('archive-script')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      writeRepoFile(repoPath, '.radius/settings.toml', [
        'version = 1',
        '[scripts]',
        'archive = "printf attempted > archive-attempted; exit 23"',
        '',
      ].join('\n'))
      commitAll(repoPath, 'initial commit')
      const created = await createRadiusWorktree({ sourceProjectPath: repoPath, label: 'Archive Failure' })
      assert.equal(created.success, true)
      if (!created.success) return

      const deleted = await deleteRadiusWorktree({ workspaceId: created.workspace.id })
      assert.equal(deleted.success, false)
      assert.equal(existsSync(created.workspace.rootPath), true)
      assert.equal(existsSync(path.join(created.workspace.rootPath, 'archive-attempted')), true)
      assert.equal(
        listRadiusWorktrees().worktrees.find((record) => record.id === created.workspace.id)?.worktree?.status,
        'failed',
      )
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('lowercase head starting refs are normalized to HEAD', async () => {
  await withRadiusHome('lower-head', async () => {
    const repoPath = createRepo('lower-head')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')

      const response = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Lowercase Head',
        startingRef: 'head',
      })

      assert.equal(response.success, true)
      if (!response.success) return
      assert.equal(response.workspace.worktree?.startingRef, 'HEAD')
      assert.equal(readFileSync(path.join(response.workspace.rootPath, 'tracked.txt'), 'utf8'), 'base\n')
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('unborn repositories return a friendly invalid HEAD error without leaking directories', async () => {
  await withRadiusHome('unborn', async (radiusHome) => {
    const repoPath = createRepo('unborn')
    try {
      const response = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Unborn Head',
      })

      assert.equal(response.success, false)
      if (response.success) return
      assert.equal(response.errorType, 'invalid-starting-ref')
      assert.match(response.error, /no HEAD commit/i)
      assert.equal(listRadiusWorktrees().worktrees.length, 0)

      // A failed ref check must not leave an orphaned allocation directory.
      const worktreesRoot = path.join(radiusHome, 'worktrees')
      const leakedDirs = existsSync(worktreesRoot)
        ? readdirSync(worktreesRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory())
        : []
      assert.deepEqual(leakedDirs, [])
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('working-tree state copies tracked, staged, and untracked files without touching the source index', async () => {
  await withRadiusHome('dirty', async () => {
    const repoPath = createRepo('dirty')
    try {
      writeRepoFile(repoPath, '.gitignore', 'ignored.log\n')
      writeRepoFile(repoPath, 'tracked.txt', 'base tracked\n')
      writeRepoFile(repoPath, 'staged.txt', 'base staged\n')
      commitAll(repoPath, 'initial commit')

      writeRepoFile(repoPath, 'tracked.txt', 'dirty tracked\n')
      writeRepoFile(repoPath, 'staged.txt', 'staged index\n')
      git(repoPath, ['add', 'staged.txt'])
      writeRepoFile(repoPath, 'staged.txt', 'dirty staged worktree\n')
      writeRepoFile(repoPath, 'new.txt', 'new file\n')
      writeRepoFile(repoPath, 'ignored.log', 'ignored\n')

      const statusBefore = git(repoPath, ['status', '--porcelain=v1'])
      const response = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Dirty Copy',
        startingState: 'working-tree',
      })
      const statusAfter = git(repoPath, ['status', '--porcelain=v1'])

      assert.equal(response.success, true)
      assert.equal(statusAfter, statusBefore)
      if (!response.success) return

      const workspaceRoot = response.workspace.rootPath
      assert.equal(readFileSync(path.join(workspaceRoot, 'tracked.txt'), 'utf8'), 'dirty tracked\n')
      assert.equal(readFileSync(path.join(workspaceRoot, 'staged.txt'), 'utf8'), 'dirty staged worktree\n')
      assert.equal(readFileSync(path.join(workspaceRoot, 'new.txt'), 'utf8'), 'new file\n')
      assert.equal(existsSync(path.join(workspaceRoot, 'ignored.log')), false)
      assert.match(statusAfter, / M tracked\.txt/)
      assert.match(statusAfter, /MM staged\.txt/)
      assert.match(statusAfter, /\?\? new\.txt/)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('patch conflicts leave a failed worktree record for recovery', async () => {
  await withRadiusHome('failed', async () => {
    const repoPath = createRepo('failed')
    try {
      writeRepoFile(repoPath, 'file.txt', 'base\n')
      const baseRef = commitAll(repoPath, 'base commit')
      writeRepoFile(repoPath, 'file.txt', 'head\n')
      commitAll(repoPath, 'head commit')
      writeRepoFile(repoPath, 'file.txt', 'dirty\n')

      const response = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Conflicting Copy',
        startingRef: baseRef,
        startingState: 'working-tree',
      })

      assert.equal(response.success, false)
      if (response.success) return
      assert.equal(response.errorType, 'git-command-failed')

      const worktrees = listRadiusWorktrees().worktrees
      assert.equal(worktrees.length, 1)
      assert.equal(worktrees[0]?.worktree?.status, 'failed')
      assert.equal(worktrees[0]?.worktree?.createdBy, 'radius')
      assert.equal(worktrees[0]?.worktree?.startingState, 'working-tree')
      assert.equal(typeof worktrees[0]?.worktree?.errorMessage, 'string')
      assert.ok(worktrees[0]?.worktree?.path)
      assert.equal(existsSync(worktrees[0]!.worktree!.path), true)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('delete removes a Radius-managed Git worktree and its metadata', async () => {
  await withRadiusHome('delete', async () => {
    const repoPath = createRepo('delete')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')

      const response = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Delete Me',
        startingState: 'head',
      })
      assert.equal(response.success, true)
      if (!response.success) return

      const worktreePath = response.workspace.worktree?.path
      assert.ok(worktreePath)
      assert.equal(existsSync(worktreePath), true)

      const deleteResponse = await deleteRadiusWorktree({ workspaceId: response.workspace.id })
      assert.equal(deleteResponse.success, true)
      assert.equal(existsSync(worktreePath), false)
      assert.equal(listRadiusWorktrees().worktrees.length, 0)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('session archive snapshots dirty state, removes the worktree, and restores it', async () => {
  await withRadiusHome('archive-session', async (radiusHome) => {
    const repoPath = createRepo('archive-session')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      writeRepoFile(repoPath, 'staged.txt', 'base staged\n')
      commitAll(repoPath, 'initial commit')

      const created = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Session History',
        origin: 'session',
      })
      assert.equal(created.success, true)
      if (!created.success) return
      const originalPath = created.workspace.rootPath
      writeRepoFile(originalPath, 'tracked.txt', 'dirty tracked\n')
      writeRepoFile(originalPath, 'staged.txt', 'staged change\n')
      git(originalPath, ['add', 'staged.txt'])
      writeRepoFile(originalPath, 'untracked.txt', 'dirty untracked\n')

      const archived = await archiveRadiusWorktreeForHistory({
        workspaceId: created.workspace.id,
      })
      assert.equal(archived.success, true)
      if (!archived.success) return
      assert.equal(archived.worktreeRemoved, true)
      const snapshotId = archived.snapshotId
      assert.ok(snapshotId)
      assert.equal(existsSync(originalPath), false)
      assert.equal(listRadiusWorktrees().worktrees.length, 0)
      assert.equal(
        git(repoPath, ['rev-parse', `refs/radius/archives/${snapshotId}`]).trim().length,
        40,
      )
      assert.equal(
        existsSync(path.join(radiusHome, 'worktrees', 'archives', `${snapshotId}.json`)),
        true,
      )

      const restored = await restoreRadiusWorktreeFromHistory(snapshotId)
      assert.equal(restored.success, true)
      if (!restored.success) return
      assert.equal(restored.workspace.worktree?.origin, 'session')
      assert.equal(readFileSync(path.join(restored.workspace.rootPath, 'tracked.txt'), 'utf8'), 'dirty tracked\n')
      assert.equal(readFileSync(path.join(restored.workspace.rootPath, 'staged.txt'), 'utf8'), 'staged change\n')
      assert.equal(readFileSync(path.join(restored.workspace.rootPath, 'untracked.txt'), 'utf8'), 'dirty untracked\n')
      const restoredStatus = git(restored.workspace.rootPath, ['status', '--porcelain=v1'])
      assert.match(restoredStatus, /^ M tracked\.txt$/m)
      assert.match(restoredStatus, /^M {2}staged\.txt$/m)
      assert.match(restoredStatus, /^\?\? untracked\.txt$/m)
      assert.throws(() => git(repoPath, ['show-ref', '--verify', `refs/radius/archives/${snapshotId}`]))
      assert.equal(
        existsSync(path.join(radiusHome, 'worktrees', 'archives', `${snapshotId}.json`)),
        false,
      )
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('startDeletingRadiusWorktree returns after queuing deletion and exposes completion', async () => {
  await withRadiusHome('start-delete', async () => {
    const repoPath = createRepo('start-delete')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')

      const response = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Delete In Background',
        startingState: 'head',
      })
      assert.equal(response.success, true)
      if (!response.success) return

      const worktreePath = response.workspace.worktree?.path
      assert.ok(worktreePath)

      const deletion = startDeletingRadiusWorktree({ workspaceId: response.workspace.id })
      assert.equal(deletion.response.success, true)
      assert.ok(deletion.completion)

      const completion = await deletion.completion
      assert.equal(completion.success, true)
      assert.equal(existsSync(worktreePath), false)
      assert.equal(listRadiusWorktrees().worktrees.length, 0)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('cleanup keeps protected worktrees and prunes older ownerless ready session worktrees over the keep count', async () => {
  await withRadiusHome('cleanup', async () => {
    const repoPath = createRepo('cleanup')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')

      for (let index = 0; index < 11; index += 1) {
        const response = await createRadiusWorktree({
          sourceProjectPath: repoPath,
          label: `Cleanup ${index}`,
          startingState: 'head',
          origin: 'session',
        })
        assert.equal(response.success, true)
      }
      _clearNewbornWorktreeProtectionsForTests()

      const protectedWorkspace = listRadiusWorktrees().worktrees.at(-1)
      assert.ok(protectedWorkspace)
      const protectedCleanup = await cleanupRadiusWorktrees({
        protectedRootPaths: [protectedWorkspace.rootPath],
      })
      assert.equal(protectedCleanup.deletedCount, 0)
      assert.equal(listRadiusWorktrees().worktrees.length, 11)

      updateRadiusWorktreeSetupStatus({
        projectPath: protectedWorkspace.rootPath,
        status: 'running',
      })
      const runningCleanup = await cleanupRadiusWorktrees()
      assert.equal(runningCleanup.deletedCount, 0)
      assert.equal(listRadiusWorktrees().worktrees.length, 11)

      updateRadiusWorktreeSetupStatus({
        projectPath: protectedWorkspace.rootPath,
        status: 'interrupted',
      })
      const idle = { stoppedCount: 0, remainingCount: 0 }
      setWorkspaceActivityOwners({
        tabs: { hasActive: () => false, stop: async () => undefined },
        setup: { hasActive: () => false, stop: async () => undefined },
        terminal: {
          hasActiveProject: (projectPath) => projectPath === protectedWorkspace.rootPath,
          stopProject: async () => idle,
        },
        chat: { hasActiveProject: () => false, stopProject: async () => idle },
        claude: { hasActiveProject: () => false, stopProject: async () => idle },
        projectGit: {
          hasActiveProjectGitChangeWatch: () => false,
          closeProjectGitChangeWatches: async () => 0,
        },
      })
      const activeCleanup = await cleanupRadiusWorktrees()
      assert.equal(activeCleanup.deletedCount, 0)
      assert.equal(listRadiusWorktrees().worktrees.length, 11)
      setWorkspaceActivityOwners(null)

      const cleanup = await cleanupRadiusWorktrees()
      assert.equal(cleanup.deletedCount, 1)
      const remaining = listRadiusWorktrees().worktrees
      assert.equal(remaining.length, 10)
      assert.equal(remaining.every((record) => record.worktree?.status === 'ready'), true)
    } finally {
      setWorkspaceActivityOwners(null)
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('cleanup preserves uncommitted work, including files created after deletion is queued', async () => {
  await withRadiusHome('cleanup-dirty', async () => {
    const repoPath = createRepo('cleanup-dirty')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')
      git(repoPath, ['config', 'status.showUntrackedFiles', 'no'])

      // Five pruning candidates followed by the ten most recent sessions.
      const sessions: BrowserShellWorkspaceRecord[] = []
      for (let index = 0; index < 15; index += 1) {
        const created = await createRadiusWorktree({
          sourceProjectPath: repoPath,
          label: `Session ${index}`,
          origin: 'session',
        })
        assert.ok(created.success)
        sessions.push(created.workspace)
      }
      const [modified, staged, untracked, late, clean] = sessions
      writeRepoFile(modified.rootPath, 'tracked.txt', 'edited\n')
      writeRepoFile(staged.rootPath, 'tracked.txt', 'staged\n')
      git(staged.rootPath, ['add', 'tracked.txt'])
      writeRepoFile(untracked.rootPath, 'notes/new.txt', 'untracked\n')
      const queued = new Set<string>()
      setWorktreeDeletionAcceptedListener(({ workspaceId }) => {
        queued.add(workspaceId)
        if (workspaceId === late.id) writeRepoFile(late.rootPath, 'late.txt', 'late edit\n')
      })
      _clearNewbornWorktreeProtectionsForTests()

      assert.deepEqual(await cleanupRadiusWorktrees(), { deletedCount: 1, keptCount: 14 })
      assert.deepEqual(queued, new Set([late.id, clean.id]))
      assert.equal(existsSync(clean.rootPath), false)
      assert.equal(readFileSync(path.join(modified.rootPath, 'tracked.txt'), 'utf8'), 'edited\n')
      assert.equal(git(staged.rootPath, ['show', ':tracked.txt']), 'staged\n')
      assert.equal(readFileSync(path.join(untracked.rootPath, 'notes/new.txt'), 'utf8'), 'untracked\n')
      assert.equal(readFileSync(path.join(late.rootPath, 'late.txt'), 'utf8'), 'late edit\n')
      const remaining = listRadiusWorktrees().worktrees
      for (const { id, rootPath } of [modified, staged, untracked, late]) {
        assert.equal(remaining.find(record => record.id === id)?.worktree?.status, 'ready')
        assert.equal(canOpenWorktreeTab({ workspaceId: id, rootPath }), true)
      }
    } finally {
      setWorktreeDeletionAcceptedListener(null)
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('cleanup never prunes user-saved worktrees, even beyond the keep count', async () => {
  await withRadiusHome('cleanup-user', async () => {
    const repoPath = createRepo('cleanup-user')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')

      for (let index = 0; index < 12; index += 1) {
        // Default origin is user-saved; these are "permanent" worktrees.
        const response = await createRadiusWorktree({
          sourceProjectPath: repoPath,
          label: `Saved ${index}`,
          startingState: 'head',
        })
        assert.equal(response.success, true)
        if (!response.success) return
        assert.equal(response.workspace.worktree?.origin, 'user')
      }
      _clearNewbornWorktreeProtectionsForTests()

      const cleanup = await cleanupRadiusWorktrees()
      assert.equal(cleanup.deletedCount, 0)
      assert.equal(listRadiusWorktrees().worktrees.length, 12)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('cleanup does not resurrect a worktree deleted while it was awaiting Git removal', async () => {
  await withRadiusHome('cleanup-race', async () => {
    const repoPath = createRepo('cleanup-race')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')

      // 20 session worktrees keep 10 and prune the oldest 10. The single
      // explicit delete below finishes well before cleanup's 10 sequential Git
      // removals, so cleanup's final write lands after the record is gone —
      // exactly the ordering that a stale pre-await snapshot would resurrect.
      for (let index = 0; index < 20; index += 1) {
        const response = await createRadiusWorktree({
          sourceProjectPath: repoPath,
          label: `Race ${index}`,
          startingState: 'head',
          origin: 'session',
        })
        assert.equal(response.success, true)
      }
      _clearNewbornWorktreeProtectionsForTests()

      // Explicitly delete one of the kept (newest) worktrees — not a cleanup
      // prune candidate — while cleanup is mid-flight.
      const explicitlyDeleted = listRadiusWorktrees().worktrees[0]
      assert.ok(explicitlyDeleted)
      const deletedPath = explicitlyDeleted.worktree?.path
      assert.ok(deletedPath)

      // Start cleanup first so it captures its snapshot before the explicit
      // delete removes the record, then let the explicit delete settle.
      const cleanupPromise = cleanupRadiusWorktrees()
      const deletion = await deleteRadiusWorktree({ workspaceId: explicitlyDeleted.id })
      assert.equal(deletion.success, true)
      const cleanup = await cleanupPromise
      assert.equal(cleanup.deletedCount, 10)

      // The explicitly deleted worktree must stay gone from metadata and disk.
      const remaining = listRadiusWorktrees().worktrees
      assert.equal(remaining.some((record) => record.id === explicitlyDeleted.id), false)
      assert.equal(existsSync(deletedPath), false)
      assert.equal(remaining.length, 9)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})

test('a corrupt primary metadata file falls back to the atomic backup', async () => {
  await withRadiusHome('backup', async (radiusHome) => {
    const repoPath = createRepo('backup')
    try {
      writeRepoFile(repoPath, 'tracked.txt', 'base\n')
      commitAll(repoPath, 'initial commit')

      const response = await createRadiusWorktree({
        sourceProjectPath: repoPath,
        label: 'Backed Up',
        startingState: 'head',
      })
      assert.equal(response.success, true)
      if (!response.success) return

      const metadataFile = path.join(radiusHome, 'worktrees', 'worktrees.json')
      const backupFile = `${metadataFile}.bak`
      assert.equal(existsSync(backupFile), true)

      // Corrupt the primary; the backup must keep records readable.
      writeFileSync(metadataFile, '{ not valid json', 'utf8')
      const worktrees = listRadiusWorktrees().worktrees
      assert.equal(worktrees.length, 1)
      assert.equal(worktrees[0]?.id, response.workspace.id)
    } finally {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })
})
