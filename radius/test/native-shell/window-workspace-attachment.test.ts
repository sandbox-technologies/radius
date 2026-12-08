import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import { WindowWorkspaceAttachmentService, requestedWorkspace, type WindowWorkspaceAttachmentPort } from '../../src/main/browser-runtime/window-workspace-attachment'

function fixture() {
  const model: BrowserWindowModel = { revision: 4, layoutRevision: 3, ids: [1, 2, 3], activeTabId: 1,
    states: [{ id: 1, url: 'https://one.test', metadata: { opaque: 'kept', radius: { tabExtras: { browsingSessionId: 'session' } } } },
      { id: 2, url: 'https://two.test' }, { id: 3, url: 'https://three.test', groupId: 20 }],
    groups: [{ id: 20, title: 'Existing', collapsed: true, index: 2,
      metadataJson: JSON.stringify({ opaque: true, radius: { group: { id: 'existing', kind: 'project-chat', projectId: 'project:%2Fexisting', pinned: true, createdAt: 1 } } }) }],
    layout: { activeSlotId: 'split', focusedCellId: 'one', slots: [{ id: 'split', root: { kind: 'split', id: 'root', axis: 'horizontal', sizes: [0.5, 0.5],
      children: [{ kind: 'leaf', id: 'one', tabId: 1 }, { kind: 'leaf', id: 'two', tabId: 2 }] } },
    { id: 'three', root: { kind: 'leaf', id: 'three', tabId: 3 } }] } }
  const plans: Parameters<WindowWorkspaceAttachmentPort['transaction']>[0][] = [], records: unknown[] = []
  let allowed = true, profile = 'owned', excluded = new Set<number>()
  const port: WindowWorkspaceAttachmentPort = { read: () => structuredClone(model), authorize: () => () => allowed,
    profileId: () => profile, excludedTabIds: () => excluded, workspace: async request => ({ ...request, kind: 'project' }),
    transaction: plan => { plans.push(plan); return { success: true, error: '', revision: 5, layoutRevision: 4, groupIds: { workspace: 30 } } },
    record: workspace => { records.push(workspace) } }
  return { service: new WindowWorkspaceAttachmentService(port), port, model, plans, records,
    revoke: () => { allowed = false }, profile: () => { profile = 'other' }, exclude: (ids: number[]) => { excluded = new Set(ids) } }
}
const request = { tabId: 1, workspace: { rootPath: '/repo', label: 'Repo', kind: 'project' } }
type Metadata = { opaque?: unknown; radius: { tabExtras: Record<string, unknown> }; electronPersistentTabGroupPlacement?: { sectionOrder: number } }

test('main attachment groups a complete native split and stamps metadata in one native transaction', async () => {
  const f = fixture(), before = structuredClone(f.model)
  const result = await f.service.execute('attach', request)
  assert.equal(result.tabId, 1)
  assert.equal(result.acceptedRevision, 5)
  assert.equal(f.plans.length, 1)
  const plan = f.plans[0]
  assert.equal(plan.expectedRevision, 4)
  const group = plan.operations.find(op => op.type === 'groupTabs')!
  assert.deepEqual(group.wcIds, [1, 2])
  assert.equal(group.toIndex, 1, 'after the existing pinned project')
  assert.equal((group.metadata as Metadata).electronPersistentTabGroupPlacement?.sectionOrder, 1)
  const metadata = plan.operations.find(op => op.type === 'setTabMetadata')!.metadata as Metadata
  assert.equal(metadata.opaque, 'kept')
  assert.equal(metadata.radius.tabExtras.browsingSessionId, 'session')
  assert.equal(metadata.radius.tabExtras.projectPath, '/repo')
  assert.equal(metadata.radius.tabExtras.profileId, 'owned')
  assert.equal(f.records.length, 1)
  assert.deepEqual(f.model, before, 'the planner never changes its native observation')
})

test('attachment joins the unique existing project and preserves opaque native annotations', async () => {
  const f = fixture()
  const result = await f.service.execute('attach', { ...request, workspace: { rootPath: '/existing', label: 'Presentation' } })
  assert.equal(result.groupId, 'existing')
  const ops = f.plans[0].operations
  assert.equal(ops.filter(op => op.type === 'groupTabs').length, 0)
  assert.deepEqual(ops.find(op => op.type === 'moveTabs'), { type: 'moveTabs', wcIds: [1, 2], hasGroupId: true, groupId: 20, toIndex: 1 })
  const annotation = ops.find(op => op.type === 'updateTabGroup')!
  assert.equal((annotation.metadata as Metadata).opaque, true)
  assert.equal(annotation.title, 'Existing')
  assert.equal(f.plans.length, 1)
})

