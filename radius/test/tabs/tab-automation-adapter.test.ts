import assert from 'node:assert/strict'
import test from 'node:test'

import { TabAutomationAdapter, type MainAutomationCommands } from '../../src/renderer/features/tabs/automation/tab-automation-adapter.ts'
import type { RadiusAutomationCommand } from '@sandbox-technologies/radius-cli/protocol'
import type { TabGroup } from '../../src/renderer/features/tabs/groups/tab-groups.ts'
import type { TabManager } from '../../src/renderer/features/tabs/runtime/tab-manager.ts'
import {
  parseProjectGitDiffPageUrl,
  parseTerminalPopoutPageUrl,
} from '../../src/shared/internal-pages/urls.ts'
import {
  EMPTY_WORKSPACE_SNAPSHOT,
  type TabWorkspaceModel,
  type WorkspaceSnapshot,
} from '../../src/renderer/features/tabs/workspace/tab-workspace-model.ts'

function snapshot(input: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot {
  return {
    ...EMPTY_WORKSPACE_SNAPSHOT,
    workspaceRevision: 4,
    nativeRevision: 7,
    nativeLayoutRevision: 2,
    orderedTabIds: [12],
    displayTabIds: [12],
    activeTabId: 12,
    ...input,
  }
}

function managerStub(): TabManager {
  return {
    list: () => [],
    observedState: () => undefined,
  } as unknown as TabManager
}

test('managed automation mutations use main once, preserve explicit/order fences and never call renderer mutations', async () => {
  const current = snapshot({ orderedTabIds: [12, 13], displayTabIds: [12, 13], groups: [
    { id: 'source', name: 'Source', tabIds: [12], collapsed: false, createdAt: 1, nativeGroupId: 1 },
    { id: 'target', name: 'Target', tabIds: [13], collapsed: false, createdAt: 1, nativeGroupId: 2 },
  ] })
  const workspaceModel = new Proxy({ getLatest: () => current }, { get(target, key) {
    if (key === 'getLatest') return target.getLatest
    throw Error('Retired renderer mutation: ' + String(key))
  } }) as unknown as TabWorkspaceModel
  const cases: Array<{ command: RadiusAutomationCommand; method: keyof MainAutomationCommands; args: unknown[]; result?: unknown }> = [
    { command: { resource: 'tab', verb: 'focus', subject: 'tab_12' }, method: 'focus', args: [12, undefined] },
    { command: { resource: 'tab', verb: 'navigate', subject: 'tab_12', values: ['about:blank'] }, method: 'navigate', args: [12, 'about:blank', undefined] },
    { command: { resource: 'tab', verb: 'close', subject: 'tab_12' }, method: 'close', args: [[12], undefined], result: { closedTabIds: [12] } },
    { command: { resource: 'group', verb: 'create', subject: 'CLI', options: { tabId: 'tab_12' } }, method: 'createGroup', args: [12, 'CLI', undefined], result: 'new' },
    { command: { resource: 'group', verb: 'rename', subject: 'group_source', values: ['New'] }, method: 'renameGroup', args: ['source', 'New', undefined], result: { warning: 'partial durable rename' } },
    { command: { resource: 'tab', verb: 'move', subject: 'tab_12', options: { groupId: 'group_target' } }, method: 'joinGroup', args: [12, 'target', undefined, undefined] },
    { command: { resource: 'tab', verb: 'move', subject: 'tab_12', options: { ungrouped: true } }, method: 'ungroup', args: [12, undefined] },
    { command: { resource: 'tab', verb: 'move', subject: 'tab_12', options: { groupId: 'group_target', index: 0 } }, method: 'joinGroup', args: [12, 'target', 0, 7] },
    { command: { resource: 'tab', verb: 'separate', subject: 'tab_12' }, method: 'separate', args: [12, 7, 2] },
  ]
  for (const item of cases) {
    const calls: unknown[][] = []; let reject = false
    const adapter = new TabAutomationAdapter({ mainOwned: () => true, manager: managerStub(), workspaceModel,
      navigate: async () => { throw Error('Renderer navigation') }, openTab: async () => null,
      mainCommands: new Proxy({}, { get: (_target, method) => async (...args: unknown[]) => {
        calls.push([method, ...args]); if (reject) throw Error('native rejected'); return item.result
      } }) as MainAutomationCommands,
    })
    const result = await adapter.execute(item.command) as Record<string, unknown>
    assert.deepEqual(calls, [[item.method, ...item.args]])
    if (item.method === 'renameGroup') assert.equal(result.warning, 'partial durable rename')
    await adapter.execute({ ...item.command, options: { ...item.command.options, ifWorkspaceRevision: 4 } })
    const explicitArgs = [...item.args]; explicitArgs[item.method === 'separate' ? 1 : explicitArgs.length - 1] = 7
    assert.deepEqual(calls[1], [item.method, ...explicitArgs])
    await assert.rejects(adapter.execute({ ...item.command, options: { ...item.command.options, ifWorkspaceRevision: 3 } }))
    assert.equal(calls.length, 2)
    reject = true; await assert.rejects(adapter.execute(item.command), /native rejected/)
    assert.equal(calls.length, 3)
  }
})

test('managed existing and new splits preserve size, selection and both native fences without renderer mutation', async () => {
  const calls: unknown[][] = [], current = snapshot({ orderedTabIds: [12, 13], displayTabIds: [12, 13] })
  let reject = false
  const workspaceModel = new Proxy({ getLatest: () => current }, { get(target, key) {
    if (key === 'getLatest') return target.getLatest
    throw Error('Retired renderer split: ' + String(key))
  } }) as unknown as TabWorkspaceModel
  const adapter = new TabAutomationAdapter({ mainOwned: () => true, workspaceModel, manager: managerStub(), navigate: async () => {}, openTab: async () => null,
    mainCommands: new Proxy({}, { get: (_target, method) => async (input: unknown) => {
      calls.push([method, input]); if (reject) throw Error('native rejected'); return 14
    } }) as MainAutomationCommands,
  })
  for (const keepAnchorActive of [false, true]) {
    await adapter.execute({ resource: 'tab', verb: 'split', subject: 'tab_12', options: { targetTabId: 'tab_13', direction: 'up', size: 0.3, keepAnchorActive } })
    assert.deepEqual(calls.at(-1), ['split', { tabId: 12, targetTabId: 13, direction: 'up', size: 0.3,
      activeTab: keepAnchorActive ? 'anchor' : 'target', expectedRevision: 7, expectedLayoutRevision: 2 }])
    const result = await adapter.execute({ resource: 'tab', verb: 'open', subject: 'about:blank', options: { anchorTabId: 'tab_12', direction: 'left', size: 0.4, keepAnchorActive } }) as { tabId: string }
    assert.equal(result.tabId, 'tab_14')
    assert.deepEqual(calls.at(-1), ['openSplit', { tabId: 12, url: 'about:blank', direction: 'left', size: 0.4,
      activeTab: keepAnchorActive ? 'anchor' : 'created', expectedRevision: 7, expectedLayoutRevision: 2 }])
  }
  reject = true
  await assert.rejects(adapter.execute({ resource: 'tab', verb: 'split', subject: 'tab_12', options: { targetTabId: 'tab_13', direction: 'right' } }), /native rejected/)
  assert.equal(calls.length, 5)
})

test('managed batch close preserves native partial results and missing main capability never falls back', async () => {
  const workspaceModel = { getLatest: () => snapshot({ orderedTabIds: [12, 13] }), closeTabs: () => assert.fail('Renderer fallback') } as unknown as TabWorkspaceModel
  const options = { mainOwned: () => true, manager: managerStub(), workspaceModel, navigate: async () => {}, openTab: async () => null }
  await assert.rejects(new TabAutomationAdapter(options).execute({ resource: 'tab', verb: 'close', subject: 'tab_12' }), /unavailable/)
  const mainCommands = { close: async () => ({ closedTabIds: [12] }) } as unknown as MainAutomationCommands
  await assert.rejects(new TabAutomationAdapter({ ...options, mainCommands }).execute({ resource: 'tab', verb: 'close', subject: 'tab_12', values: ['tab_13'] }),
    (error: Error & { details?: unknown }) => {
      assert.deepEqual(error.details, { blockedTabIds: ['tab_13'], closedTabIds: ['tab_12'] }); return true
    })
})

for (const background of [true, false]) test(`managed automation creation background=${background} delegates once to the main adapter`, async () => {
  const calls: unknown[] = []
  const adapter = new TabAutomationAdapter({ mainOwned: () => true, manager: managerStub(), navigate: async () => {},
    openTab: async (url, options) => { calls.push({ url, options }); return 30 },
    workspaceModel: { getLatest: () => snapshot(), createActiveTab: () => { throw Error('Renderer creation is retired') } } as unknown as TabWorkspaceModel,
  })
  const result = await adapter.execute({ resource: 'tab', verb: 'open', subject: 'https://example.test/', options: { background } }) as { tabId: string }
  assert.equal(result.tabId, 'tab_30')
  assert.deepEqual(calls, [{ url: 'https://example.test/', options: { active: !background } }])
  await adapter.execute({ resource: 'tab', verb: 'open', subject: 'https://example.test/', options: { background, ifWorkspaceRevision: 4 } })
  assert.deepEqual(calls[1], { url: 'https://example.test/', options: { active: !background, expectedRevision: 7 } })
  await assert.rejects(adapter.execute({ resource: 'tab', verb: 'open', subject: 'https://example.test/', options: { ifWorkspaceRevision: 3 } }))
  assert.equal(calls.length, 2)
})

test('managed automation never retries a rejected creation through the workspace model', async () => {
  let attempts = 0
  const adapter = new TabAutomationAdapter({ mainOwned: () => true, manager: managerStub(), navigate: async () => {},
    openTab: async () => { attempts++; throw Error('native rejected') },
    workspaceModel: { getLatest: () => snapshot(), createActiveTab: () => { throw Error('Unexpected fallback') } } as unknown as TabWorkspaceModel,
  })
  await assert.rejects(adapter.execute({ resource: 'tab', verb: 'open', subject: 'https://example.test/' }), /native rejected/)
  assert.equal(attempts, 1)
})

function moveHarness() {
  const source = { id: 'source', name: 'Source', tabIds: [12, 13], collapsed: false, createdAt: 1, nativeGroupId: 1 } as TabGroup
  const target = { ...source, id: 'target', name: 'Target', tabIds: [14], nativeGroupId: 2 }
  let current = snapshot({
    orderedTabIds: [12, 13, 14], displayTabIds: [12, 13, 14], groups: [source, target],
    splits: { activeSlotId: 'pair', focusedCellId: 'a', slots: [{ id: 'pair', root: {
      kind: 'split', id: 'pair', axis: 'horizontal', children: [
        { kind: 'leaf', id: 'a', tabId: 12 }, { kind: 'leaf', id: 'b', tabId: 13 },
      ],
    } }] },
  })
  const calls: unknown[][] = []
  let reject = false
  const adapter = new TabAutomationAdapter({
    manager: managerStub(), navigate: async () => {}, openTab: async () => null,
    moveToSpace: async (...args) => {
      calls.push(['space', ...args])
      if (reject) throw new Error('destination rejected')
    },
    workspaceModel: {
      getLatest: () => current,
      addTabToGroup: (...args: unknown[]) => {
        calls.push(['group', ...args])
        if (reject) return false
        current = { ...current, groups: [{ ...target, tabIds: [12, 13, 14] }], workspaceRevision: 5 }
        return { groupTabIds: [12, 13] }
      },
      ungroupTab: (...args: unknown[]) => {
        calls.push(['ungroup', ...args])
        if (reject) return null
        current = { ...current, groups: [target], workspaceRevision: 5 }
        return { groups: current.groups }
      },
    } as unknown as TabWorkspaceModel,
  })
  return { adapter, calls, reject: () => { reject = true } }
}

test('tab move joins the requested group at an index with a native revision fence and split receipt', async () => {
  const { adapter, calls } = moveHarness()
  const result = await adapter.execute({ resource: 'tab', verb: 'move', subject: 'tab_12', options: { groupId: 'group_target', index: 0, ifWorkspaceRevision: 4 } }) as Record<string, unknown>
  assert.deepEqual(calls, [['group', 12, 'target', 0, { expectedRevision: 7 }]])
  assert.deepEqual(result.movedTabIds, ['tab_12', 'tab_13'])
  assert.equal(result.groupId, 'group_target')
  assert.equal(result.workspaceRevision, 5)
  assert.equal(result.active, true)
})

test('tab move can ungroup a complete split and is idempotent when already ungrouped', async () => {
  const { adapter, calls } = moveHarness()
  const command = { resource: 'tab' as const, verb: 'move', subject: 'tab_12', options: { ungrouped: true } }
  const result = await adapter.execute(command) as Record<string, unknown>
  assert.deepEqual(calls, [['ungroup', 12, { expectedRevision: 7 }]])
  assert.deepEqual(result.movedTabIds, ['tab_12', 'tab_13'])
  assert.equal(result.groupId, null)
  await adapter.execute(command)
  assert.equal(calls.length, 1)
})

test('tabs and groups delegate Space moves with stable IDs and complete membership receipts', async () => {
  for (const resource of ['tab', 'group'] as const) {
    const { adapter, calls } = moveHarness()
    const result = await adapter.execute({ resource, verb: 'move', subject: resource === 'tab' ? 'tab_12' : 'group_source', options: { spaceId: 'work' } }) as Record<string, unknown>
    assert.deepEqual(calls, [['space', resource === 'tab' ? { tabId: 12 } : { groupId: 'source' }, 'work', 7]])
    assert.deepEqual(result.movedTabIds, ['tab_12', 'tab_13'])
    assert.equal(result.spaceId, 'work')
  }
})

test('invalid and stale move requests never mutate', async () => {
  for (const [options, code] of [
    [{ groupId: 'group_missing' }, 'GROUP_NOT_FOUND'],
    [{ groupId: 'group_target', index: 2 }, 'INVALID_REQUEST'],
    [{ groupId: 'group_target', index: -1 }, 'INVALID_REQUEST'],
    [{ groupId: 'group_target', spaceId: 'work' }, 'INVALID_REQUEST'],
    [{ groupId: 'group_target', ifWorkspaceRevision: 3 }, 'REVISION_CONFLICT'],
    [{ spaceId: 'work', ifWorkspaceRevision: 3 }, 'REVISION_CONFLICT'],
    [{}, 'INVALID_REQUEST'],
  ] as const) {
    const { adapter, calls } = moveHarness()
    await assert.rejects(adapter.execute({ resource: 'tab', verb: 'move', subject: 'tab_12', options }), { code })
    assert.deepEqual(calls, [])
  }
  const { adapter, calls } = moveHarness()
  await assert.rejects(adapter.execute({ resource: 'tab', verb: 'move', subject: 'tab_999', options: { spaceId: 'work' } }), { code: 'TAB_NOT_FOUND' })
  assert.deepEqual(calls, [])
})

test('failed native group, ungroup, and Space transfers never return success', async () => {
  for (const options of [{ groupId: 'group_target' }, { ungrouped: true }, { spaceId: 'work' }]) {
    const harness = moveHarness()
    harness.reject()
    await assert.rejects(harness.adapter.execute({ resource: 'tab', verb: 'move', subject: 'tab_12', options }))
    assert.equal(harness.calls.length, 1)
  }
})

test('group create seeds a named native group with the requested source tab', async () => {
  let current = snapshot()
  let createInput: { tabId: number; name?: string; expectedRevision?: number } | null = null
  const workspaceModel = {
    getLatest: () => current,
    getSnapshot: () => current,
    createGroup: (tabId: number, options: { name?: string; expectedRevision?: number }) => {
      createInput = { tabId, ...options }
      const group = {
        id: 'research',
        name: options.name ?? '',
        tabIds: [tabId],
        collapsed: false,
        createdAt: 1,
        nativeGroupId: 21,
      } as TabGroup
      current = snapshot({
        workspaceRevision: 5,
        nativeRevision: 8,
        groups: [group],
      })
      return { groupId: group.id, groups: current.groups }
    },
  } as unknown as TabWorkspaceModel
  const adapter = new TabAutomationAdapter({
    manager: managerStub(),
    navigate: async () => {},
    openTab: async () => null,
    workspaceModel,
  })

  const result = await adapter.execute({
    resource: 'group',
    verb: 'create',
    subject: 'Research task',
    options: { tabId: 'tab_12' },
  }) as Record<string, unknown>

  assert.deepEqual(createInput, {
    tabId: 12,
    name: 'Research task',
    expectedRevision: 7,
  })
  assert.equal(result.id, 'group_research')
  assert.equal(result.workspaceRevision, 5)
})

test('background tab open preserves the active tab and targets the existing native group', async () => {
  const group = {
    id: 'pinned-research',
    name: 'Research',
    tabIds: [12],
    collapsed: true,
    createdAt: 1,
    nativeGroupId: 31,
    pinned: true,
  } as TabGroup
  let current = snapshot({ groups: [group] })
  let openInput: { url: string; active: boolean; expectedRevision?: number; group?: number } | null = null
  const workspaceModel = {
    getLatest: () => current,
    getSnapshot: () => current,
  } as unknown as TabWorkspaceModel
  const adapter = new TabAutomationAdapter({
    manager: managerStub(),
    navigate: async () => {},
    openTab: async (url, options) => {
      openInput = { url, ...options }
      current = snapshot({
        workspaceRevision: 5,
        nativeRevision: 8,
        orderedTabIds: [12, 42],
        displayTabIds: [12, 42],
        activeTabId: 12,
        groups: [{ ...group, tabIds: [12, 42] }],
      })
      return 42
    },
    workspaceModel,
  })

  const result = await adapter.execute({
    resource: 'tab',
    verb: 'open',
    subject: 'https://example.com',
    options: { groupId: 'group_pinned-research', background: true },
  }) as Record<string, unknown>

  assert.deepEqual(openInput, {
    url: 'https://example.com',
    active: false,
    expectedRevision: 7,
    group: 31,
  })
  assert.equal(result.id, 'tab_42')
  assert.equal(current.activeTabId, 12)
  assert.equal(current.groups[0]?.pinned, true)
})

test('project-aware chat open delegates to the atomic project chat path', async () => {
  let current = snapshot()
  let openInput: Record<string, unknown> | null = null
  const workspaceModel = {
    getLatest: () => current,
    getSnapshot: () => current,
  } as unknown as TabWorkspaceModel
  const adapter = new TabAutomationAdapter({
    manager: managerStub(),
    navigate: async () => {},
    openTab: async () => assert.fail('generic tab open should not run for project chat'),
    openProjectChat: async (request) => {
      openInput = request as unknown as Record<string, unknown>
      current = snapshot({
        workspaceRevision: 5,
        nativeRevision: 8,
        orderedTabIds: [12, 42],
        displayTabIds: [12, 42],
        activeTabId: 42,
      })
      return 42
    },
    workspaceModel,
  })

  const result = await adapter.execute({
    resource: 'tab',
    verb: 'open',
    subject: 'radius://chat/',
    options: {
      projectPath: '/tmp/demo-worktree',
      ifWorkspaceRevision: 4,
    },
  }) as Record<string, unknown>

  assert.deepEqual(openInput, {
    active: true,
    expectedRevision: 7,
    keepAnchorActive: false,
    projectPath: '/tmp/demo-worktree',
  })
  assert.equal(result.id, 'tab_42')
  assert.equal(result.workspaceRevision, 5)
  assert.equal(result.nativeRevision, 8)
})

test('project-aware chat open rejects binding an existing conversation to another path', async () => {
  const current = snapshot()
  const workspaceModel = {
    getLatest: () => current,
    getSnapshot: () => current,
  } as unknown as TabWorkspaceModel
  const adapter = new TabAutomationAdapter({
    manager: managerStub(),
    navigate: async () => {},
    openTab: async () => null,
    openProjectChat: async () => assert.fail('project chat callback should not run'),
    workspaceModel,
  })

  await assert.rejects(
    adapter.execute({
      resource: 'tab',
      verb: 'open',
      subject: 'radius://chat/?id=existing-conversation',
      options: { projectPath: '/tmp/demo-worktree' },
    }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'INVALID_REQUEST')
      assert.match((error as Error).message, /new radius:\/\/chat/)
      return true
    },
  )
})

