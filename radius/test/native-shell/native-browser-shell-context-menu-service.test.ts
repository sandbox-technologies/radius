import assert from 'node:assert/strict'
import test from 'node:test'

import {
  NativeBrowserShellContextMenuService,
  type NativeBrowserShellContextMenuActions,
  type NativeBrowserShellContextMenuHost,
} from '../../src/renderer/features/native-shell/native-browser-shell-context-menu-service.ts'
import {
  NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
  type NativeBrowserShellIntent,
} from '../../src/shared/native-shell/contracts.ts'
import type { NativeBrowserShellHoverCardService } from '../../src/renderer/features/native-shell/native-browser-shell-hover-card-service.ts'
import type { NativeBrowserShellProjectService } from '../../src/renderer/features/native-shell/native-browser-shell-project-service.ts'
import { buildRadiusCoreProjectSettingsPageUrl, parseProjectSettingsPageUrl } from '../../src/shared/internal-pages/urls.ts'
import { sidebarProjectSectionIdForRootPath } from '../../src/renderer/features/tabs/lib/sidebar-sections.ts'

function tabIntent(): Extract<NativeBrowserShellIntent, { action: 'open-tab-context-menu' }> {
  return {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    commandId: 'tab-context-command',
    sourceRevision: 1,
    sourceNativeRevision: 2,
    sourceNativeLayoutRevision: 3,
    shellId: 'native-session-test',
    action: 'open-tab-context-menu',
    tabId: 1,
    groupId: null,
    anchorRect: { x: 10, y: 20, width: 180, height: 30 },
    point: { x: 30, y: 35 },
  }
}

function groupIntent(): Extract<NativeBrowserShellIntent, { action: 'open-group-context-menu' }> {
  return {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    commandId: 'group-context-command',
    sourceRevision: 1,
    sourceNativeRevision: 2,
    sourceNativeLayoutRevision: 3,
    shellId: 'native-session-test',
    action: 'open-group-context-menu',
    groupId: 'group-1',
    anchorRect: { x: 10, y: 20, width: 180, height: 30 },
    point: { x: 30, y: 35 },
  }
}

function makeHost(
  response: Awaited<ReturnType<NativeBrowserShellContextMenuHost['show']>>,
  calls: string[],
): NativeBrowserShellContextMenuHost {
  return {
    moveToSpace: async (target, spaceId, point, rect) => {
      calls.push(`move-space:${JSON.stringify(target)}:${spaceId}:${point.x}:${point.y}:${rect.x}:${rect.y}`)
    },
    addBookmarkToFolder: async () => {},
    getWindowScreenOrigin: () => ({ x: 100, y: 200 }),
    listBookmarkFolders: async () => [],
    openBookmarkEditor: async () => {},
    promptForName: (title) => {
      calls.push(`prompt:${title}`)
      return 'Renamed'
    },
    runWithBookmarkAnchor: async () => {},
    show: async (request) => {
      calls.push(
        `show:${request.screenX}:${request.screenY}:${request.presentationTarget ?? ''}`
          + `:${request.nativeAnchorPoint?.x ?? ''}:${request.nativeAnchorPoint?.y ?? ''}`,
      )
      return response
    },
    writeClipboard: async (value) => { calls.push(`clipboard:${value}`) },
  }
}

function makeActions(calls: string[]): NativeBrowserShellContextMenuActions {
  return {
    tabs: [{
      tabId: 1,
      title: 'One',
      url: 'https://one.test',
      pinned: false,
      muted: false,
      favicons: [],
    }],
    tabGroups: [{
      id: 'group-1',
      name: 'Group',
      tabIds: [1],
      collapsed: false,
      createdAt: 1,
      pinned: false,
    }],
    tabSlots: [{
      slotId: 'slot-1',
      root: {
        kind: 'split',
        id: 'split-1',
        axis: 'horizontal',
        children: [
          { kind: 'leaf', id: 'cell-1', tabId: 1 },
          { kind: 'leaf', id: 'cell-2', tabId: 2 },
        ],
      },
      leaves: [
        { kind: 'leaf', id: 'cell-1', tabId: 1 },
        { kind: 'leaf', id: 'cell-2', tabId: 2 },
      ],
      active: true,
      split: true,
    }],
    getFinderTargetState: () => ({
      conversationsByScopeId: {},
      conversationHistoryByScopeId: {},
      projectsById: {},
      tabExtrasById: {},
    }),
    getWebContentsById: () => null,
    moveSplitTab: async (tabId, direction) => { calls.push(`move:${tabId}:${direction}`) },
    renameTabGroup: (groupId, name) => { calls.push(`rename:${groupId}:${name}`) },
    setActiveTab: async (tabId, options) => {
      calls.push(`active:${tabId}:${options?.focusedCellId ?? ''}`)
    },
  } as unknown as NativeBrowserShellContextMenuActions
}

