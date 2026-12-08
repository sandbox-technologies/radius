import {
  decodeGroupId,
  decodeTabId,
  encodeGroupId,
  encodeTabId,
  validateMoveCommand,
  type RadiusAutomationCommand,
  type RadiusAutomationErrorCode,
} from '@sandbox-technologies/radius-cli/protocol'
import { isChatPageUrl } from '@shared/chat/chat-url'
import {
  buildRadiusCoreProjectGitDiffPageUrl,
  buildRadiusCoreTerminalPopoutPageUrl,
  parseProjectGitDiffPageUrl,
  parseTerminalPopoutPageUrl,
} from '@shared/internal-pages/urls'
import { createTerminalInstanceId } from '@renderer/features/terminal/terminal-tabs-state'
import type { TabManager, WebContentsHandle, WebContentsObservedState } from '../runtime/tab-manager'
import type { TabGroup } from '../groups/tab-groups'
import type { TabWorkspaceModel, WorkspaceSnapshot } from '../workspace/tab-workspace-model'
import { expandTabIdsToContainingSplitSlots } from '../lib/tab-slots'

export type AutomationSpaceMove = (
  target: { tabId: number } | { groupId: string },
  spaceId: string,
  expectedRevision: number,
) => Promise<void>

type AutomationAdapterOptions = {
  mainOwned?: () => boolean
  mainCommands?: MainAutomationCommands
  moveToSpace?: AutomationSpaceMove
  manager: TabManager
  navigate: (tab: WebContentsHandle, url: string) => Promise<void>
  openTab: (
    url: string,
    options: { active: boolean; expectedRevision?: number; group?: number },
  ) => Promise<number | null>
  openProjectChat?: (request: AutomationProjectChatOpenRequest) => Promise<number | null>
  /** Starts a chat turn the way the new-tab composer does. Absent where chat is unavailable. */
  sendChat?: (request: AutomationChatSendRequest) => Promise<AutomationChatSendResult>
  workspaceModel: TabWorkspaceModel
}

/** The optional automation adapter describes intent; main owns mutation policy. */
export interface MainAutomationCommands {
  split(input: { tabId: number; targetTabId: number; direction: BrowserShellElectronWebContentsTabSplitDirection;
    activeTab: 'anchor' | 'target'; expectedRevision: number; expectedLayoutRevision: number; size?: number }): Promise<void>
  openSplit(input: { tabId: number; url: string; direction: BrowserShellElectronWebContentsTabSplitDirection;
    activeTab: 'anchor' | 'created'; expectedRevision: number; expectedLayoutRevision: number; size?: number;
    tabExtras?: import('@shared/tabs/tab-extras').BrowserShellTabExtras }): Promise<number>
  createGroup(tabId: number, name: string, expectedRevision?: number): Promise<string>
  renameGroup(groupId: string, name: string, expectedRevision?: number): Promise<{ warning?: string }>
  joinGroup(tabId: number, groupId: string, index?: number, expectedRevision?: number): Promise<void>
  ungroup(tabId: number, expectedRevision?: number): Promise<void>
  focus(tabId: number, expectedRevision?: number): Promise<void>
  navigate(tabId: number, url: string, expectedRevision?: number): Promise<void>
  close(tabIds: number[], expectedRevision?: number): Promise<{ closedTabIds: number[] }>
  separate(tabId: number, expectedRevision: number, expectedLayoutRevision: number): Promise<void>
}

export type AutomationChatSendRequest = {
  /** Continue this conversation instead of starting one. */
  conversationId?: string
  /** The project or worktree a new conversation works in. */
  projectPath?: string
  prompt: string
  /** Which agent and model a new conversation uses; the window's default when absent. */
  runtime?: { model: string; provider: string }
}

export type AutomationChatSendResult = {
  conversationId: string
  projectPath: string | null
  tabId: number
}

export type AutomationProjectChatOpenRequest = {
  active: boolean
  anchorTabId?: number
  direction?: BrowserShellElectronWebContentsTabSplitDirection
  expectedRevision?: number
  keepAnchorActive: boolean
  projectPath: string
  requestedGroupId?: string
  size?: number
}

type AutomationFailure = Error & {
  code: RadiusAutomationErrorCode
  details?: Record<string, unknown>
}

