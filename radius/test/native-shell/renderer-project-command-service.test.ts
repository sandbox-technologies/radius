import assert from 'node:assert/strict'
import test from 'node:test'
import { startWindowSession } from '../../src/renderer/browser-runtime/window-session'
import type { BrowserWindowCommand } from '@inspector/browser-runtime'

import type { ProjectRecord } from '../../src/renderer/features/chat/context/chat-conversations-state.ts'
import { projectIdForRootPath } from '../../src/renderer/features/chat/lib/chat-project-domain.ts'
import type { TabGroup } from '../../src/renderer/features/tabs/groups/tab-groups.ts'
import type { BrowserTab } from '../../src/renderer/features/tabs/runtime/browser-tab-model.ts'
import type { ProjectTabBindingPublisher } from '../../src/renderer/features/tabs/runtime/project-tab-binding-service.ts'
import {
  RendererProjectCommandService,
  type RendererProjectCommandContext,
} from '../../src/renderer/features/tabs/runtime/renderer-project-command-service.ts'
import type { RendererProjectWorkspaceHost } from '../../src/renderer/features/tabs/runtime/project-workspace-service.ts'
import type { BrowserShellWorkspaceRecord } from '../../src/shared/worktrees/contracts.ts'
import { browserShellTabExtrasFromMetadata } from '../../src/renderer/features/tabs/state/tab-extras-store.ts'

function workspace(overrides: Partial<BrowserShellWorkspaceRecord> = {}): BrowserShellWorkspaceRecord {
  return {
    id: 'workspace-2',
    kind: 'worktree',
    rootPath: '/repo/.worktrees/repo_2',
    label: 'repo_2',
    createdAt: 1,
    lastUsedAt: 1,
    updatedAt: 1,
    sourceProjectPath: '/repo',
    ...overrides,
  }
}

function project(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: 'project:repo',
    rootPath: '/repo',
    label: 'Repo',
    kind: 'project',
    createdAt: 1,
    lastUsedAt: 1,
    ...overrides,
  }
}

function group(overrides: Partial<TabGroup> = {}): TabGroup {
  return {
    id: 'group-1',
    name: 'Group',
    tabIds: [7],
    collapsed: false,
    createdAt: 1,
    ...overrides,
  }
}

function harness() {
  const calls: string[] = []
  const createdPlacements: unknown[] = []
  const createdMetadata: unknown[] = []
  const attachmentPinnedGroupIndexes: Array<number | undefined> = []
  const host: RendererProjectWorkspaceHost = {
    create: async (request) => {
      calls.push(`create:${request.sourceProjectPath}:${request.label}`)
      return { success: true, workspace: workspace({ label: request.label }) }
    },
    createWithDialog: async () => ({ success: false, error: 'Unexpected dialog.' }),
    deleteWithConfirmation: async () => ({ success: true, workspaceId: 'workspace-2' }),
    list: async () => ({ success: true, worktrees: [] }),
    rename: async (request) => ({
      success: true,
      workspace: workspace({ label: request.label }),
    }),
    runSetup: async () => ({
      success: true,
      snapshot: {
        workspaceId: 'workspace-2',
        projectPath: '/repo/.worktrees/repo_2',
        status: 'running',
        output: '',
      },
    }),
  }
  const bindings: ProjectTabBindingPublisher = {
    attach: () => calls.push('binding-attach'),
    rename: () => calls.push('binding-rename'),
  }
  const context: RendererProjectCommandContext = {
    commitNativeAttachment: (input) => {
      calls.push('native-attach')
      attachmentPinnedGroupIndexes.push(input.group.pinnedGroupIndex)
      return {
        groupId: 'project-group',
        nativeResult: { acceptedRevision: 3, acceptedLayoutRevision: 4 },
        snapshot: {},
      } as ReturnType<RendererProjectCommandContext['commitNativeAttachment']>
    },
    commitNativeWorktreeRename: async () => null,
    createBackgroundTab: async (_url, options) => {
      calls.push('create-tab')
      createdPlacements.push(options?.placement)
      createdMetadata.push(options?.metadata)
      return 7
    },
    deleteNativeTabGroup: async (groupId) => {
      calls.push(`delete:${groupId}`)
    },
    getWebContentsById: (tabId) => tabId === null || tabId === undefined
      ? null
      : { id: tabId } as ReturnType<RendererProjectCommandContext['getWebContentsById']>,
    nativeRevision: 2,
    projectsById: {
      [projectIdForRootPath('/repo')]: project(),
    },
    renameNativeTabGroup: (groupId, name) => {
      calls.push(`rename:${groupId}:${name}`)
      return true
    },
    setActiveTab: async (tabId) => {
      calls.push(`activate:${tabId}`)
    },
    tabExtrasById: {},
    tabGroups: [
      group(),
      group({
        id: 'project-group',
        kind: 'project-chat',
        managed: true,
        name: 'Repo',
        pinned: true,
        projectId: projectIdForRootPath('/repo'),
        tabIds: [5],
      }),
      group({
        id: 'worktree-group',
        kind: 'project-chat',
        managed: true,
        name: 'Repo 2',
        pinned: true,
        tabIds: [6],
      }),
    ],
    tabs: [5, 6, 7].map((tabId) => ({
      tabId,
      pinned: false,
      metadata: {},
    } as BrowserTab)),
  }
  const state = {
    preserveActiveStreamingChat: false,
    projectsById: context.projectsById,
    tabExtrasById: context.tabExtrasById,
  }
  return {
    attachmentPinnedGroupIndexes,
    calls,
    context,
    createdPlacements,
    createdMetadata,
    service: new RendererProjectCommandService(
      host,
      bindings,
      () => state,
      (tabId) => calls.push(`prepare:${tabId}`),
    ),
    state,
  }
}