function makeHoverCard(calls: string[]): Pick<NativeBrowserShellHoverCardService, 'hide' | 'runAction'> {
  return {
    hide: () => { calls.push('hide-hover') },
    runAction: (tabId, buttonId) => { calls.push(`hover-action:${tabId}:${buttonId}`) },
  }
}

function makeProjects(calls: string[]): Pick<
  NativeBrowserShellProjectService,
  'createWorktreeFromGroup' | 'deleteWorktreeFromGroup'
> {
  return {
    createWorktreeFromGroup: (groupId) => {
      calls.push(`create-worktree:${groupId}`)
      return true
    },
    deleteWorktreeFromGroup: (groupId) => {
      calls.push(`delete-worktree:${groupId}`)
      return true
    },
  }
}

test('New Group with Tab does not turn a generated default into an explicit name', async () => {
  const calls: string[] = []
  const actions = makeActions(calls)
  const creations: unknown[][] = []
  actions.createGroupWithTab = (...args) => { creations.push(args); return 'new-group' }
  const service = new NativeBrowserShellContextMenuService(
    () => actions,
    makeHost({ action: 'new-group-with-tab' }, calls),
    makeHoverCard(calls),
    makeProjects(calls),
  )
  await service.openTab(tabIntent())
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(creations, [[1]])
})

test('membership menu completion waits for main acceptance and propagates rejection', async () => {
  const calls: string[] = [], actions = makeActions(calls)
  let resolve!: () => void
  let entered!: () => void
  const started = new Promise<void>(done => { entered = done })
  const pending = new Promise<void>(done => { resolve = done })
  actions.addTabToGroup = async (tabId, groupId) => {
    assert.equal(tabId, 1); assert.equal(groupId, 'group-1')
    entered(); await pending
  }
  const service = new NativeBrowserShellContextMenuService(
    () => actions, makeHost({ action: 'add-tab-to-group', targetGroupId: 'group-1' }, calls),
    makeHoverCard(calls), makeProjects(calls),
  )
  let completed = false
  const opening = service.openTab(tabIntent()).then(() => { completed = true })
  await started
  await new Promise<void>(done => setImmediate(done))
  assert.equal(completed, false)
  resolve(); await opening; assert.equal(completed, true)
  actions.addTabToGroup = async () => { throw Error('native rejected membership') }
  await assert.rejects(service.openTab(tabIntent()), /native rejected membership/)
  actions.addTabToGroup = async () => false
  await assert.rejects(service.openTab(tabIntent()), /membership was rejected/)
})

test('tab context menu converts coordinates and routes split movement semantically', async () => {
  const calls: string[] = []
  const service = new NativeBrowserShellContextMenuService(
    () => makeActions(calls),
    makeHost({ action: 'move-tab-right' }, calls),
    makeHoverCard(calls),
    makeProjects(calls),
  )

  await service.openTab(tabIntent())
  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.deepEqual(calls, [
    'hide-hover',
    'show:0:0:native-shell-tab:30:35',
    'active:1:cell-1',
    'move:1:right',
  ])
})

test('group context menu copies links from the current group membership', async () => {
  const calls: string[] = []
  const service = new NativeBrowserShellContextMenuService(
    () => makeActions(calls),
    makeHost({ action: 'copy-group-links' }, calls),
    makeHoverCard(calls),
    makeProjects(calls),
  )
  await service.openGroup(groupIntent())
  assert.equal(calls.at(-1), 'clipboard:https://one.test')
})

test('group context menu routes rename through the injected project command', async () => {
  const calls: string[] = []
  const service = new NativeBrowserShellContextMenuService(
    () => makeActions(calls),
    makeHost({ action: 'rename-group' }, calls),
    makeHoverCard(calls),
    makeProjects(calls),
  )

  await service.openGroup(groupIntent())

  assert.deepEqual(calls, [
    'hide-hover',
    'show:0:0:native-shell-group:30:35',
    'prompt:Rename Tab Group',
    'rename:group-1:Renamed',
  ])
})