function failure(
  code: RadiusAutomationErrorCode,
  message: string,
  details?: Record<string, unknown>,
): AutomationFailure {
  return Object.assign(new Error(message), { code, ...(details ? { details } : {}) })
}

function optionString(command: RadiusAutomationCommand, key: string): string | undefined {
  const value = command.options?.[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function optionNumber(command: RadiusAutomationCommand, key: string): number | undefined {
  const value = command.options?.[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function optionBoolean(command: RadiusAutomationCommand, key: string): boolean {
  return command.options?.[key] === true
}

function revisionResult(snapshot: WorkspaceSnapshot): Record<string, number> {
  return {
    workspaceRevision: snapshot.workspaceRevision,
    nativeRevision: snapshot.nativeRevision,
    nativeLayoutRevision: snapshot.nativeLayoutRevision,
  }
}

function groupForTab(snapshot: WorkspaceSnapshot, tabId: number): TabGroup | null {
  return snapshot.groups.find((group) => group.tabIds.includes(tabId)) ?? null
}

function isBareRadiusPageUrl(rawUrl: string, hostname: string): boolean {
  try {
    const url = new URL(rawUrl)
    return url.protocol === 'radius:' &&
      url.hostname === hostname &&
      (url.pathname === '' || url.pathname === '/') &&
      url.search === '' &&
      url.hash === ''
  } catch {
    return false
  }
}

function automationPlacementContextTabId(
  command: RadiusAutomationCommand,
  snapshot: WorkspaceSnapshot,
): number | null {
  const anchorValue = optionString(command, 'anchorTabId')
  if (anchorValue) return requireLiveTab(snapshot, anchorValue)

  const groupValue = optionString(command, 'groupId')
  if (groupValue) return requireGroup(snapshot, groupValue).tabIds[0] ?? null

  return snapshot.activeTabId
}

function resolveAutomationOpenUrl(
  rawUrl: string,
  command: RadiusAutomationCommand,
  snapshot: WorkspaceSnapshot,
): string {
  const bareTerminal = isBareRadiusPageUrl(rawUrl, 'terminal')
  const bareDiffs = isBareRadiusPageUrl(rawUrl, 'diffs')
  if (
    parseTerminalPopoutPageUrl(rawUrl) ||
    parseProjectGitDiffPageUrl(rawUrl) ||
    (!bareTerminal && !bareDiffs)
  ) return rawUrl

  const projectPath = optionString(command, 'projectPath')
  const contextTabId = automationPlacementContextTabId(command, snapshot)
  const group = contextTabId === null ? null : groupForTab(snapshot, contextTabId)

  if (bareDiffs) {
    if (!projectPath) {
      throw failure(
        'INVALID_REQUEST',
        'radius://diffs requires --project-path <path>.',
      )
    }
    return buildRadiusCoreProjectGitDiffPageUrl({ projectPath })
  }

  const terminalInstanceId = createTerminalInstanceId()
  const sessionId = `automation:${terminalInstanceId}`

  return buildRadiusCoreTerminalPopoutPageUrl({
    scopeId: sessionId,
    conversationId: sessionId,
    terminalInstanceId,
    projectPath,
    allowHomeDirectory: true,
    automationGroupId: group ? encodeGroupId(group.id) : undefined,
  })
}

function serializeGroup(group: TabGroup, snapshot: WorkspaceSnapshot): Record<string, unknown> {
  return {
    id: encodeGroupId(group.id),
    name: group.name,
    tabIds: group.tabIds.map(encodeTabId),
    collapsed: group.collapsed,
    pinned: Boolean(group.pinned),
    active: snapshot.activeTabId !== null && group.tabIds.includes(snapshot.activeTabId),
    kind: group.kind ?? 'user',
  }
}

function stateRecord(value: unknown): WebContentsObservedState | undefined {
  return value && typeof value === 'object' ? value as WebContentsObservedState : undefined
}

function serializeTab(
  tabId: number,
  snapshot: WorkspaceSnapshot,
  manager: TabManager,
): Record<string, unknown> {
  const handle = manager.list().find((candidate) => candidate.id === tabId)
  const state = stateRecord(snapshot.statesById.get(tabId)) ?? (handle ? manager.observedState(handle) : undefined)
  const group = groupForTab(snapshot, tabId)
  return {
    id: encodeTabId(tabId),
    nativeId: tabId,
    title: state?.title ?? handle?.title ?? '',
    url: state?.url ?? handle?.url ?? '',
    loading: Boolean(state?.loading ?? handle?.loading),
    active: snapshot.activeTabId === tabId,
    pinned: Boolean(state?.pinned),
    groupId: group ? encodeGroupId(group.id) : null,
    displayIndex: snapshot.displayTabIds.indexOf(tabId),
    nativeIndex: snapshot.orderedTabIds.indexOf(tabId),
  }
}

function serializeSnapshot(snapshot: WorkspaceSnapshot, manager: TabManager): Record<string, unknown> {
  return {
    ...revisionResult(snapshot),
    activeTabId: snapshot.activeTabId === null ? null : encodeTabId(snapshot.activeTabId),
    displayOrder: snapshot.displayTabIds.map(encodeTabId),
    nativeOrder: snapshot.orderedTabIds.map(encodeTabId),
    groups: snapshot.groups.map((group) => serializeGroup(group, snapshot)),
    tabs: snapshot.displayTabIds.map((tabId) => serializeTab(tabId, snapshot, manager)),
    splits: snapshot.splits,
  }
}

function groupText(group: TabGroup, snapshot: WorkspaceSnapshot, manager: TabManager): string {
  const lines = [`${group.name} (${encodeGroupId(group.id)})`]
  for (const tabId of group.tabIds) {
    const tab = serializeTab(tabId, snapshot, manager)
    lines.push(`${tab.active ? '*' : ' '} ${tab.id}  ${tab.title || tab.url || '(untitled)'}`)
  }
  return lines.join('\n')
}

function requiredTabId(value: string | undefined): number {
  const tabId = value ? decodeTabId(value) : null
  if (tabId === null) throw failure('TAB_NOT_FOUND', `Invalid or missing tab ID: ${value ?? ''}`)
  return tabId
}

function requiredGroupId(value: string | undefined): string {
  const groupId = value ? decodeGroupId(value) : null
  if (!groupId) throw failure('GROUP_NOT_FOUND', `Invalid or missing group ID: ${value ?? ''}`)
  return groupId
}

function requireLiveTab(snapshot: WorkspaceSnapshot, value: string | undefined): number {
  const tabId = requiredTabId(value)
  if (!snapshot.orderedTabIds.includes(tabId)) {
    throw failure('TAB_NOT_FOUND', `Tab ${encodeTabId(tabId)} is not live`)
  }
  return tabId
}

function requireGroup(snapshot: WorkspaceSnapshot, value: string | undefined): TabGroup {
  const groupId = requiredGroupId(value)
  const group = snapshot.groups.find((candidate) => candidate.id === groupId)
  if (!group) throw failure('GROUP_NOT_FOUND', `Group ${encodeGroupId(groupId)} was not found`)
  return group
}

function mutationCursor(command: RadiusAutomationCommand, snapshot: WorkspaceSnapshot): number {
  const requested = optionNumber(command, 'ifWorkspaceRevision')
  if (requested !== undefined && requested !== snapshot.workspaceRevision) {
    throw failure('REVISION_CONFLICT', 'The workspace changed before the command could run', {
      expectedWorkspaceRevision: requested,
      actualWorkspaceRevision: snapshot.workspaceRevision,
    })
  }
  return snapshot.nativeRevision
}

function direction(command: RadiusAutomationCommand): BrowserShellElectronWebContentsTabSplitDirection {
  const value = optionString(command, 'direction')
  if (value === 'left' || value === 'right' || value === 'up' || value === 'down') return value
  throw failure('INVALID_SPLIT', 'A split direction is required')
}

async function waitForTab(
  manager: TabManager,
  tabId: number,
  command: RadiusAutomationCommand,
): Promise<Record<string, unknown>> {
  const waitForLoad = optionBoolean(command, 'waitForLoad')
  const pattern = optionString(command, 'urlPattern')
  const timeoutMs = optionNumber(command, 'timeoutMs') ?? 15_000
  const matches = (): Record<string, unknown> | null => {
    const handle = manager.list().find((candidate) => candidate.id === tabId)
    if (!handle || handle.isDestroyed) throw failure('TAB_NOT_FOUND', `Tab ${encodeTabId(tabId)} is not live`)
    const observed = manager.observedState(handle)
    const url = observed?.url ?? handle.url ?? ''
    const loading = Boolean(observed?.loading ?? handle.loading)
    if (waitForLoad && loading) return null
    if (pattern && !url.includes(pattern)) return null
    return { id: encodeTabId(tabId), loading, url }
  }
  const immediate = matches()
  if (immediate) return immediate
  return await new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      unsubscribe()
      reject(failure('COMMAND_TIMEOUT', `Timed out waiting for ${encodeTabId(tabId)}`))
    }, timeoutMs)
    const unsubscribe = manager.subscribe(() => {
      try {
        const result = matches()
        if (!result) return
        window.clearTimeout(timeout)
        unsubscribe()
        resolve(result)
      } catch (error) {
        window.clearTimeout(timeout)
        unsubscribe()
        reject(error)
      }
    })
  })
}

