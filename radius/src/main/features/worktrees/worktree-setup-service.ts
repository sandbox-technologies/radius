import type { ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { basename } from 'node:path'

import { radiusAutomationEnvironment } from '@main/features/automation/automation-server'
import { radiusCliTerminalEnvironment } from '@main/features/cli/radius-cli-paths'
import {
  getProjectSettingsEnvironment,
  getProjectSettingsSnapshot,
} from '@main/features/project-settings/project-settings-service'
import type {
  BrowserShellWorktreeSetupRequest,
  BrowserShellWorktreeSetupResponse,
  BrowserShellWorktreeSetupSnapshot,
  BrowserShellWorkspaceRecord,
} from '@shared/worktrees/contracts'

import {
  listRadiusWorktrees,
  resolveSourceProjectPathForWorkspace,
  updateRadiusWorktreeSetupStatus,
} from './worktree-service'
import { assertWorkspaceActivityAllowed } from '../../lib/workspace-activity-guard'
import { spawnWorktreeProcess, terminateSetupProcessTree } from './worktree-setup-process-tree'

const MAX_SETUP_OUTPUT_CHARS = 1_000_000

type ActiveSetupRun = {
  child: ChildProcess
  finished: boolean
  interruptReason: string | null
  output: string
  shellResult: {
    error: string | null
    exitCode: number | null
    signal: NodeJS.Signals | null
  } | null
  cleanupPromise: Promise<void> | null
  workspace: BrowserShellWorkspaceRecord
}

function findWorkspace(request: BrowserShellWorktreeSetupRequest): BrowserShellWorkspaceRecord | null {
  const workspaceId = request.workspaceId?.trim()
  const rootPath = request.rootPath?.trim()
  const worktreePath = request.worktreePath?.trim()
  return listRadiusWorktrees().worktrees.find((workspace) =>
    (workspaceId && workspace.id === workspaceId) ||
    (rootPath && workspace.rootPath === rootPath) ||
    (worktreePath && workspace.worktree?.path === worktreePath)
  ) ?? null
}

function boundedOutput(output: string): string {
  return output.length <= MAX_SETUP_OUTPUT_CHARS
    ? output
    : output.slice(output.length - MAX_SETUP_OUTPUT_CHARS)
}

function setupSnapshot(
  workspace: BrowserShellWorkspaceRecord,
  output = workspace.worktree?.setup?.output ?? '',
): BrowserShellWorktreeSetupSnapshot {
  const setup = workspace.worktree?.setup
  return {
    workspaceId: workspace.id,
    projectPath: workspace.rootPath,
    status: setup?.status ?? 'not-configured',
    ...(setup?.startedAt !== undefined ? { startedAt: setup.startedAt } : {}),
    ...(setup?.completedAt !== undefined ? { completedAt: setup.completedAt } : {}),
    ...(setup?.exitCode !== undefined ? { exitCode: setup.exitCode } : {}),
    ...(setup?.error !== undefined ? { error: setup.error } : {}),
    output,
  }
}

function resolveSetupShell(command: string): { command: string; args: string[] } {
  if (process.platform === 'win32') {
    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', command],
    }
  }

  const preferred = process.env.SHELL?.trim()
  const shell = preferred && existsSync(preferred)
    ? preferred
    : existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/sh'
  const shellName = basename(shell)
  return {
    command: shell,
    args: shellName === 'bash' || shellName === 'zsh'
      ? ['-lc', command]
      : ['-c', command],
  }
}

export class BrowserShellWorktreeSetupService {
  private readonly activeByWorkspaceId = new Map<string, ActiveSetupRun>()

  constructor() {
    for (const workspace of listRadiusWorktrees().worktrees) {
      if (workspace.worktree?.setup?.status !== 'running') continue
      updateRadiusWorktreeSetupStatus({
        projectPath: workspace.rootPath,
        status: 'interrupted',
        error: 'Radius closed before setup finished.',
        output: workspace.worktree.setup.output ?? '',
      })
    }
  }

