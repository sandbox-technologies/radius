import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { BrowserShellWorkspaceRecord, BrowserShellCreateWorktreeResponse } from '@shared/worktrees/contracts'
import { WindowWorktreeCreationService, type WindowWorktreeCreationPort } from '../../src/main/browser-runtime/window-worktree-creation'
import { WindowWorktreeLifecycle } from '../../src/main/browser-runtime/window-worktree-lifecycle'
import { browserShellMetadataWithTabExtras, browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import { projectIdForRootPath } from '@shared/workspaces/project-record'
import { workspaceTabExtras } from '@shared/tabs/workspace-tab-descriptor'
import { requestedWorkspace } from '../../src/main/browser-runtime/window-workspace-attachment'

const workspace: BrowserShellWorkspaceRecord = { id: 'worktree-1', kind: 'worktree', rootPath: '/worktree',
  label: 'Feature', sourceProjectPath: '/repo', createdAt: 1, updatedAt: 1, lastUsedAt: 1 }
function fixture() {
  const model: BrowserWindowModel = { revision: 3, layoutRevision: 2, activeTabId: null, ids: [], states: [],
    groups: [], layout: { slots: [], activeSlotId: null, focusedCellId: null } }
  const excluded = new Set<number>(), transactions: unknown[] = [], setups: unknown[] = [], opens: unknown[] = [], closes: unknown[] = []
  let allowed = true, profile = 'profile'
  const add = (value: BrowserShellWorkspaceRecord, status: 'creating' | 'failed' = 'creating') => {
    model.ids = [42]; model.activeTabId = 42
    model.states = [{ id: 42, groupId: 7, metadata: browserShellMetadataWithTabExtras({ opaque: 'tab' },
      { ...workspaceTabExtras(value), worktreeStatus: status }, false, 'group-7') }]
    model.groups = [{ id: 7, title: value.label, collapsed: false, metadataJson: JSON.stringify({ opaque: 'group',
      radius: { group: { id: 'group-7', kind: 'project-chat', projectId: projectIdForRootPath(value.rootPath), workspaceKind: 'worktree' } } }) }]
  }
  const lifecycle = new WindowWorktreeLifecycle({ read: () => model, excludedTabIds: () => excluded,
    transaction(plan) {
      transactions.push(structuredClone(plan))
      assert.equal(plan.expectedRevision, model.revision)
      for (const operation of plan.operations) {
        if (operation.type === 'setTabMetadata') {
          const tab = model.states.find(tab => tab.id === operation.wcId)
          if (tab) tab.metadata = operation.metadata
        } else if (operation.type === 'updateTabGroup') {
          const group = model.groups.find(group => group.id === operation.groupId)
          if (group) { group.title = String(operation.title); group.metadataJson = JSON.stringify(operation.metadata) }
        }
      }
      model.revision++
      return { success: true, error: '' }
    },
  })
  const port: WindowWorktreeCreationPort = { read: () => model, authorize: () => () => allowed, profileId: () => profile,
    resolveSource: async rootPath => ({ rootPath, label: 'Repo' }), list: () => [], lifecycle,
    create: async (_request, _prompt, _authorized, prepared) => { prepared(workspace); return { success: true, workspace } },
    open: async (_command, argument) => {
      opens.push(argument)
      const value = (argument as { workspace: BrowserShellWorkspaceRecord }).workspace
      assert.equal(requestedWorkspace(value).workspaceId, value.id)
      add(value)
      return { tabId: 42, groupId: 'group-7', acceptedRevision: 4, acceptedLayoutRevision: 3, workspace: value }
    },
    close: async owner => { closes.push(owner) }, setup: async request => { setups.push(request); return { success: true,
      snapshot: { workspaceId: workspace.id, projectPath: workspace.rootPath, status: 'running', output: '' } } },
  }
  return { service: new WindowWorktreeCreationService(port), port, model, transactions, setups, opens, closes, add, excluded,
    revoke: () => { allowed = false }, changeProfile: () => { profile = 'other' } }
}
const create = { rootPath: '/repo', promptForName: false }

test('preparation, native ready settlement and setup need no renderer lifecycle', async () => {
  const f = fixture()
  const result = await f.service.execute('create', create)
  assert.equal(result.status, 'completed')
  if (result.status !== 'completed') throw Error('Expected completion')
  assert.equal(result.value.setupStarted, true)
  assert.equal(result.value.tabId, 42)
  assert.equal(f.opens.length, 1)
  assert.equal(f.setups.length, 1)
  assert.equal(browserShellTabExtrasFromMetadata(f.model.states[0].metadata)?.worktreeStatus, 'ready')
  assert.equal((f.model.states[0].metadata as { opaque: string }).opaque, 'tab')
  assert.equal(JSON.parse(f.model.groups[0].metadataJson ?? '{}').opaque, 'group')
})

test('preparing a failed worktree publishes failure once; cancel closes only its owned group', async () => {
  for (const errorType of ['git-command-failed', 'cancelled'] as const) {
    const f = fixture()
    f.port.create = async (_request, _prompt, _authorized, prepared) => {
      prepared(workspace); return { success: false, error: 'No checkout', errorType }
    }
    const result = await f.service.execute('create', create)
    assert.equal(result.status, errorType === 'cancelled' ? 'cancelled' : 'rejected')
    assert.equal(f.opens.length, 1)
    assert.equal(f.setups.length, 0)
    if (errorType === 'cancelled') assert.equal(f.closes.length, 1)
    else {
      assert.equal(browserShellTabExtrasFromMetadata(f.model.states[0].metadata)?.worktreeError, 'No checkout')
      assert.equal(f.model.groups[0].title, 'Feature · Failed')
    }
  }
})

test('recovery and retry replace the old workspace in the same tab, without duplicate creation', async () => {
  for (const retry of [false, true]) {
    const f = fixture(), next = { ...workspace, id: 'worktree-2', rootPath: '/replacement', label: 'Replacement' }
    if (retry) f.add(workspace, 'failed')
    f.port.create = async (_request, _prompt, _authorized, prepared) => {
      if (!retry) prepared(workspace)
      prepared(next); return { success: true, workspace: next }
    }
    const result = await f.service.execute('create', { ...create, ...(retry ? { retry: { tabId: 42, workspaceId: workspace.id } } : {}) })
    assert.equal(result.status, 'completed')
    assert.equal(f.opens.length, retry ? 0 : 1)
    assert.equal(browserShellTabExtrasFromMetadata(f.model.states[0].metadata)?.workspaceId, next.id)
    assert.equal(browserShellTabExtrasFromMetadata(f.model.states[0].metadata)?.projectPath, next.rootPath)
    assert.equal(f.model.groups[0].title, 'Replacement')
  }
})

for (const retire of ['dispose', 'authorization', 'profile', 'detachment', 'rebind'] as const) {
  test(`late Git completion cannot mutate a retired ${retire} target`, async () => {
    const f = fixture()
    let finish!: (value: BrowserShellCreateWorktreeResponse) => void
    const response = new Promise<BrowserShellCreateWorktreeResponse>(resolve => { finish = resolve })
    let prepared!: () => void
    const started = new Promise<void>(resolve => { prepared = resolve })
    f.port.create = async (_request, _prompt, _authorized, callback) => { callback(workspace); prepared(); return response }
    const pending = f.service.execute('create', create)
    await started
    if (retire === 'dispose') f.service.dispose()
    if (retire === 'authorization') f.revoke()
    if (retire === 'profile') f.changeProfile()
    if (retire === 'detachment') f.model.groups.length = 0
    if (retire === 'rebind') f.add({ ...workspace, id: 'other', rootPath: '/other' })
    const before = structuredClone(f.model)
    finish({ success: true, workspace })
    const result = await pending
    assert.equal(result.status, 'completed')
    assert.deepEqual(f.model, before)
    assert.equal(f.setups.length, 0)
    assert.equal(f.transactions.length, 0)
  })
}

test('setup and tab-open failures do not turn a durable checkout into a rejected creation', async () => {
  for (const failure of ['setup', 'open', 'settlement']) {
    const f = fixture()
    if (failure === 'setup') f.port.setup = async () => { throw Error('Setup unavailable') }
    else if (failure === 'open') f.port.open = async () => { throw Error('Native creation rejected') }
    else f.port.lifecycle.publish = () => { throw Error('Native settlement rejected') }
    const result = await f.service.execute('create', create)
    assert.equal(result.status, 'completed')
    assert('warning' in result && result.warning)
  }
})

test('invalid requests and protected retries have no backend side effects', async () => {
  for (const argument of [null, [], {}, { rootPath: 'relative' }, { ...create, partition: 'foreign' },
    { ...create, afterGroupIds: [1] }, { ...create, afterGroupIds: ['unknown'] },
    { ...create, afterGroupIds: ['duplicate', 'duplicate'] },
    { ...create, retry: { tabId: 42, workspaceId: 'foreign' } }]) {
    const f = fixture()
    let calls = 0
    f.port.create = async () => { calls++; return { success: true, workspace } }
    await assert.rejects(f.service.execute('create', argument))
    assert.equal(calls, 0)
  }
  const f = fixture(); f.add(workspace, 'failed'); f.excluded.add(42)
  await assert.rejects(f.service.execute('create', { ...create, retry: { tabId: 42, workspaceId: workspace.id } }))
  assert.equal(f.opens.length, 0)
})

test('placement identity is rechecked before Git begins after source lookup', async () => {
  const f = fixture(); f.add(workspace, 'failed')
  let created = 0
  f.port.resolveSource = async rootPath => {
    f.model.groups.length = 0
    return { rootPath, label: 'Repo' }
  }
  f.port.create = async () => { created++; return { success: true, workspace } }
  const result = await f.service.execute('create', { ...create, afterGroupIds: ['group-7'] })
  assert.equal(result.status, 'rejected')
  assert.equal(created, 0)
  assert.equal(f.opens.length, 0)
})