export class TabAutomationAdapter {
  private readonly manager: TabManager
  private readonly navigate: AutomationAdapterOptions['navigate']
  private readonly openTab: AutomationAdapterOptions['openTab']
  private readonly openProjectChat?: AutomationAdapterOptions['openProjectChat']
  private readonly sendChat?: AutomationAdapterOptions['sendChat']
  private readonly workspaceModel: TabWorkspaceModel
  private readonly moveToSpace?: AutomationSpaceMove
  private readonly mainOwned: () => boolean
  private readonly mainCommands?: MainAutomationCommands

  constructor(options: AutomationAdapterOptions) {
    this.manager = options.manager
    this.navigate = options.navigate
    this.openTab = options.openTab
    this.openProjectChat = options.openProjectChat
    this.sendChat = options.sendChat
    this.workspaceModel = options.workspaceModel
    this.moveToSpace = options.moveToSpace
    this.mainOwned = options.mainOwned ?? (() => false)
    this.mainCommands = options.mainCommands
  }

  private main(): MainAutomationCommands {
    if (!this.mainCommands) throw failure('CAPABILITY_UNAVAILABLE', 'Main window automation commands are unavailable')
    return this.mainCommands
  }

  private mainRevision(command: RadiusAutomationCommand, snapshot: WorkspaceSnapshot, ordered = false): number | undefined {
    const revision = mutationCursor(command, snapshot)
    return ordered || optionNumber(command, 'ifWorkspaceRevision') !== undefined ? revision : undefined
  }

