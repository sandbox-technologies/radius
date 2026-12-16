import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { GitCommandError, runGitMutation } from '../../src/main/lib/project-git/git-mutation.ts'

const posixOnly = { skip: process.platform === 'win32' }

test('runGitMutation stops Git and its hook together when the limit is reached', posixOnly, async () => {
  const repo = createDirtyRepo()
  try {
    // The trap makes the hook outlive a polite stop, as a busy script might.
    writeHook(repo, 'pre-commit', 'trap "" TERM\necho started\necho $$ > .git/hook-pid\nsleep 3\necho late >> file.txt')

    const error = await runGitMutation(repo, ['commit', '-am', 'Never finishes'], { timeoutMs: 500 })
      .then(() => assert.fail('the commit should have been stopped'), (reason: unknown) => reason)

    assert.ok(error instanceof GitCommandError)
    assert.match(error.output, /^Git commit took too long and was stopped\./)
    assert.match(error.output, /started/)
    const hookPid = Number(readFileSync(join(repo, '.git', 'hook-pid'), 'utf8'))
    assert.throws(() => process.kill(hookPid, 0), { code: 'ESRCH' })
    assert.equal(readFileSync(join(repo, 'file.txt'), 'utf8'), 'changed\n')
    assert.equal(gitOutput(repo, ['log', '--pretty=%s']), 'Initial commit')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('runGitMutation leaves the repository usable after stopping Git', posixOnly, async () => {
  const repo = createDirtyRepo()
  try {
    writeHook(repo, 'pre-commit', 'sleep 3')
    await assert.rejects(runGitMutation(repo, ['commit', '-am', 'Stopped'], { timeoutMs: 500 }), GitCommandError)

    assert.equal(existsSync(join(repo, '.git', 'index.lock')), false)
    rmSync(join(repo, '.git', 'hooks', 'pre-commit'))
    await runGitMutation(repo, ['commit', '-am', 'Second try'])
    assert.equal(gitOutput(repo, ['log', '-1', '--pretty=%s']), 'Second try')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('runGitMutation returns once Git exits, even if a hook leaves a background process', posixOnly, async () => {
  const repo = createDirtyRepo()
  try {
    // A dev server or file watcher started by a hook keeps Git's output open.
    writeHook(repo, 'post-commit', 'sleep 4 &\necho $! > .git/background-pid')
    const startedAt = Date.now()

    await runGitMutation(repo, ['commit', '-am', 'Starts a watcher'])

    assert.ok(Date.now() - startedAt < 3_000, 'must not wait for the background process')
    const backgroundPid = Number(readFileSync(join(repo, '.git', 'background-pid'), 'utf8'))
    assert.doesNotThrow(() => process.kill(backgroundPid, 0), 'a successful command must leave it running')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('runGitMutation reports what a failing hook printed', posixOnly, async () => {
  const repo = createDirtyRepo()
  try {
    writeHook(repo, 'pre-commit', 'echo "lint failed in file.txt" >&2\nexit 1')
    await assert.rejects(runGitMutation(repo, ['commit', '-am', 'Rejected']), (error: unknown) => {
      assert.ok(error instanceof GitCommandError)
      assert.equal(error.output, 'lint failed in file.txt')
      assert.equal(error.message, 'Git commit failed (exit code 1).')
      return true
    })
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

function createDirtyRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'radius-git-mutation-'))
  gitOutput(repo, ['init', '-b', 'main'])
  gitOutput(repo, ['config', 'user.name', 'Radius Test'])
  gitOutput(repo, ['config', 'user.email', 'radius-test@example.com'])
  writeFileSync(join(repo, 'file.txt'), 'original\n')
  gitOutput(repo, ['add', '.'])
  gitOutput(repo, ['commit', '-m', 'Initial commit'])
  writeFileSync(join(repo, 'file.txt'), 'changed\n')
  return repo
}

function writeHook(repo: string, name: string, script: string): void {
  const hooksPath = join(repo, '.git', 'hooks')
  mkdirSync(hooksPath, { recursive: true })
  writeFileSync(join(hooksPath, name), `#!/bin/sh\n${script}\n`)
  chmodSync(join(hooksPath, name), 0o755)
  // A contributor's global core.hooksPath would otherwise skip this hook.
  gitOutput(repo, ['config', 'core.hooksPath', hooksPath])
}

function gitOutput(repo: string, args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim()
}