test('unpinned folder attachment never manufactures a pinned-section placement', async () => {
  const f = fixture()
  await f.service.execute('attach', { ...request, placement: { pinned: false } })
  const group = f.plans[0].operations.find(op => op.type === 'groupTabs')!
  assert.equal(group.toIndex, undefined)
  assert.equal((group.metadata as Metadata).electronPersistentTabGroupPlacement, undefined)
})

test('captured indexed placement is fenced and updates native section annotations in the same batch', async () => {
  const f = fixture()
  await assert.rejects(f.service.execute('attach', { ...request, placement: { pinned: true, pinnedGroupIndex: 0 } }))
  await f.service.execute('attach', { ...request, expectedRevision: 4, placement: { pinned: true, pinnedGroupIndex: 0 } })
  const ops = f.plans[0].operations
  assert.equal(ops.find(op => op.type === 'groupTabs')!.toIndex, 0)
  assert.equal((ops.find(op => op.type === 'updateTabGroup')!.metadata as Metadata).electronPersistentTabGroupPlacement?.sectionOrder, 1)
})

test('main reads a fresh native revision after workspace resolution, but rejects changed structure or target context', async () => {
  for (const change of ['property', 'selection', 'metadata', 'navigation', 'closed', 'auth', 'profile', 'disposed']) {
    const f = fixture(), resolve = f.port.workspace
    f.port.workspace = async request => {
      f.model.revision++
      if (change === 'selection') f.model.activeTabId = 3
      if (change === 'metadata') f.model.states[0].metadata = { changed: true }
      if (change === 'navigation') f.model.states[0].url = 'https://other.test'
      if (change === 'closed') f.model.ids = [2, 3]
      if (change === 'auth') f.revoke()
      if (change === 'profile') f.profile()
      if (change === 'disposed') f.service.dispose()
      return resolve(request)
    }
    if (change === 'property') {
      await f.service.execute('attach', request)
      assert.equal(f.plans[0].expectedRevision, 5)
    } else {
      await assert.rejects(f.service.execute('attach', request), Error, change)
      assert.equal(f.plans.length, 0, change)
    }
  }
})

test('stale, foreign, malformed and protected attachments cannot call native', async () => {
  for (const input of [{ ...request, tabId: 99 }, { ...request, expectedRevision: 3 }, { ...request, metadata: {} },
    { ...request, workspace: { rootPath: 'relative', label: '' } }, { ...request, workspace: { rootPath: '/repo', label: '', partition: 'foreign' } },
    { ...request, placement: { pinned: true, order: [] } }]) {
    const f = fixture()
    await assert.rejects(f.service.execute('attach', input))
    assert.equal(f.plans.length, 0)
  }
  const f = fixture(); f.exclude([2])
  await assert.rejects(f.service.execute('attach', request), /protected/)
  assert.equal(f.plans.length, 0)
})

test('a rejected native transaction is not retried and cannot publish recent workspace state', async () => {
  const f = fixture(); let attempts = 0
  f.port.transaction = () => { attempts++; throw Object.assign(Error('revision moved'), { code: 'REVISION_CONFLICT' }) }
  await assert.rejects(f.service.execute('attach', request), /revision moved/)
  assert.equal(attempts, 1)
  assert.deepEqual(f.records, [])
})

test('post-commit publication failure returns the native receipt and warning', async () => {
  const f = fixture()
  f.port.record = () => { throw Error('disk full') }
  const result = await f.service.execute('attach', request)
  assert.equal(result.acceptedRevision, 5)
  assert.match(result.warning!, /disk full/)
  assert.equal(f.plans.length, 1)
})

test('caller worktree status is not authority', () => {
  assert.deepEqual(requestedWorkspace({ rootPath: '/repo/', label: 'Repo', kind: 'worktree', workspaceId: 'id',
    worktreeStatus: 'ready', worktree: { status: 'ready' } }), { rootPath: '/repo', label: 'Repo', kind: 'worktree', workspaceId: 'id' })
})

test('ambiguous workspace or native group identities reject before mutation', async () => {
  assert.throws(() => requestedWorkspace({ rootPath: '/repo', label: 'Repo', id: 'a', workspaceId: 'b' }))
  for (const duplicate of ['project', 'alias']) {
    const f = fixture()
    f.model.groups.push({ id: 21, collapsed: false, title: 'Other', metadataJson: JSON.stringify({ radius: { group: {
      id: duplicate === 'alias' ? 'existing' : 'different', kind: 'project-chat',
      projectId: duplicate === 'project' ? 'project:%2Fexisting' : 'project:%2Fother',
    } } }) })
    await assert.rejects(f.service.execute('attach', { ...request, workspace: { rootPath: '/existing', label: 'Existing' } }))
    assert.equal(f.plans.length, 0)
  }
})