  private async executeChat(command: RadiusAutomationCommand): Promise<unknown> {
    if (command.verb !== 'send') {
      throw failure('CAPABILITY_UNAVAILABLE', `Unsupported chat command: ${command.verb}`)
    }
    if (!this.sendChat) throw failure('CAPABILITY_UNAVAILABLE', 'Chat sending is unavailable in this window')
    const prompt = command.subject?.trim()
    if (!prompt) throw failure('INVALID_REQUEST', 'chat send requires a prompt')
    const conversationId = optionString(command, 'conversationId')
    const projectPath = optionString(command, 'projectPath')
    if (!conversationId && !projectPath) {
      throw failure('INVALID_REQUEST', 'chat send requires --project-path <path> for a new chat, or --conversation <id>')
    }
    if (projectPath && !projectPath.startsWith('/')) {
      throw failure('INVALID_REQUEST', '--project-path must be an absolute path')
    }
    const provider = optionString(command, 'provider')
    const model = optionString(command, 'model')
    if (Boolean(provider) !== Boolean(model)) {
      throw failure('INVALID_REQUEST', '--provider and --model go together')
    }
    if (provider && conversationId) {
      throw failure('INVALID_REQUEST', '--provider and --model choose the agent for a new chat; a conversation keeps its own')
    }
    const result = await this.sendChat({
      prompt,
      ...(conversationId ? { conversationId } : {}),
      ...(projectPath ? { projectPath } : {}),
      ...(provider && model ? { runtime: { model, provider } } : {}),
    })
    return {
      conversationId: result.conversationId,
      projectPath: result.projectPath,
      tabId: encodeTabId(result.tabId),
      ...revisionResult(this.workspaceModel.getLatest()),
    }
  }

  serializePublishedSnapshot(snapshot = this.workspaceModel.getSnapshot()): Record<string, unknown> {
    return serializeSnapshot(snapshot, this.manager)
  }