test('bare terminal URL uses the explicit project path and split group context', async () => {
  const group = {
    id: 'worktree-demo',
    name: 'Demo',
    tabIds: [12],
    collapsed: false,
    createdAt: 1,
    nativeGroupId: 31,
  } as TabGroup
  let current = snapshot({ groups: [group] })
  let splitInput: {
    anchorTabId: number
    url: string
    options: {
      direction: BrowserShellElectronWebContentsTabSplitDirection
      activeTab: 'anchor' | 'created'
      expectedRevision?: number
      size?: number
    }
  } | null = null
  const manager = {
    list: () => [{
      id: 12,
      isDestroyed: false,
      metadata: {
        radius: {
          tabExtras: {
            projectPath: '/tmp/anchor-worktree',
            projectLabel: 'Anchor worktree',
          },
        },
      },
    }],
    observedState: () => undefined,
  } as unknown as TabManager
  const workspaceModel = {
    getLatest: () => current,
    getSnapshot: () => current,
    splitWithNewTab: (anchorTabId: number, url: string, options: {
      direction: BrowserShellElectronWebContentsTabSplitDirection
      activeTab: 'anchor' | 'created'
      expectedRevision?: number
      size?: number
    }) => {
      splitInput = { anchorTabId, url, options }
      current = snapshot({
        workspaceRevision: 5,
        nativeRevision: 8,
        orderedTabIds: [12, 42],
        displayTabIds: [12, 42],
        activeTabId: 42,
        groups: [{ ...group, tabIds: [12, 42] }],
      })
      return { tabId: 42, snapshot: current }
    },
  } as unknown as TabWorkspaceModel
  const adapter = new TabAutomationAdapter({
    manager,
    navigate: async () => {},
    openTab: async () => null,
    workspaceModel,
  })

  const result = await adapter.execute({
    resource: 'tab',
    verb: 'open',
    subject: 'radius://terminal',
    options: {
      anchorTabId: 'tab_12',
      direction: 'right',
      projectPath: '/tmp/explicit-worktree',
      size: 50,
    },
  }) as Record<string, unknown>

  assert.equal(splitInput?.anchorTabId, 12)
  assert.equal(splitInput?.options.direction, 'right')
  assert.equal(splitInput?.options.size, 50)
  const payload = parseTerminalPopoutPageUrl(splitInput?.url)
  assert.ok(payload)
  assert.equal(payload.scopeId, payload.conversationId)
  assert.match(payload.terminalInstanceId, /^terminal-/)
  assert.equal(payload.projectPath, '/tmp/explicit-worktree')
  assert.equal(payload.projectLabel, null)
  assert.equal(payload.allowHomeDirectory, true)
  assert.equal(payload.automationGroupId, 'group_worktree-demo')
  assert.equal(result.id, 'tab_42')
})