test('renderer project command service rejects commands until a runtime owner binds it', async () => {
  const { service } = harness()

  assert.deepEqual(await service.renameTabGroup('group-1', 'Renamed'), {
    status: 'rejected',
    message: 'Project commands are not available yet.',
  })
})

test('renderer project command service keeps the newest owner and routes ordinary group rename', async () => {
  const result = harness()
  const oldOwner = {}
  const newOwner = {}
  const releaseOldOwner = result.service.bind(oldOwner, () => result.context)
  result.service.bind(newOwner, () => result.context)
  releaseOldOwner()

  assert.deepEqual(await result.service.renameTabGroup('group-1', 'Renamed'), {
    status: 'completed',
    value: undefined,
  })
  assert.deepEqual(result.calls, ['rename:group-1:Renamed'])
})

test('renderer project command service commits project attachment before publishing bindings', async () => {
  const result = harness()
  result.service.bind({}, () => result.context)

  assert.deepEqual(await result.service.attachProjectToBrowserTabAndGroup(
    7,
    '/repo',
    'Repo',
    { workspaceKind: 'project' },
  ), {
    status: 'completed',
    value: {
      acceptedLayoutRevision: 4,
      acceptedRevision: 3,
      groupId: 'project-group',
      tabId: 7,
    },
  })
  assert.deepEqual(result.calls, ['native-attach', 'binding-attach'])
})

test('renderer project command service preserves project-section placement for worktree creation', async () => {
  const result = harness()
  result.service.bind({}, () => result.context)

  const command = await result.service.createWorktreeFromProjectSection({
    groupIds: ['project-group', 'worktree-group'],
    rootPath: '/repo',
    title: 'Fallback',
  })

  assert.equal(command.status, 'completed')
  assert.equal(
    (result.createdPlacements[0] as { after?: { id?: number } } | undefined)?.after?.id,
    6,
  )
  assert.deepEqual(result.attachmentPinnedGroupIndexes, [2])
  assert.equal(result.calls[0], 'create:/repo:Repo')
  // Native page readiness can arrive before group attachment completes.
  // The metadata on the create command must be enough for that first snapshot.
  assert.deepEqual(browserShellTabExtrasFromMetadata(result.createdMetadata[0]), {
    projectPath: '/repo/.worktrees/repo_2',
    projectLabel: 'Repo',
    persistenceRootPath: '/repo/.worktrees/repo_2',
    workspaceKind: 'worktree',
    workspaceId: 'workspace-2',
    sourceProjectPath: '/repo',
  })
})

test('renderer project command service preserves an active streaming chat when opening a worktree', async () => {
  const result = harness()
  result.state.preserveActiveStreamingChat = true
  result.service.bind({}, () => result.context)

  const command = await result.service.createWorktreeFromProjectSection({
    groupIds: [],
    rootPath: '/repo',
  })

  assert.equal(command.status, 'completed')
  assert.equal(result.calls.includes('activate:7'), false)
})

test('managed rename needs no React project state and preserves main rejection and durable partial results', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const commands: BrowserWindowCommand[] = []
  let unload = () => {}, receipt: unknown = { groupId: 'owned' }, rejected = false
  const f = harness()
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    webContents: {}, addEventListener(event: string, callback: () => void) { if (event === 'unload') unload = callback }, removeEventListener() {},
    browserShell: { windowSession: {
      connect: async () => ({ revision: 1, model: { revision: 9, layoutRevision: 3, activeTabId: 42, ids: [42],
        states: [{ id: 42 }], groups: [], layout: { slots: [], activeSlotId: null, focusedCellId: null } } }),
      subscribe: () => () => {}, disconnect: async () => {},
      command: async (_token: string, command: BrowserWindowCommand) => {
        commands.push(command)
        if (rejected) throw Error('native group conflict')
        return receipt
      },
    } },
  } })
  try {
    await startWindowSession()
    assert.deepEqual(await f.service.renameTabGroup('owned', 'Renamed'), { status: 'completed', value: undefined })
    assert.deepEqual(commands, [{ type: 'capability', capability: 'tab-groups', command: 'rename',
      argument: { groupId: 'owned', name: 'Renamed', expectedRevision: 9 } }])
    receipt = { groupId: 'owned', worktreeRenamed: true, nativeCommitted: false, warning: 'Durable name saved; native group disappeared.' }
    assert.deepEqual(await f.service.renameTabGroup('owned', 'Renamed'), { status: 'completed', value: undefined,
      warning: 'Durable name saved; native group disappeared.' })
    rejected = true
    assert.deepEqual(await f.service.renameTabGroup('owned', 'Renamed'), { status: 'rejected', message: 'native group conflict' })
    rejected = false
    for (const invalid of [null, {}, { groupId: 7 }, { groupId: 'owned', worktreeRenamed: true },
      { groupId: 'owned', nativeCommitted: false }, { groupId: 'owned', worktreeRenamed: true, nativeCommitted: false }]) {
      receipt = invalid
      assert.deepEqual(await f.service.renameTabGroup('owned', 'Renamed'), { status: 'rejected', message: 'Invalid main group rename receipt' })
    }
    assert.deepEqual(f.calls, [], 'main results never fall through to renderer metadata/workspace writes')
  } finally {
    unload()
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