  get(request: BrowserShellWorktreeSetupRequest): BrowserShellWorktreeSetupResponse {
    const workspace = findWorkspace(request)
    if (!workspace?.worktree) return { success: false, error: 'Worktree not found.' }
    const active = this.activeByWorkspaceId.get(workspace.id)
    return {
      success: true,
      snapshot: setupSnapshot(workspace, active?.output),
    }
  }

  run(request: BrowserShellWorktreeSetupRequest): BrowserShellWorktreeSetupResponse {
    const workspace = findWorkspace(request)
    if (!workspace?.worktree) return { success: false, error: 'Worktree not found.' }
    try {
      assertWorkspaceActivityAllowed(workspace.rootPath)
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (workspace.worktree.status !== 'ready') {
      return { success: false, error: 'The worktree is not ready for setup.' }
    }

    if (request.debugForceFailure === true) {
      const error = 'Debug: forced setup failure.'
      const output = `$ ${error}\n`
      const failedWorkspace = updateRadiusWorktreeSetupStatus({
        projectPath: workspace.rootPath,
        status: 'failed',
        exitCode: 1,
        error,
        output,
      }) ?? workspace
      return { success: true, snapshot: setupSnapshot(failedWorkspace, output) }
    }

    const active = this.activeByWorkspaceId.get(workspace.id)
    if (active) {
      return { success: true, snapshot: setupSnapshot(workspace, active.output) }
    }

    const sourceProjectPath = resolveSourceProjectPathForWorkspace(workspace.rootPath)
    const projectSettings = getProjectSettingsSnapshot(sourceProjectPath).effective
    const command = projectSettings.scripts.setup.trim()
    if (!command) {
      const unconfiguredWorkspace = updateRadiusWorktreeSetupStatus({
        projectPath: workspace.rootPath,
        status: 'not-configured',
        output: '',
      }) ?? workspace
      return { success: true, snapshot: setupSnapshot(unconfiguredWorkspace) }
    }

    const shell = resolveSetupShell(command)
    const output = `$ ${command}\n\n`
    const runningWorkspace = updateRadiusWorktreeSetupStatus({
      projectPath: workspace.rootPath,
      status: 'running',
      output,
    }) ?? workspace
    let child: ChildProcess
    try {
      child = spawnWorktreeProcess(shell.command, shell.args, {
        cwd: workspace.rootPath,
        env: {
          ...process.env,
          ...getProjectSettingsEnvironment(sourceProjectPath),
          ...radiusAutomationEnvironment(request.automationContext),
          ...radiusCliTerminalEnvironment(),
          FORCE_COLOR: '0',
          NO_COLOR: '1',
          PWD: workspace.rootPath,
          RADIUS_DEFAULT_BRANCH: projectSettings.git.baseRef,
          RADIUS_PROJECT_ROOT: sourceProjectPath,
          RADIUS_WORKSPACE_NAME: workspace.label,
          RADIUS_WORKSPACE_PATH: workspace.rootPath,
        },
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const failedOutput = boundedOutput(`${output}${message}\n`)
      const failedWorkspace = updateRadiusWorktreeSetupStatus({
        projectPath: workspace.rootPath,
        status: 'failed',
        error: message,
        output: failedOutput,
      }) ?? runningWorkspace
      return { success: true, snapshot: setupSnapshot(failedWorkspace, failedOutput) }
    }
    const run: ActiveSetupRun = {
      child,
      finished: false,
      interruptReason: null,
      output,
      shellResult: null,
      cleanupPromise: null,
      workspace: runningWorkspace,
    }
    this.activeByWorkspaceId.set(workspace.id, run)

    const appendOutput = (chunk: Buffer | string): void => {
      run.output = boundedOutput(`${run.output}${String(chunk)}`)
    }
    child.stdout?.on('data', appendOutput)
    child.stderr?.on('data', appendOutput)
    child.once('error', (error) => {
      appendOutput(`\n${error.message}\n`)
      run.shellResult = { error: error.message, exitCode: null, signal: null }
      if (!child.pid) {
        this.finish(
          run,
          run.interruptReason ? 'interrupted' : 'failed',
          null,
          run.interruptReason ?? error.message,
        )
        return
      }
      void this.stopProcessTreeAndFinish(run).catch((cleanupError) => {
        this.recordCleanupFailure(run, cleanupError)
      })
    })
    child.once('close', (exitCode, signal) => {
      if (run.finished) return
      run.shellResult = { error: run.shellResult?.error ?? null, exitCode, signal }
      void this.stopProcessTreeAndFinish(run).catch((cleanupError) => {
        this.recordCleanupFailure(run, cleanupError)
      })
    })

    return { success: true, snapshot: setupSnapshot(runningWorkspace, output) }
  }

  async stop(
    request: BrowserShellWorktreeSetupRequest,
    reason = 'Setup was interrupted.',
  ): Promise<void> {
    const workspace = findWorkspace(request)
    if (!workspace) return
    const run = this.activeByWorkspaceId.get(workspace.id)
    if (run) await this.interrupt(run, reason)
  }

  hasActive(request: BrowserShellWorktreeSetupRequest): boolean {
    const workspace = findWorkspace(request)
    return Boolean(workspace && this.activeByWorkspaceId.has(workspace.id))
  }

  async stopAll(): Promise<void> {
    const results = await Promise.allSettled([...this.activeByWorkspaceId.values()].map((run) =>
      this.interrupt(run, 'Radius closed before setup finished.')))
    const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
    if (failure) throw failure.reason
  }

  private finish(
    run: ActiveSetupRun,
    status: 'succeeded' | 'failed' | 'interrupted',
    exitCode: number | null,
    error: string | null,
  ): void {
    if (run.finished) return
    run.finished = true
    this.activeByWorkspaceId.delete(run.workspace.id)
    updateRadiusWorktreeSetupStatus({
      projectPath: run.workspace.rootPath,
      status,
      exitCode,
      error,
      output: run.output,
    })
  }

  private interrupt(run: ActiveSetupRun, error: string): Promise<void> {
    if (run.finished) return Promise.resolve()
    run.interruptReason = error
    return this.stopProcessTreeAndFinish(run)
  }

  private stopProcessTreeAndFinish(run: ActiveSetupRun): Promise<void> {
    if (run.finished) return Promise.resolve()
    if (run.cleanupPromise) return run.cleanupPromise
    run.cleanupPromise = (async () => {
      const terminated = await terminateSetupProcessTree(run.child)
      if (!terminated) {
        run.cleanupPromise = null
        throw new Error(`Could not stop setup for ${run.workspace.label}.`)
      }
      if (run.finished) return
      if (run.interruptReason) {
        this.finish(run, 'interrupted', run.shellResult?.exitCode ?? run.child.exitCode, run.interruptReason)
        return
      }

      const shellResult = run.shellResult
      if (!shellResult) {
        throw new Error(`Setup for ${run.workspace.label} stopped without a shell result.`)
      }
      if (shellResult.error) {
        this.finish(run, 'failed', shellResult.exitCode, shellResult.error)
        return
      }
      if (shellResult.exitCode === 0) {
        this.finish(run, 'succeeded', 0, null)
        return
      }
      const error = shellResult.signal
        ? `Setup was interrupted by ${shellResult.signal}.`
        : `Setup exited with code ${shellResult.exitCode ?? 'unknown'}.`
      this.finish(run, shellResult.signal ? 'interrupted' : 'failed', shellResult.exitCode, error)
    })()
    return run.cleanupPromise
  }

  private recordCleanupFailure(run: ActiveSetupRun, error: unknown): void {
    if (run.finished) return
    run.cleanupPromise = null
    const message = error instanceof Error ? error.message : String(error)
    run.output = boundedOutput(`${run.output}\n${message}\n`)
    run.workspace = updateRadiusWorktreeSetupStatus({
      projectPath: run.workspace.rootPath,
      status: 'failed',
      error: message,
      output: run.output,
    }) ?? run.workspace
  }
}

export const browserShellWorktreeSetupService = new BrowserShellWorktreeSetupService()