  async execute(command: RadiusAutomationCommand): Promise<unknown> {
    const moveError = validateMoveCommand(command)
    if (moveError) throw failure('INVALID_REQUEST', moveError)
    const snapshot = this.workspaceModel.getLatest()
    if (command.resource === 'chat') return await this.executeChat(command)
    if (command.resource === 'group') return this.executeGroup(command, snapshot)
    if (command.resource === 'tab') return await this.executeTab(command, snapshot)
    throw failure('CAPABILITY_UNAVAILABLE', `Unsupported renderer command: ${command.resource}.${command.verb}`)
  }

  private async moveToSpaceResult(
    command: RadiusAutomationCommand,
    snapshot: WorkspaceSnapshot,
    target: { tabId: number } | { groupId: string },
    tabIds: readonly number[],
  ): Promise<unknown> {
    const expectedRevision = mutationCursor(command, snapshot)
    if (!this.moveToSpace) throw failure('CAPABILITY_UNAVAILABLE', 'Space transfers are unavailable')
    if (!tabIds.length) throw failure('INVALID_REQUEST', 'An empty group cannot be moved to another Space')
    const spaceId = optionString(command, 'spaceId')
    if (!spaceId) throw failure('INVALID_REQUEST', 'A destination Space ID is required')
    await this.moveToSpace(target, spaceId, expectedRevision)
    return {
      id: 'tabId' in target ? encodeTabId(target.tabId) : encodeGroupId(target.groupId),
      movedTabIds: tabIds.map(encodeTabId),
      spaceId,
      ...revisionResult(this.workspaceModel.getLatest()),
    }
  }

  private async executeGroup(command: RadiusAutomationCommand, snapshot: WorkspaceSnapshot): Promise<unknown> {
    if (command.verb === 'list') {
      return { ...revisionResult(snapshot), groups: snapshot.groups.map((group) => serializeGroup(group, snapshot)) }
    }
    if (command.verb === 'create') {
      const title = command.subject?.trim()
      if (!title) throw failure('INVALID_REQUEST', 'group create requires a title')
      const tabId = requireLiveTab(snapshot, optionString(command, 'tabId'))
      const expectedRevision = mutationCursor(command, snapshot)
      if (this.mainOwned()) {
        const id = await this.main().createGroup(tabId, title, this.mainRevision(command, snapshot))
        return { id: encodeGroupId(id), ...revisionResult(this.workspaceModel.getLatest()) }
      }
      const outcome = this.workspaceModel.createGroup(tabId, {
        name: title,
        expectedRevision,
      })
      if (!outcome) throw failure('COMMAND_CONFLICT', `Could not create a group with ${encodeTabId(tabId)}`)
      return { id: encodeGroupId(outcome.groupId), ...revisionResult(this.workspaceModel.getLatest()) }
    }
    const group = requireGroup(snapshot, command.subject ?? optionString(command, 'groupId'))
    if (command.verb === 'move') {
      return this.moveToSpaceResult(command, snapshot, { groupId: group.id }, group.tabIds)
    }
    if (command.verb === 'get') return serializeGroup(group, snapshot)
    if (command.verb === 'show') {
      return {
        ...serializeGroup(group, snapshot),
        text: groupText(group, snapshot, this.manager),
        tabs: group.tabIds.map((tabId) => serializeTab(tabId, snapshot, this.manager)),
        splits: snapshot.splits,
        ...revisionResult(snapshot),
      }
    }
    if (command.verb === 'rename') {
      const title = command.values?.[0]?.trim()
      if (!title) throw failure('INVALID_REQUEST', 'group rename requires a title')
      const expectedRevision = mutationCursor(command, snapshot)
      if (this.mainOwned()) {
        const result = await this.main().renameGroup(group.id, title, this.mainRevision(command, snapshot))
        return { id: encodeGroupId(group.id), ...result, ...revisionResult(this.workspaceModel.getLatest()) }
      }
      const groups = this.workspaceModel.renameGroup(group.id, title, { expectedRevision })
      if (!groups) throw failure('COMMAND_CONFLICT', `Could not rename ${encodeGroupId(group.id)}`)
      return { id: encodeGroupId(group.id), ...revisionResult(this.workspaceModel.getLatest()) }
    }
    throw failure('CAPABILITY_UNAVAILABLE', `Unsupported group command: ${command.verb}`)
  }

