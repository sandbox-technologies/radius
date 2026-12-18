import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import type { BrowserWindowDriver, BrowserWindowModel, BrowserWindowTransaction } from '@inspector/browser-runtime'
import { MainAppKitAdapter, type AppKitPort } from '../../src/main/browser-runtime/main-appkit-adapter'
import { BrowserWindowSession } from '../../src/main/browser-runtime/window-session'
import { WindowGroupService } from '../../src/main/browser-runtime/window-groups'
import { createProfileSessionStorage } from '../../src/main/features/tabs/profile-session-storage'
import {
  defaultRadiusProjectsRoot,
  isRadiusManagedProjectFolder,
  renameRadiusManagedProjectFolder,
} from '../../src/main/lib/chat/project-folder'
import { getBrowserShellConversationScopeId } from '../../src/shared/chat/conversation-scope'
import { projectAppKitWindow, type WindowPresentation } from '../../src/shared/browser-runtime/appkit-projection'
import type { NativeBrowserShellCommandResult, NativeBrowserShellIntent, NativeBrowserShellState } from '../../src/shared/native-shell/contracts'
import { normalizeBrowserShellProfileTabSessionSnapshot } from '../../src/shared/tabs/tab-session'
import { projectIdForRootPath } from '../../src/shared/workspaces/project-record'
import { applyProjectTabBindingEventToChatHostState, type ChatHostReducerDeps } from '../../src/renderer/features/chat/host/browser-shell-chat-host-reducer'
import { createInitialBrowserShellChatHostState } from '../../src/renderer/features/chat/host/browser-shell-chat-host-state'
import { buildTabContextMenuModel } from '../../src/main/features/tabs/tab-context-menu-model'
import { mergeNativeAndProductTabGroups } from '../../src/renderer/features/tabs/groups/tab-groups'
import { buildGroupContextMenuShowRequest, buildTabContextMenuShowRequest } from '../../src/renderer/features/tabs/lib/tab-context-menu-request'

const presentation = (): WindowPresentation => ({
  shellId: 'shell-1',
  profileName: 'Default',
  accentColor: '#007aff',
  dark: false,
  privateWindow: false,
})

function emptyModel(overrides: Partial<BrowserWindowModel> = {}): BrowserWindowModel {
  return {
    revision: 1,
    layoutRevision: 1,
    ids: [],
    activeTabId: null,
    layout: { activeSlotId: 's1', slots: [] },
    states: [],
    groups: [],
    ...overrides,
  }
}

function projectSessionHarness(initialModel: BrowserWindowModel) {
  let model = structuredClone(initialModel)
  let onChanged = () => { }
  const commands: unknown[] = []
  const transactions: Array<{ expectedRevision: number; operations: Record<string, unknown>[] }> = []
  const capabilityCalls: Array<{ capability: string; command: string; argument: unknown }> = []
  const driver: BrowserWindowDriver = {
    capabilities: [{
      descriptor: { id: 'workspace-creation', title: 'Open workspace', commands: [{ id: 'open', title: 'Open workspace' }] },
      load: async () => ({
        execute: async (command: string, argument: unknown) => {
          capabilityCalls.push({ capability: 'workspace-creation', command, argument })
          return { tabId: 100, groupId: 'group-handover' }
        },
        dispose: () => { },
      }),
    }],
    authorize: () => true,
    read: () => model,
    observe: listener => {
      onChanged = listener
      return () => { onChanged = () => { } }
    },
    execute: async command => {
      commands.push(command)
      return { closed: true, closedTabIds: [], blockedTabIds: [], ids: model.ids }
    },
  }
  const session = new BrowserWindowSession(driver, async () => false)
  let currentState: NativeBrowserShellState | null = null
  let emitIntent: ((intent: NativeBrowserShellIntent) => void) | null = null
  const results: NativeBrowserShellCommandResult[] = []
  const port: AppKitPort = {
    show: (state, handler) => { currentState = state; emitIntent = handler; return true },
    update: state => { currentState = state; return true },
    hide: () => true,
    acknowledge: result => { results.push(result); return true },
    forward: () => { },
  }
  const adapter = new MainAppKitAdapter(session, port, presentation)
  session.start()
  adapter.start()
  return {
    adapter,
    session,
    commands,
    capabilityCalls,
    transactions,
    results,
    state: () => currentState!,
    emit: (intent: NativeBrowserShellIntent) => emitIntent?.(intent),
    setModel(next: BrowserWindowModel) {
      model = structuredClone(next)
      onChanged()
    },
    applyTransaction(plan: BrowserWindowTransaction) {
      transactions.push(plan as { expectedRevision: number; operations: Record<string, unknown>[] })
      return { success: true, error: '' }
    },
  }
}

