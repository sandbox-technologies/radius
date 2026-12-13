import { spawn, type ChildProcess } from 'node:child_process'

import { terminateSetupProcessTree } from '../../features/worktrees/worktree-setup-process-tree.ts'

// Room for large checkouts, Git LFS downloads and hooks that run tests. Matches
// the limit worktree lifecycle scripts get.
const GIT_MUTATION_TIMEOUT_MS = 10 * 60_000
const OUTPUT_DRAIN_MS = 250
const MAX_OUTPUT_CHARS = 16 * 1024 * 1024

export interface GitResult {
  stdout: string
  stderr: string
}

export class GitCommandError extends Error {
  readonly stdout: string
  readonly stderr: string

  constructor(message: string, stdout: string, stderr: string) {
    super(message)
    this.stdout = stdout
    this.stderr = stderr
  }

  get output(): string {
    return [this.stderr, this.stdout].filter(Boolean).join('\n').trim()
  }
}

/**
 * Runs a Git command that changes the repository, such as `checkout` or `commit`.
 *
 * Stopping one part-way leaves files half switched, so it gets far longer than a
 * read. If it still reaches the limit, Git and its hooks are stopped together.
 */
export function runGitMutation(
  projectPath: string,
  args: string[],
  options: { timeoutMs?: number } = {},
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    let drainTimer: ReturnType<typeof setTimeout> | undefined

    const child = spawn('git', ['-C', projectPath, ...args], {
      // Its own process group lets stopGit reach the hooks Git started.
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })

    const settle = (complete: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(limitTimer)
      clearTimeout(drainTimer)
      complete()
    }

    const limitTimer = setTimeout(() => {
      timedOut = true
      void stopGit(child).then((stopped) => {
        const message = `Git ${args[0]} took too long and ${stopped ? 'was stopped' : 'could not be stopped'}.`
        settle(() => reject(new GitCommandError(message, stdout, [message, stderr].filter(Boolean).join('\n'))))
      })
    }, options.timeoutMs ?? GIT_MUTATION_TIMEOUT_MS)

    // Past the cap, keep reading and discard: a chatty hook must not block on a
    // full pipe, and is no reason to stop Git.
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (!settled && stdout.length < MAX_OUTPUT_CHARS) stdout += chunk
    })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      if (!settled && stderr.length < MAX_OUTPUT_CHARS) stderr += chunk
    })

    child.once('error', (error) => settle(() => reject(new GitCommandError(error.message, stdout, stderr))))
    child.once('exit', (code, signal) => {
      if (timedOut) return
      clearTimeout(limitTimer)
      const complete = () => settle(() => {
        if (code === 0) resolve({ stdout, stderr })
        else reject(new GitCommandError(`Git ${args[0]} failed (${signal ?? `exit code ${code}`}).`, stdout, stderr))
      })
      // A hook can leave a background process holding these pipes open, in which
      // case 'close' may never come even though Git is done.
      child.once('close', complete)
      drainTimer = setTimeout(complete, OUTPUT_DRAIN_MS)
    })
  })
}

function stopGit(child: ChildProcess): Promise<boolean> {
  if (process.platform === 'win32') return Promise.resolve(child.kill())
  return terminateSetupProcessTree(child)
}