test('native-handled rename actions never reopen a renderer prompt', async () => {
  const tabCalls: string[] = []
  const tabService = new NativeBrowserShellContextMenuService(
    () => makeActions(tabCalls),
    makeHost({ action: 'rename-tab', handledInNative: true }, tabCalls),
    makeHoverCard(tabCalls),
    makeProjects(tabCalls),
  )
  await tabService.openTab(tabIntent())
  assert.deepEqual(tabCalls, [
    'hide-hover',
    'show:0:0:native-shell-tab:30:35',
  ])

  const groupCalls: string[] = []
  const groupService = new NativeBrowserShellContextMenuService(
    () => makeActions(groupCalls),
    makeHost({ action: 'rename-group', handledInNative: true }, groupCalls),
    makeHoverCard(groupCalls),
    makeProjects(groupCalls),
  )
  await groupService.openGroup(groupIntent())
  assert.deepEqual(groupCalls, [
    'hide-hover',
    'show:0:0:native-shell-group:30:35',
  ])
})

test('tab context menu routes split actions through the hover-card service', async () => {
  const calls: string[] = []
  const service = new NativeBrowserShellContextMenuService(
    () => makeActions(calls),
    makeHost({ action: 'open-as-split' }, calls),
    makeHoverCard(calls),
    makeProjects(calls),
  )

  await service.openTab(tabIntent())

  assert.deepEqual(calls, [
    'hide-hover',
    'show:0:0:native-shell-tab:30:35',
    'hover-action:1:split',
  ])
})

test('group context menu routes worktree creation through the project service', async () => {
  const calls: string[] = []
  const service = new NativeBrowserShellContextMenuService(
    () => makeActions(calls),
    makeHost({ action: 'create-worktree' }, calls),
    makeHoverCard(calls),
    makeProjects(calls),
  )

  await service.openGroup(groupIntent())

  assert.deepEqual(calls, [
    'hide-hover',
    'show:0:0:native-shell-group:30:35',
    'create-worktree:group-1',
  ])
})

test('context menu ignores commands when the target disappears while the menu is open', async () => {
  const calls: string[] = []
  let actions = makeActions(calls)
  const host = makeHost({ action: 'close-tab' }, calls)
  const show = host.show
  host.show = async (request) => {
    const response = await show(request)
    actions = { ...actions, tabs: [] }
    return response
  }
  const service = new NativeBrowserShellContextMenuService(
    () => actions,
    host,
    makeHoverCard(calls),
    makeProjects(calls),
  )

  await service.openTab(tabIntent())

  assert.deepEqual(calls, ['hide-hover', 'show:0:0:native-shell-tab:30:35'])
})

function sectionHarness(response: Awaited<ReturnType<NativeBrowserShellContextMenuHost['show']>>) {
  const calls: string[] = []
  const actions = makeActions(calls)
  const section = {
    id: sidebarProjectSectionIdForRootPath('/owned/project'),
    title: 'Project',
    rootPath: '/owned/project',
    groupIds: ['worktree', 'root'],
    collapsed: false,
  }
  // Production project ids are always derived from the root path (projectIdForRootPath);
  // section grouping resolves worktree ancestry by that id (5eaafa80a8).
  const worktreeProjectId = sidebarProjectSectionIdForRootPath('/owned/worktree')
  actions.tabGroups = ['worktree', 'root'].map((id) => ({
    id, projectId: id === 'root' ? section.id : worktreeProjectId, kind: 'project-chat' as const, name: id,
    tabIds: [id === 'root' ? 1 : 2], collapsed: false, createdAt: 1,
  }))
  const finderState = actions.getFinderTargetState()
  actions.getFinderTargetState = () => ({
    ...finderState,
    projectsById: {
      [section.id]: { id: section.id, kind: 'project', rootPath: '/owned/project', label: 'Project' },
      [worktreeProjectId]: {
        id: worktreeProjectId, kind: 'worktree', rootPath: '/owned/worktree',
        sourceProjectPath: '/owned/project', label: 'Worktree',
      },
    },
  })
  const createdPages: Array<{ groupId: string; url: string | undefined }> = []
  actions.addTabToGroupRight = async (groupId, url) => {
    createdPages.push({ groupId, url })
    return 3
  }
  actions.deleteTabGroup = (groupId) => { calls.push(`close:${groupId}`) }
  const host = makeHost(response, calls)
  const service = new NativeBrowserShellContextMenuService(
    () => actions, host, makeHoverCard(calls), makeProjects(calls),
  )
  const { groupId: _groupId, ...envelope } = groupIntent()
  void _groupId // Section intents deliberately exclude the group identity.
  const intent = {
    ...envelope, action: 'open-section-context-menu' as const,
    sectionId: section.id, collapsed: true,
  }
  return { actions, calls, createdPages, host, intent, section, service }
}