test('project-folder identifies and renames only direct Radius-managed folders', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'radius-project-folder-'))
  try {
    const projectsRoot = join(tempRoot, 'Documents', 'Radius')
    assert.equal(defaultRadiusProjectsRoot(tempRoot), projectsRoot)

    const handover = join(projectsRoot, '2026-12-09-handover')
    const nestedWorktree = join(projectsRoot, 'worktrees', 'wt-1')
    const externalRepo = join(tempRoot, 'code', 'external-repo')
    mkdirSync(handover, { recursive: true })
    mkdirSync(nestedWorktree, { recursive: true })
    mkdirSync(externalRepo, { recursive: true })

    assert.equal(isRadiusManagedProjectFolder(handover, projectsRoot), true)
    assert.equal(isRadiusManagedProjectFolder(projectsRoot, projectsRoot), false)
    assert.equal(isRadiusManagedProjectFolder(nestedWorktree, projectsRoot), false)
    assert.equal(isRadiusManagedProjectFolder(externalRepo, projectsRoot), false)

    const first = renameRadiusManagedProjectFolder(handover, 'Alpha Beta', { root: projectsRoot })
    assert.equal(first.renamed, true)
    assert.equal(first.path, join(projectsRoot, 'alpha-beta'))
    assert.equal(existsSync(handover), false)
    assert.equal(existsSync(first.path), true)

    // Collision suffixing when another folder already uses the target slug.
    const secondSource = join(projectsRoot, 'second-proj')
    mkdirSync(secondSource, { recursive: true })
    const collided = renameRadiusManagedProjectFolder(secondSource, 'Alpha Beta', { root: projectsRoot })
    assert.equal(collided.renamed, true)
    assert.equal(collided.path, join(projectsRoot, 'alpha-beta-2'))

    // Same slug is a no-op; external repos are untouched.
    const sameSlug = renameRadiusManagedProjectFolder(first.path, 'alpha beta!', { root: projectsRoot })
    assert.equal(sameSlug.renamed, false)
    assert.equal(sameSlug.path, first.path)

    const untouched = renameRadiusManagedProjectFolder(externalRepo, 'Anything Else', { root: projectsRoot })
    assert.equal(untouched.renamed, false)
    assert.equal(untouched.path, externalRepo)
    assert.equal(existsSync(externalRepo), true)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('closing the last tab of a project keeps the project visible, interactive, and persisted without savedGroupId', async () => {
  const rootPath = '/workspaces/Documents/Radius/handover'
  const projectId = projectIdForRootPath(rootPath)
  const withProjectModel = emptyModel({
    revision: 2,
    ids: [10],
    activeTabId: 10,
    layout: { activeSlotId: 's1', slots: [{ id: 's1', activeTabId: 10, root: { kind: 'leaf', tabId: 10 } }] },
    states: [{
      id: 10,
      url: 'radius://chat/c1',
      title: 'First chat',
      groupId: 7,
      metadata: { radius: { tabExtras: { projectPath: rootPath, projectLabel: 'Handover', workspaceKind: 'project' } } },
    }],
    groups: [{
      id: 7,
      title: 'Handover',
      collapsed: false,
      metadataJson: JSON.stringify({
        radius: { group: { id: 'group-handover', name: 'Handover', pinned: true, kind: 'project-chat', managed: true, projectId, workspaceKind: 'project', createdAt: 100 } },
      }),
    }],
  })
  const h = projectSessionHarness(withProjectModel)
  assert.equal(h.state().tabSections.length, 1)
  assert.equal(h.adapter.getEmptyProjectGroups().length, 0)

  // Close the auto-opened chat tab (no close-group command).
  h.setModel(emptyModel({ revision: 3 }))

  assert.equal(h.state().tabGroups.length, 1)
  assert.equal(h.state().tabGroups[0].id, 'group-handover')
  assert.deepEqual(h.state().tabGroups[0].tabIds, [])
  assert.equal(h.state().tabSections.length, 1)
  assert.equal(h.state().tabSections[0].title, 'Handover')
  assert.equal(h.state().tabSections[0].rootPath, rootPath)
  assert.deepEqual(h.state().tabSections[0].groupIds, ['group-handover'])
  assert.equal(h.adapter.getEmptyProjectGroups().length, 1)

  // Clicking + on the empty project section opens a chat inside that project.
  h.emit({
    protocolVersion: h.state().protocolVersion,
    shellId: h.state().shellId,
    commandId: 'cmd-new-tab',
    sourceRevision: h.state().revision,
    sourceNativeRevision: 3,
    sourceNativeLayoutRevision: 1,
    action: 'group-command',
    groupId: 'group-handover',
    command: 'new-tab-in-group',
  })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(h.capabilityCalls.length, 1)
  assert.deepEqual(h.capabilityCalls[0], {
    capability: 'workspace-creation',
    command: 'open',
    argument: {
      workspace: { rootPath, label: 'Handover', kind: 'project' },
      groupId: 'group-handover',
      pinned: true,
      collapsed: false,
    },
  })

  // Toggling collapse on an empty project updates its collapsed state cleanly.
  h.emit({
    protocolVersion: h.state().protocolVersion,
    shellId: h.state().shellId,
    commandId: 'cmd-collapse',
    sourceRevision: h.state().revision,
    sourceNativeRevision: 3,
    sourceNativeLayoutRevision: 1,
    action: 'group-command',
    groupId: 'group-handover',
    command: 'toggle-collapsed',
  })
  assert.equal(h.state().tabGroups[0].collapsed, true)

  // Session persistence writes the empty project group even with no savedGroupId.
  const storageDir = mkdtempSync(join(tmpdir(), 'radius-session-storage-'))
  try {
    const store = createProfileSessionStorage()
    const receipt = store.prepareWindow({
      storagePath: storageDir,
      sessionId: 'win-1',
      windowState: { bounds: { x: 0, y: 0, width: 1200, height: 800 } },
      active: true,
      skipPreparedEmpty: false,
      capture: {
        windowId: 1,
        modelRevision: '3',
        layoutRevision: '1',
        presentationRevision: '1',
        flags: 0,
        warnings: 0,
        sessionJSON: JSON.stringify({
          schemaVersion: 1,
          window: {
            tabs: [],
            groups: [],
            activeTabId: null,
            layout: { slots: [], activeSlotId: null },
          },
        }),
      },
      excludedTabIds: [],
      emptyProjectGroups: h.adapter.getEmptyProjectGroups(),
    })
    assert.equal(receipt.skipped, false)
    const written = JSON.parse(readFileSync(join(storageDir, `BrowserTabSession.json.radius-${receipt.token}.tmp`), 'utf8'))
    const restored = normalizeBrowserShellProfileTabSessionSnapshot(written)?.windows[0]
    assert.ok(restored)
    assert.equal(restored.groups.length, 1)
    assert.equal(restored.groups[0].name, 'Handover')
    assert.equal(restored.groups[0].preserveWhenEmpty, true)
    assert.equal(restored.groups[0].collapsed, true)
    store.close()
  } finally {
    rmSync(storageDir, { recursive: true, force: true })
  }

  // Explicit close-group removes the empty project.
  h.emit({
    protocolVersion: h.state().protocolVersion,
    shellId: h.state().shellId,
    commandId: 'cmd-close-group',
    sourceRevision: h.state().revision,
    sourceNativeRevision: 3,
    sourceNativeLayoutRevision: 1,
    action: 'group-command',
    groupId: 'group-handover',
    command: 'close-group',
  })
  // Stale supplemental entries for a dismissed projectId (even under another alias) stay hidden.
  h.setModel(emptyModel({
    revision: 4,
    ids: [20],
    activeTabId: 20,
    states: [{ id: 20, url: 'radius://chat/c2', title: 'Chat', groupId: 8 }],
    groups: [{
      id: 8,
      title: 'Handover',
      collapsed: false,
      metadataJson: JSON.stringify({
        radius: { group: { id: 'group-handover', name: 'Handover', pinned: true, kind: 'project-chat', managed: true, projectId } },
      }),
    }],
  }))
  assert.equal(h.adapter.dismissProjectGroup('group-handover'), true)
  h.adapter.present({
    ...h.state(),
    shellId: 'renderer',
    revision: 100,
    tabGroups: [{
      id: `project-chat:${encodeURIComponent(rootPath)}`,
      managed: true,
      pinned: true,
      name: 'Handover',
      tabIds: [],
      collapsed: false,
      kind: 'project-chat',
      projectId,
      workspaceKind: 'project',
    }],
  })
  h.setModel(emptyModel({ revision: 5 }))
  assert.equal(h.state().tabGroups.length, 0)
  assert.equal(h.state().tabSections.length, 0)
})

test('projectAppKitWindow ignores supplemental section rootPath injection even for empty projects', () => {
  const realRoot = '/workspaces/Documents/Radius/real-proj'
  const projected = projectAppKitWindow(emptyModel(), presentation(), 1, {
    ...projectAppKitWindow(emptyModel(), presentation(), 1, null),
    tabGroups: [{
      id: 'group-1',
      managed: true,
      pinned: true,
      name: 'Real Proj',
      tabIds: [],
      collapsed: false,
      kind: 'project-chat',
      projectId: projectIdForRootPath(realRoot),
      workspaceKind: 'project',
    }],
    tabSections: [{
      id: 'spoofed',
      title: 'Spoofed',
      rootPath: '/etc/passwd',
      groupIds: ['group-1'],
      collapsed: true,
    }],
  })
  assert.equal(projected.tabSections.length, 1)
  assert.equal(projected.tabSections[0].rootPath, realRoot)
  assert.equal(projected.tabSections[0].title, 'Real Proj')
})

test('WindowGroupService renames live and empty project groups including metadata, projectId, and chat restore scope', async () => {
  const oldRoot = '/workspaces/Documents/Radius/handover'
  const newRoot = '/workspaces/Documents/Radius/renamed-handover'
  const oldProjectId = projectIdForRootPath(oldRoot)
  const newProjectId = projectIdForRootPath(newRoot)
  const oldScopeId = getBrowserShellConversationScopeId({ browserTabId: 11, projectPath: oldRoot })
  const newScopeId = getBrowserShellConversationScopeId({ browserTabId: 11, projectPath: newRoot })

  const model = emptyModel({
    revision: 5,
    ids: [11],
    activeTabId: 11,
    states: [{
      id: 11,
      url: 'radius://chat/conv-1',
      title: 'Chat',
      groupId: 9,
      metadata: {
        radius: {
          tabExtras: { projectPath: oldRoot, projectLabel: 'Handover', persistenceRootPath: oldRoot, workspaceKind: 'project' },
          chat: { conversationId: 'conv-1', scopeId: oldScopeId, projectPath: oldRoot, projectLabel: 'Handover', persistenceRootPath: oldRoot },
        },
      },
    }],
    groups: [{
      id: 9,
      title: 'Handover',
      collapsed: false,
      metadataJson: JSON.stringify({
        radius: { group: { id: 'group-p', name: 'Handover', pinned: true, kind: 'project-chat', managed: true, projectId: oldProjectId, workspaceKind: 'project' } },
      }),
    }],
  })
  const transactions: Array<{ expectedRevision: number; operations: Record<string, unknown>[] }> = []
  let emptyGroup: {
    id: string; name: string; tabIds: number[]; collapsed: boolean; createdAt: number;
    kind: 'project-chat'; managed: true; projectId: string; workspaceKind: 'project'
  } | undefined = {
    id: 'group-empty',
    name: 'Empty',
    tabIds: [],
    collapsed: false,
    createdAt: 100,
    kind: 'project-chat',
    managed: true,
    projectId: oldProjectId,
    workspaceKind: 'project',
  }
  const closedCalls: Array<{ groupId: string; nativeGroupId?: number }> = []
  const service = new WindowGroupService({
    read: () => model,
    transaction: plan => { transactions.push(plan); return { success: true, error: '' } },
    ungroup: () => true,
    authorize: () => () => true,
    excludedTabIds: () => new Set(),
    renameWorktree: async () => { throw new Error('unexpected') },
    findEmptyProjectGroup: id => (emptyGroup?.id === id ? emptyGroup : undefined),
    closeProject: async (groupId, nativeGroupId) => {
      closedCalls.push({ groupId, nativeGroupId })
      if (emptyGroup?.id === groupId) emptyGroup = undefined
      return true
    },
    renameProject: async (_group, name) => ({
      previousRootPath: oldRoot,
      rootPath: newRoot,
      label: name,
      projectId: newProjectId,
    }),
  })

  const liveResult = await service.execute('rename', { groupId: 'group-p', name: 'Renamed Handover', expectedRevision: 5 }) as Record<string, unknown>
  assert.equal(liveResult.projectRenamed, true)
  assert.equal(liveResult.rootPath, newRoot)
  assert.equal(liveResult.projectId, newProjectId)
  assert.equal(transactions.length, 1)
  const ops = transactions[0].operations
  const tabOp = ops.find(op => op.type === 'setTabMetadata') as { metadata: { radius: { tabExtras: Record<string, unknown>; chat: Record<string, unknown> } } }
  assert.equal(tabOp.metadata.radius.tabExtras.projectPath, newRoot)
  assert.equal(tabOp.metadata.radius.tabExtras.projectLabel, 'Renamed Handover')
  assert.equal(tabOp.metadata.radius.chat.projectPath, newRoot)
  assert.equal(tabOp.metadata.radius.chat.scopeId, newScopeId)
  const groupOp = ops.find(op => op.type === 'updateTabGroup') as { title: string; metadata: { radius: { group: Record<string, unknown> } } }
  assert.equal(groupOp.title, 'Renamed Handover')
  assert.equal(groupOp.metadata.radius.group.projectId, newProjectId)

  const emptyResult = await service.execute('rename', { groupId: 'group-empty', name: 'Renamed Empty', expectedRevision: 5 }) as Record<string, unknown>
  assert.equal(emptyResult.projectRenamed, true)
  assert.equal(emptyResult.nativeCommitted, true)

  const liveClosedCalls: Array<{ groupId: string; nativeGroupId?: number }> = []
  const liveCloseService = new WindowGroupService({
    read: () => model,
    transaction: () => ({ success: true, error: '' }),
    ungroup: () => true,
    authorize: () => () => true,
    excludedTabIds: () => new Set(),
    renameWorktree: async () => { throw new Error('unexpected') },
    closeProject: async (groupId, nativeGroupId) => {
      liveClosedCalls.push({ groupId, nativeGroupId })
      return true
    },
  })
  await liveCloseService.execute('close-project', { groupId: 'group-p' })
  assert.deepEqual(liveClosedCalls, [{ groupId: 'group-p', nativeGroupId: 9 }])

  await service.execute('close-project', { groupId: 'group-empty' })
  assert.deepEqual(closedCalls, [{ groupId: 'group-empty', nativeGroupId: undefined }])
})

test('renderer project rename syncs native projectId, context menu rename availability, and chat host scopes', () => {
  const oldRoot = '/workspaces/Documents/Radius/handover'
  const newRoot = '/workspaces/Documents/Radius/renamed-handover'
  const oldProjectId = projectIdForRootPath(oldRoot)
  const newProjectId = projectIdForRootPath(newRoot)

  const merged = mergeNativeAndProductTabGroups(
    [{
      id: 'group-1', nativeGroupId: 5, name: 'Handover', tabIds: [1], collapsed: false,
      createdAt: 1, kind: 'project-chat', managed: true, projectId: oldProjectId, workspaceKind: 'project',
    }],
    [{
      id: 'group-1', nativeGroupId: 5, name: 'Renamed Handover', tabIds: [1], collapsed: false,
      createdAt: 1, kind: 'project-chat', managed: true, projectId: newProjectId, workspaceKind: 'project',
    }],
    [1],
  )
  assert.equal(merged[0].name, 'Renamed Handover')
  assert.equal(merged[0].projectId, newProjectId)

  const finderTargetState = {
    conversationsByScopeId: {},
    conversationHistoryByScopeId: {},
    projectsById: {},
    tabExtrasById: {},
  }
  const menuRequest = buildGroupContextMenuShowRequest({
    group: merged[0],
    finderTargetState,
    screenX: 0,
    screenY: 0,
  })
  assert.equal(menuRequest.canRenameGroup, true)
  assert.equal(menuRequest.canPinGroup, false)

  const tabMenuRequest = buildTabContextMenuShowRequest({
    tabs: [{ tabId: 1, url: 'radius://chat/c1' }],
    tabId: 1,
    tab: { tabId: 1, url: 'radius://chat/c1' },
    groups: [merged[0]],
    group: merged[0],
    bookmarkFolders: [],
    finderTargetState,
    screenX: 0,
    screenY: 0,
  })
  assert.equal(tabMenuRequest.canRenameGroup, true)

  const sectionMenu = buildTabContextMenuModel({
    sectionId: 'project:/workspaces/Documents/Radius/handover',
    sectionCollapsed: false,
    groupId: 'group-1',
    canRenameGroup: true,
    canCreateWorktree: true,
    canCloseProjectSection: true,
    screenX: 0,
    screenY: 0,
  })
  assert.deepEqual(
    sectionMenu.items.map(item => item.kind === 'separator' ? '-' : item.label),
    ['New Worktree', 'Rename...', 'Settings', '-', 'Close Project'],
  )

  const deps: ChatHostReducerDeps = {
    normalizeRuntimeProvider: p => p ?? 'pi',
    defaultModelForProvider: () => 'claude',
    defaultIntelligenceLevel: 'medium',
    defaultSpeed: 'normal',
    credentialSourceForRuntimeModel: () => undefined,
    normalizeIntelligenceLevel: l => (l as never) ?? 'medium',
    normalizeSpeed: s => (s as never) ?? 'normal',
  }
  const initial = createInitialBrowserShellChatHostState()
  const oldScopeId = getBrowserShellConversationScopeId({ browserTabId: 0, projectPath: oldRoot })
  const newScopeId = getBrowserShellConversationScopeId({ browserTabId: 0, projectPath: newRoot })
  const seeded = {
    ...initial,
    projectsById: {
      [oldProjectId]: { id: oldProjectId, label: 'Handover', rootPath: oldRoot, createdAt: 100, lastUsedAt: 100, kind: 'project' as const },
    },
    tabExtrasById: { 1: { projectPath: oldRoot, projectLabel: 'Handover', persistenceRootPath: oldRoot, workspaceKind: 'project' as const } },
    conversationsByScopeId: {
      [oldScopeId]: [{ id: 'c1', label: 'Hello', createdAt: 10, lastUsedAt: 10, projectId: oldProjectId, workspace: { kind: 'project' as const, cwdPath: oldRoot, projectId: oldProjectId } }],
    },
  }
  const next = applyProjectTabBindingEventToChatHostState(seeded, {
    kind: 'renamed',
    previousExtrasByTabId: { 1: seeded.tabExtrasById[1] },
    previousRootPath: oldRoot,
    tabIds: [1],
    workspace: { id: newProjectId, kind: 'project', label: 'Renamed Handover', rootPath: newRoot },
  }, deps, 200)

  assert.equal(next.projectsById[oldProjectId], undefined)
  assert.equal(next.projectsById[newProjectId]?.label, 'Renamed Handover')
  assert.equal(next.tabExtrasById[1]?.projectPath, newRoot)
  assert.deepEqual(next.conversationsByScopeId[oldScopeId], [])
  assert.equal(next.conversationsByScopeId[newScopeId]?.[0]?.projectId, newProjectId)
  assert.equal(next.conversationsByScopeId[newScopeId]?.[0]?.workspace?.kind, 'project')
})