test('bare diffs URL uses the explicit project path instead of anchor metadata', async () => {
  const group = {
    id: 'worktree-demo',
    name: 'Demo',
    tabIds: [12],
    collapsed: false,
    createdAt: 1,
    nativeGroupId: 31,
  } as TabGroup
  let current = snapshot({ groups: [group] })
  let splitUrl = ''
  const manager = {
    list: () => [{
      id: 12,
      isDestroyed: false,
      metadata: {
        radius: {
          tabExtras: {
            projectPath: '/tmp/demo worktree',
            projectLabel: 'Demo worktree',
          },
        },
      },
    }],
    observedState: () => undefined,
  } as unknown as TabManager
  const workspaceModel = {
    getLatest: () => current,
    getSnapshot: () => current,
    splitWithNewTab: (_anchorTabId: number, url: string) => {
      splitUrl = url
      current = snapshot({
        workspaceRevision: 5,
        nativeRevision: 8,
        orderedTabIds: [12, 42],
        displayTabIds: [12, 42],
        activeTabId: 42,
        groups: [{ ...group, tabIds: [12, 42] }],
      })
      return { tabId: 42, snapshot: current }
    },
  } as unknown as TabWorkspaceModel
  const adapter = new TabAutomationAdapter({
    manager,
    navigate: async () => {},
    openTab: async () => null,
    workspaceModel,
  })

  const result = await adapter.execute({
    resource: 'tab',
    verb: 'open',
    subject: 'radius://diffs',
    options: {
      anchorTabId: 'tab_12',
      direction: 'right',
      keepAnchorActive: true,
      projectPath: '/tmp/explicit worktree',
    },
  }) as Record<string, unknown>

  const payload = parseProjectGitDiffPageUrl(splitUrl)
  assert.ok(payload)
  assert.equal(payload.projectPath, '/tmp/explicit worktree')
  assert.equal(payload.projectLabel, null)
  assert.equal(result.id, 'tab_42')
})

test('bare diffs URL requires an explicit project path', async () => {
  const current = snapshot()
  const workspaceModel = {
    getLatest: () => current,
    getSnapshot: () => current,
    splitWithNewTab: () => assert.fail('split should not run without --project-path'),
  } as unknown as TabWorkspaceModel
  const adapter = new TabAutomationAdapter({
    manager: managerStub(),
    navigate: async () => {},
    openTab: async () => null,
    workspaceModel,
  })

  await assert.rejects(
    adapter.execute({
      resource: 'tab',
      verb: 'open',
      subject: 'radius://diffs',
      options: { anchorTabId: 'tab_12', direction: 'right' },
    }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'INVALID_REQUEST')
      assert.match((error as Error).message, /requires --project-path/)
      return true
    },
  )
})
