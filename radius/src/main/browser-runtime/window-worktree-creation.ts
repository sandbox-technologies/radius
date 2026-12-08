import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { encodeGroupId, encodeTabId } from '@sandbox-technologies/radius-cli/protocol'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { BrowserShellCreateWorktreeRequest, BrowserShellCreateWorktreeResponse,
  BrowserShellWorkspaceRecord, BrowserShellWorktreeSetupRequest, BrowserShellWorktreeSetupResponse } from '@shared/worktrees/contracts'
import { browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import { normalizeProjectRootPath } from '@shared/workspaces/project-record'
import { nativeGroupProject, nativeProductGroups } from './tab-creation-policy'
import { workspaceRecordToTabDescriptor } from '@shared/tabs/workspace-tab-descriptor'
import { isProjectFolderTabGroup } from '@shared/tabs/tab-group-observation'
import type { WindowWorktreeLifecycle, NativeWorktreeOwner } from './window-worktree-lifecycle'
import type { WindowWorkspaceCreationService } from './window-workspace-creation'

export interface WindowWorktreeCreationPort {
  read(): BrowserWindowModel
  authorize(): () => boolean
  profileId(): string
  resolveSource(rootPath: string): Promise<{ rootPath: string; label: string }>
  list(): readonly BrowserShellWorkspaceRecord[]
  create(request: BrowserShellCreateWorktreeRequest, prompt: boolean, authorized: () => boolean,
    prepared: (workspace: BrowserShellWorkspaceRecord) => void): Promise<BrowserShellCreateWorktreeResponse>
  open: WindowWorkspaceCreationService['execute']
  lifecycle: WindowWorktreeLifecycle
  close(owner: NativeWorktreeOwner): Promise<void>
  setup(request: BrowserShellWorktreeSetupRequest): Promise<BrowserShellWorktreeSetupResponse>
}

/** Durable Git work and its native tab lifecycle belong to the window session.
 * UI subscriptions may disappear at any point without abandoning settlement. */
export class WindowWorktreeCreationService {
  private disposed = false
  private prompting = false
  private readonly retrying = new Set<number>()
  constructor(private readonly port: WindowWorktreeCreationPort) {}
  dispose(): void { this.disposed = true }

  async execute(command: string, argument: unknown) {
    if (command !== 'create' || !argument || typeof argument !== 'object' || Array.isArray(argument)) throw Error('Invalid worktree creation')
    const value = argument as Record<string, unknown>
    if (Object.keys(value).some(key => !['rootPath', 'groupId', 'promptForName', 'afterGroupIds', 'active', 'retry'].includes(key))
      || value.promptForName !== undefined && typeof value.promptForName !== 'boolean'
      || value.active !== undefined && typeof value.active !== 'boolean'
      || value.afterGroupIds !== undefined && (!Array.isArray(value.afterGroupIds) || value.afterGroupIds.length > 1000
        || value.afterGroupIds.some(id => typeof id !== 'string' || !id || id.length > 1024)
        || new Set(value.afterGroupIds).size !== value.afterGroupIds.length)) throw Error('Invalid worktree creation')
    const authorized = this.port.authorize(), profile = this.port.profileId()
    const current = () => !this.disposed && authorized() && this.port.profileId() === profile
    if (!current()) throw Error('Worktree creation is not authorized')
    const retry = value.retry as { tabId?: unknown; workspaceId?: unknown } | undefined
    let owner: NativeWorktreeOwner | null = null
    let rootPath = value.rootPath
    let sourceGroupSignature: string | undefined
    const initial = this.port.read(), groups = nativeProductGroups(initial)
    const placementIdentity = (model: BrowserWindowModel) => {
      const groups = nativeProductGroups(model)
      const peers = ((value.afterGroupIds as string[] | undefined) ?? []).map(id => {
        const matches = groups.filter(group => group.id === id)
        if (matches.length !== 1 || !isProjectFolderTabGroup(matches[0])) throw Error('The worktree placement peer changed')
        return matches[0]
      })
      if (peers.some(group => Boolean(group.pinned) !== Boolean(peers[0].pinned))) throw Error('Worktree placement crosses sections')
      return JSON.stringify(peers.map(group => [group.id, group.nativeGroupId, group.projectId, group.pinned]))
    }
    // Reject invalid opening intent before native sheets or durable Git work.
    const initialPlacement = placementIdentity(initial)
    if (retry !== undefined) {
      if (!retry || typeof retry !== 'object' || Array.isArray(retry)
        || Object.keys(retry).some(key => !['tabId', 'workspaceId'].includes(key))
        || !Number.isSafeInteger(retry.tabId) || Number(retry.tabId) <= 0 || typeof retry.workspaceId !== 'string') throw Error('Invalid worktree retry')
      const group = groups.find(group => group.tabIds.includes(Number(retry.tabId)))
      if (!group) throw Error('The retry workspace is no longer owned')
      owner = { tabId: Number(retry.tabId), groupId: group.id, workspaceId: retry.workspaceId }
      const target = this.port.lifecycle.target(owner)
      if (!target || target.extras.worktreeStatus !== 'failed' || target.extras.worktreeRetrying
        || !target.extras.sourceProjectPath) throw Error('The retry workspace changed')
      rootPath = target.extras.sourceProjectPath
    } else if (value.groupId !== undefined) {
      if (value.rootPath !== undefined || typeof value.groupId !== 'string') throw Error('Invalid source group')
      const matches = groups.filter(group => group.id === value.groupId)
      if (matches.length !== 1 || matches[0].kind !== 'project-chat') throw Error('The source group changed')
      const source = nativeGroupProject(initial, matches[0])
      sourceGroupSignature = JSON.stringify([matches[0].nativeGroupId, source])
      rootPath = source?.workspaceKind === 'worktree' ? source.sourceProjectPath : source?.projectPath
    }
    if (typeof rootPath !== 'string' || rootPath.length > 32768 || rootPath.includes('\0') || !isAbsolute(rootPath)) throw Error('Invalid worktree source')
    const prompt = value.promptForName !== false && !retry
    if (prompt && this.prompting || owner && this.retrying.has(owner.tabId)) throw Error('Worktree operation is already in progress')
    if (prompt) this.prompting = true
    const retryTabId = owner?.tabId
    if (retryTabId) this.retrying.add(retryTabId)
    let preparedWorkspace: BrowserShellWorkspaceRecord | null = null
    let opening: Promise<NativeWorktreeOwner | null> | null = owner ? Promise.resolve(owner) : null
    let settling = Promise.resolve()
    let createdWorkspace: BrowserShellWorkspaceRecord | undefined
    const warnings: string[] = []
    const prepare = (workspace: BrowserShellWorkspaceRecord) => {
      if (!current()) return
      preparedWorkspace = workspace
      if (!opening) {
        opening = this.port.open('open', { workspace: workspaceRecordToTabDescriptor(workspace), afterGroupIds: value.afterGroupIds, active: value.active })
          .then(receipt => ({ tabId: receipt.tabId, groupId: receipt.groupId, workspaceId: workspace.id }))
          .catch(error => { warnings.push(`Worktree created, but opening its tab failed: ${String(error)}`); return null })
      } else {
        const opened = opening
        settling = settling.then(async () => {
          const target = await opened
          if (target && current()) this.port.lifecycle.publish(target, workspace, 'creating')
        })
      }
    }
    try {
      const source = await this.port.resolveSource(normalizeProjectRootPath(rootPath))
      if (!current()) throw Error('Worktree creation is no longer authorized')
      if (placementIdentity(this.port.read()) !== initialPlacement) throw Error('The worktree placement changed')
      if (value.groupId !== undefined) {
        const currentGroup = nativeProductGroups(this.port.read()).find(group => group.id === value.groupId)
        if (!currentGroup || JSON.stringify([currentGroup.nativeGroupId, nativeGroupProject(this.port.read(), currentGroup)]) !== sourceGroupSignature) {
          throw Error('The source workspace changed')
        }
      }
      if (owner && !this.port.lifecycle.publish(owner, null, 'creating')) throw Error('The retry workspace retired')
      const taken = new Set(this.port.list().map(workspace => workspace.label.trim().replace(/\s+/g, ' ').toLowerCase()))
      let label = source.label || 'worktree'
      if (prompt) for (let suffix = 2; ; suffix++) {
        const candidate = `${label}_${suffix}`
        if (!taken.has(candidate.toLowerCase())) { label = candidate; break }
      }
      const protectedRootPaths = [...new Set([source.rootPath, ...this.port.read().states.flatMap(tab => {
        const path = browserShellTabExtrasFromMetadata(tab.metadata)?.projectPath
        return path ? [path] : []
      })])]
      const response = await this.port.create({ requestId: randomUUID(), sourceProjectPath: source.rootPath, label,
        autoLabel: !prompt, startingState: 'head', protectedRootPaths,
        showErrorDialog: !retry, suppressErrorDialogTypes: prompt ? [] : ['remote-sync-failed'],
      }, prompt, current, prepare)
      if (response.success) createdWorkspace = response.workspace
      if (response.success && (preparedWorkspace as BrowserShellWorkspaceRecord | null)?.id !== response.workspace.id) prepare(response.workspace)
      owner = opening ? await opening : null
      await settling
      if (!response.success) {
        if (owner && current()) {
          if (response.errorType === 'cancelled') await this.port.close(owner)
          else this.port.lifecycle.publish(owner, preparedWorkspace, 'failed', response.error)
        }
        return response.errorType === 'cancelled' ? { status: 'cancelled' as const }
          : { status: 'rejected' as const, message: response.error }
      }
      let setupStarted = false
      if (owner && current() && this.port.lifecycle.publish(owner, response.workspace, 'ready')) {
        try {
          const setup = await this.port.setup({ workspaceId: response.workspace.id, rootPath: response.workspace.rootPath,
            automationContext: { groupId: encodeGroupId(owner.groupId), tabId: encodeTabId(owner.tabId) } })
          setupStarted = setup.success
          if (!setup.success) warnings.push(`Worktree created, but setup could not start: ${setup.error}`)
        } catch (error) { warnings.push(`Worktree created, but setup could not start: ${String(error)}`) }
      } else warnings.push('The worktree was created; its original window or tab is no longer available.')
      return { status: 'completed' as const, value: { workspaceId: response.workspace.id, setupStarted,
        ...(owner ? { tabId: owner.tabId, groupId: owner.groupId } : {}) },
        workspace: response.workspace, ...(warnings.length ? { warning: warnings.join('; ') } : {}) }
    } catch (error) {
      if (createdWorkspace) {
        return { status: 'completed' as const, value: { workspaceId: createdWorkspace.id, setupStarted: false,
          ...(owner ? { tabId: owner.tabId, groupId: owner.groupId } : {}) }, workspace: createdWorkspace,
          warning: `The worktree was created, but native settlement failed: ${String(error)}` }
      }
      try {
        owner = opening ? await opening : owner
        await settling.catch(() => {})
        if (owner && current()) this.port.lifecycle.publish(owner, preparedWorkspace, 'failed', String(error))
      } catch { /* Durable worktree state still records the original failure. */ }
      return { status: 'rejected' as const, message: error instanceof Error ? error.message : String(error) }
    } finally {
      if (prompt) this.prompting = false
      if (retryTabId) this.retrying.delete(retryTabId)
    }
  }
}