  private async executeTab(command: RadiusAutomationCommand, snapshot: WorkspaceSnapshot): Promise<unknown> {
    if (command.verb === 'list') {
      const groupId = optionString(command, 'groupId')
      const selectedIds = groupId ? requireGroup(snapshot, groupId).tabIds : snapshot.displayTabIds
      return {
        ...revisionResult(snapshot),
        activeTabId: snapshot.activeTabId === null ? null : encodeTabId(snapshot.activeTabId),
        displayOrder: snapshot.displayTabIds.map(encodeTabId),
        nativeOrder: snapshot.orderedTabIds.map(encodeTabId),
        tabs: selectedIds.map((tabId) => serializeTab(tabId, snapshot, this.manager)),
      }
    }
    if (command.verb === 'get') {
      return serializeTab(requireLiveTab(snapshot, command.subject), snapshot, this.manager)
    }
    if (command.verb === 'open') {
      const requestedUrl = command.subject?.trim()
      if (!requestedUrl) throw failure('INVALID_REQUEST', 'tab open requires a URL')
      const projectPath = optionString(command, 'projectPath')
      if (projectPath && isChatPageUrl(requestedUrl)) {
        if (!isBareRadiusPageUrl(requestedUrl, 'chat')) {
          throw failure(
            'INVALID_REQUEST',
            '--project-path can only be used with a new radius://chat/ URL, not an existing conversation URL.',
          )
        }
        if (!this.openProjectChat) {
          throw failure('CAPABILITY_UNAVAILABLE', 'Project-aware chat opening is unavailable')
        }
        const expectedRevision = mutationCursor(command, snapshot)
        const anchorValue = optionString(command, 'anchorTabId')
        const requestedGroupValue = optionString(command, 'groupId')
        const anchorTabId = anchorValue ? requireLiveTab(snapshot, anchorValue) : undefined
        const requestedGroupId = requestedGroupValue
          ? requireGroup(snapshot, requestedGroupValue).id
          : undefined
        const tabId = await this.openProjectChat({
          active: !optionBoolean(command, 'background'),
          ...(anchorTabId !== undefined
            ? {
                anchorTabId,
                direction: direction(command),
              }
            : {}),
          ...(this.mainOwned() && anchorTabId === undefined && optionNumber(command, 'ifWorkspaceRevision') === undefined
            ? {} : { expectedRevision }),
          keepAnchorActive: optionBoolean(command, 'keepAnchorActive'),
          projectPath,
          ...(requestedGroupId ? { requestedGroupId } : {}),
          ...(optionNumber(command, 'size') !== undefined ? { size: optionNumber(command, 'size') } : {}),
        })
        if (tabId === null) throw failure('COMMAND_CONFLICT', 'The project-aware chat tab could not be created')
        return {
          id: encodeTabId(tabId),
          tabId: encodeTabId(tabId),
          ...revisionResult(this.workspaceModel.getLatest()),
        }
      }
      const url = resolveAutomationOpenUrl(requestedUrl, command, snapshot)
      const expectedRevision = mutationCursor(command, snapshot)
      const anchorValue = optionString(command, 'anchorTabId')
      if (anchorValue) {
        const anchorTabId = requireLiveTab(snapshot, anchorValue)
        if (this.mainOwned()) {
          const id = await this.main().openSplit({ tabId: anchorTabId, url, direction: direction(command),
            activeTab: optionBoolean(command, 'keepAnchorActive') ? 'anchor' : 'created', expectedRevision,
            expectedLayoutRevision: snapshot.nativeLayoutRevision,
            ...(optionNumber(command, 'size') === undefined ? {} : { size: optionNumber(command, 'size') }) })
          return { id: encodeTabId(id), tabId: encodeTabId(id), ...revisionResult(this.workspaceModel.getLatest()) }
        }
        const outcome = this.workspaceModel.splitWithNewTab(anchorTabId, url, {
          direction: direction(command),
          activeTab: optionBoolean(command, 'keepAnchorActive') ? 'anchor' : 'created',
          expectedRevision,
          ...(optionNumber(command, 'size') !== undefined ? { size: optionNumber(command, 'size') } : {}),
          cause: { source: 'radius', label: 'automation.tab.open-adjacent' },
        })
        if (!outcome) throw failure('INVALID_SPLIT', 'The adjacent tab could not be created')
        return { id: encodeTabId(outcome.tabId), tabId: encodeTabId(outcome.tabId), ...revisionResult(outcome.snapshot) }
      }
      const groupValue = optionString(command, 'groupId')
      const group = groupValue ? requireGroup(snapshot, groupValue) : null
      if (group && (!group.nativeGroupId || group.nativeGroupId <= 0)) {
        throw failure('COMMAND_CONFLICT', `Group ${encodeGroupId(group.id)} is not bound to a live native group`)
      }
      if (optionBoolean(command, 'background') || this.mainOwned()) {
        const tabId = await this.openTab(url, {
          active: !optionBoolean(command, 'background'),
          ...(this.mainOwned() && optionNumber(command, 'ifWorkspaceRevision') === undefined ? {} : { expectedRevision }),
          ...(group?.nativeGroupId ? { group: group.nativeGroupId } : {}),
        })
        if (tabId === null) throw failure('COMMAND_CONFLICT', 'The tab could not be created')
        return { id: encodeTabId(tabId), tabId: encodeTabId(tabId), ...revisionResult(this.workspaceModel.getLatest()) }
      }
      const outcome = await this.workspaceModel.createActiveTab(url, {
        expectedRevision,
        ...(group ? { group: group.nativeGroupId, workspaceGroupId: group.id } : {}),
        cause: { source: 'radius', label: 'automation.tab.open' },
      })
      if (!outcome) throw failure('COMMAND_CONFLICT', 'The tab could not be created')
      return { id: encodeTabId(outcome.tabId), tabId: encodeTabId(outcome.tabId), ...revisionResult(outcome.snapshot) }
    }

    const tabId = requireLiveTab(snapshot, command.subject)
    if (command.verb === 'move') {
      const tabIds = expandTabIdsToContainingSplitSlots(snapshot.splits, [tabId], snapshot.orderedTabIds)
      if (optionString(command, 'spaceId')) {
        return this.moveToSpaceResult(command, snapshot, { tabId }, tabIds)
      }
      const expectedRevision = mutationCursor(command, snapshot)
      const groupValue = optionString(command, 'groupId')
      if (groupValue) {
        const group = requireGroup(snapshot, groupValue)
        const index = optionNumber(command, 'index')
        const remainingMembers = group.tabIds.filter(id => !tabIds.includes(id))
        if (index !== undefined && index > remainingMembers.length) {
          throw failure('INVALID_REQUEST', `--index must be between 0 and ${remainingMembers.length}`)
        }
        if (this.mainOwned()) await this.main().joinGroup(tabId, group.id, index, this.mainRevision(command, snapshot, index !== undefined))
        else {
          const outcome = this.workspaceModel.addTabToGroup(tabId, group.id, index, { expectedRevision })
          if (!outcome) throw failure('COMMAND_CONFLICT', 'The native tab group move was rejected')
        }
      } else if (tabIds.some(id => groupForTab(snapshot, id))) {
        if (this.mainOwned()) await this.main().ungroup(tabId, this.mainRevision(command, snapshot))
        else {
          const outcome = this.workspaceModel.ungroupTab(tabId, { expectedRevision })
          if (!outcome) throw failure('COMMAND_CONFLICT', 'The native ungroup operation was rejected')
        }
      }
      const latest = this.workspaceModel.getLatest()
      return {
        ...serializeTab(tabId, latest, this.manager),
        movedTabIds: tabIds.map(encodeTabId),
        ...revisionResult(latest),
      }
    }
    if (command.verb === 'navigate') {
      const url = command.values?.[0]?.trim()
      if (!url) throw failure('INVALID_REQUEST', 'tab navigate requires a URL')
      mutationCursor(command, snapshot)
      if (this.mainOwned()) {
        await this.main().navigate(tabId, url, this.mainRevision(command, snapshot))
        return { id: encodeTabId(tabId), ...revisionResult(this.workspaceModel.getLatest()) }
      }
      const handle = this.manager.list().find((candidate) => candidate.id === tabId)
      if (!handle || handle.isDestroyed) throw failure('TAB_NOT_FOUND', `Tab ${encodeTabId(tabId)} is not live`)
      await this.navigate(handle, url)
      return { id: encodeTabId(tabId), ...revisionResult(this.workspaceModel.getLatest()) }
    }
    if (command.verb === 'focus') {
      const expectedRevision = mutationCursor(command, snapshot)
      if (this.mainOwned()) {
        await this.main().focus(tabId, this.mainRevision(command, snapshot))
        return { id: encodeTabId(tabId), ...revisionResult(this.workspaceModel.getLatest()) }
      }
      const outcome = this.workspaceModel.activateTab(tabId, {
        expectedRevision,
        cause: { source: 'radius', label: 'automation.tab.focus' },
      })
      if (!outcome?.nativeResult.success) throw failure('COMMAND_CONFLICT', `Could not focus ${encodeTabId(tabId)}`)
      return { id: encodeTabId(tabId), ...revisionResult(outcome.snapshot) }
    }
    if (command.verb === 'close') {
      const tabIds = [command.subject, ...(command.values ?? [])].map(requiredTabId)
      for (const candidate of tabIds) requireLiveTab(snapshot, encodeTabId(candidate))
      const expectedRevision = mutationCursor(command, snapshot)
      const outcome = this.mainOwned() ? await this.main().close(tabIds, this.mainRevision(command, snapshot)) : await this.workspaceModel.closeTabs(tabIds, {
        expectedRevision,
        cause: { source: 'radius', label: 'automation.tab.close' },
      })
      if (!outcome) throw failure('COMMAND_CONFLICT', 'No tabs were closed')
      const blocked = tabIds.filter((candidate) => !outcome.closedTabIds.includes(candidate))
      if (blocked.length > 0) {
        throw failure('COMMAND_CONFLICT', 'One or more tabs refused to close', {
          blockedTabIds: blocked.map(encodeTabId),
          closedTabIds: outcome.closedTabIds.map(encodeTabId),
        })
      }
      return { closedTabIds: outcome.closedTabIds.map(encodeTabId), ...revisionResult(this.mainOwned() ? this.workspaceModel.getLatest() : (outcome as { snapshot: WorkspaceSnapshot }).snapshot) }
    }
    if (command.verb === 'split') {
      const targetTabId = requireLiveTab(snapshot, optionString(command, 'targetTabId'))
      if (targetTabId === tabId) throw failure('INVALID_SPLIT', 'A tab cannot be split with itself')
      const anchorGroup = groupForTab(snapshot, tabId)
      const targetGroup = groupForTab(snapshot, targetTabId)
      if (anchorGroup?.id !== targetGroup?.id && !optionBoolean(command, 'moveBetweenGroups')) {
        throw failure('CROSS_GROUP_MOVE_REQUIRES_FLAG', 'Cross-group split requires --move-between-groups')
      }
      const expectedRevision = mutationCursor(command, snapshot)
      if (this.mainOwned()) {
        await this.main().split({ tabId, targetTabId, direction: direction(command),
          activeTab: optionBoolean(command, 'keepAnchorActive') ? 'anchor' : 'target', expectedRevision,
          expectedLayoutRevision: snapshot.nativeLayoutRevision,
          ...(optionNumber(command, 'size') === undefined ? {} : { size: optionNumber(command, 'size') }) })
        return { id: encodeTabId(targetTabId), ...revisionResult(this.workspaceModel.getLatest()) }
      }
      const outcome = this.workspaceModel.splitTabs(tabId, [targetTabId], {
        direction: direction(command),
        activeTabId: optionBoolean(command, 'keepAnchorActive') ? tabId : targetTabId,
        expectedRevision,
        ...(optionNumber(command, 'size') !== undefined ? { size: optionNumber(command, 'size') } : {}),
        cause: { source: 'radius', label: 'automation.tab.split' },
      })
      if (!outcome) throw failure('INVALID_SPLIT', 'The split could not be committed')
      return { id: encodeTabId(targetTabId), ...revisionResult(outcome.snapshot) }
    }
    if (command.verb === 'separate') {
      const expectedRevision = mutationCursor(command, snapshot)
      if (this.mainOwned()) {
        await this.main().separate(tabId, expectedRevision, snapshot.nativeLayoutRevision)
        return { id: encodeTabId(tabId), ...revisionResult(this.workspaceModel.getLatest()) }
      }
      const outcome = this.workspaceModel.unsplitTab(tabId, {
        expectedRevision,
        cause: { source: 'radius', label: 'automation.tab.separate' },
      })
      if (!outcome) throw failure('INVALID_SPLIT', 'The tab is not part of a live split')
      return { id: encodeTabId(tabId), ...revisionResult(outcome.snapshot) }
    }
    if (command.verb === 'wait') return await waitForTab(this.manager, tabId, command)
    throw failure('CAPABILITY_UNAVAILABLE', `Unsupported tab command: ${command.verb}`)
  }
}