test('project Settings uses the root group, not the active tab or first worktree', async () => {
  const h = sectionHarness({ action: 'open-project-settings' })
  await h.service.openSection(h.intent, h.section)
  assert.equal(h.createdPages.length, 1)
  assert.equal(h.createdPages[0].groupId, 'root')
  assert.deepEqual(parseProjectSettingsPageUrl(h.createdPages[0].url!), {
    projectPath: '/owned/project', projectLabel: 'Project', section: null,
  })
  assert.deepEqual(h.calls, ['hide-hover', 'show:0:0:native-shell-section:30:35', 'active:3:'])
})

test('project Settings reuses an existing settings tab with a normalized root path', async () => {
  const h = sectionHarness({ action: 'open-project-settings' })
  h.actions.tabs = [{ ...h.actions.tabs[0], tabId: 9, url: buildRadiusCoreProjectSettingsPageUrl({
    projectPath: '/owned/project/', projectLabel: 'Project',
  }) }]
  await h.service.openSection(h.intent, h.section)
  assert.deepEqual(h.createdPages, [])
  assert.equal(h.calls.at(-1), 'active:9:')
})

test('project menu carries the clicked section and native collapse state to its anchor', async () => {
  const h = sectionHarness({ action: null })
  const show = h.host.show
  h.host.show = (request) => {
    assert.equal(request.sectionId, h.section.id)
    assert.equal(request.sectionCollapsed, true)
    assert.equal(request.presentationTarget, 'native-shell-section')
    return show(request)
  }
  await h.service.openSection(h.intent, h.section)
  assert.deepEqual(h.createdPages, [])
  assert.equal(h.calls.length, 2)
})

test('project menu does not replay native-handled worktree or collapse actions', async () => {
  for (const action of ['create-worktree', 'toggle-section-collapsed'] as const) {
    const h = sectionHarness({ action, handledInNative: true })
    await h.service.openSection(h.intent, h.section)
    assert.deepEqual(h.createdPages, [])
    assert.equal(h.calls.length, 2)
  }
})

test('project menu ignores a section removed while it was tracking', async () => {
  const h = sectionHarness({ action: 'open-project-settings' })
  h.host.show = async () => {
    h.actions.tabGroups = []
    return { action: 'open-project-settings' }
  }
  await h.service.openSection(h.intent, h.section)
  assert.deepEqual(h.createdPages, [])
  assert.deepEqual(h.calls, ['hide-hover'])
})

test('Close Project targets only the clicked section groups', async () => {
  const h = sectionHarness({ action: 'close-project-section' })
  h.actions.tabGroups = [...h.actions.tabGroups, {
    id: 'unrelated', name: 'Unrelated', tabIds: [5], collapsed: false, createdAt: 1,
  }]
  await h.service.openSection(h.intent, h.section)
  assert.deepEqual(h.calls.slice(2), ['close:worktree', 'close:root'])
})

test('window context menu host copies through IPC even when the document is unfocused', async () => {
  const { createWindowNativeBrowserShellContextMenuHost } = await import('../../src/renderer/features/native-shell/native-browser-shell-context-menu-service.ts')
  const priorWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const priorNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const copied: string[] = []
  let accepted = true
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    document: { hasFocus: () => false },
    browserShell: { writeClipboardText: async (text: string) => { copied.push(text); return accepted } },
  } })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    clipboard: { writeText: () => { throw new Error('Document is not focused') } },
  } })
  try {
    const host = createWindowNativeBrowserShellContextMenuHost()
    await host.writeClipboard('https://example.test/')
    assert.deepEqual(copied, ['https://example.test/'])
    accepted = false
    await assert.rejects(host.writeClipboard('second'), /Could not copy/)
  } finally {
    if (priorWindow) Object.defineProperty(globalThis, 'window', priorWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (priorNavigator) Object.defineProperty(globalThis, 'navigator', priorNavigator)
    else Reflect.deleteProperty(globalThis, 'navigator')
  }
})

test('native tab and group menus route Space moves with the selected destination', async () => {
  for (const group of [false, true]) {
    const calls: string[] = []
    const service = new NativeBrowserShellContextMenuService(() => makeActions(calls),
      makeHost({ action: group ? 'move-group-to-space' : 'move-tab-to-space', targetSpaceId: 'work' }, calls),
      makeHoverCard(calls), makeProjects(calls))
    if (group) await service.openGroup(groupIntent())
    else await service.openTab(tabIntent())
    assert(calls.includes(`move-space:${group ? '{"groupId":"group-1"}' : '{"tabId":1}'}:work:130:235:110:220`))
  }
})
