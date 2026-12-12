import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import { WindowWorkspaceDetachmentService, type WindowWorkspaceDetachmentPort } from '../../src/main/browser-runtime/window-workspace-detachment'
import { workspaceContextIdentity } from '../../src/shared/tabs/workspace-context'
import { browserShellTabExtrasFromMetadata } from '../../src/shared/tabs/tab-extras'
import { chatRestoreMetadataFromNativeMetadata } from '../../src/shared/tabs/chat-restore-metadata'

function fixture() {
  const metadata = { opaque: 'kept', electronPersistentTab: { kind: 'project', groupId: 'old' }, radius: {
    titleOverride: 'Saved title', tabExtras: { profileId: 'owned', browsingSessionId: 'browsing', projectPath: '/repo',
      projectLabel: 'Repo', workspaceKind: 'worktree', workspaceId: 'worktree', worktreeStatus: 'failed', worktreeError: 'failure' },
    chat: { conversationId: 'chat', profileId: 'owned', projectPath: '/repo', scopeId: 'scope:project:/repo' },
  } }
  const model: BrowserWindowModel = { revision: 7, layoutRevision: 2, ids: [1, 2, 3], activeTabId: 2,
    states: [1, 2, 3].map(id => ({ id, groupId: 10, metadata: structuredClone(metadata) })),
    groups: [{ id: 10, title: 'Repo', collapsed: false, index: 0,
      metadataJson: JSON.stringify({ radius: { group: { id: 'project', kind: 'project-chat', pinned: true, projectId: 'project:%2Frepo' } } }) }],
    layout: { activeSlotId: 'split', focusedCellId: 'two', slots: [
      { id: 'split', root: { kind: 'split', id: 'root', axis: 'horizontal', sizes: [0.3, 0.7],
        children: [{ kind: 'leaf', id: 'one', tabId: 1 }, { kind: 'leaf', id: 'two', tabId: 2 }] } },
      { id: 'three', root: { kind: 'leaf', id: 'three', tabId: 3 } },
    ] } }
  const plans: Parameters<WindowWorkspaceDetachmentPort['transaction']>[0][] = []
  let allowed = true, excluded = new Set<number>()
  const port: WindowWorkspaceDetachmentPort = { read: () => structuredClone(model), authorize: () => () => allowed,
    profileId: () => 'owned', excludedTabIds: () => excluded,
    transaction: plan => { plans.push(plan); return { success: true, error: '', revision: 8, layoutRevision: 3 } } }
  return { model, plans, port, service: new WindowWorkspaceDetachmentService(port),
    revoke: () => { allowed = false }, exclude: (ids: number[]) => { excluded = new Set(ids) } }
}
test('workspace detachment clears context and ungroups a whole native split atomically', () => {
  const f = fixture(), before = structuredClone(f.model)
  const receipt = f.service.execute('detach', { tabId: 1, conversationId: 'chat', profileId: 'owned',
    expectedContext: workspaceContextIdentity(f.model.states[0].metadata) })
  assert.equal(receipt.persistenceRootPath, 'browser-shell:scratch:owned:browsing:chat')
  assert.equal(receipt.clearedEditingGroupId, null)
  assert.equal(receipt.acceptedRevision, 8)
  assert.equal(f.plans.length, 1)
  assert.equal(f.plans[0].expectedRevision, 7)
  assert.deepEqual(f.plans[0].operations.map(op => op.type), ['setTabMetadata', 'ungroupTabs'])
  assert.deepEqual(f.plans[0].operations[1], { type: 'ungroupTabs', wcIds: [1, 2] })
  const metadata = f.plans[0].operations.find(op => op.wcId === 1)?.metadata as { opaque: string; radius: { titleOverride: string } }
  assert.equal(metadata.opaque, 'kept'); assert.equal(metadata.radius.titleOverride, 'Saved title')
  const extras = browserShellTabExtrasFromMetadata(metadata)
  assert.equal(extras?.projectPath, undefined); assert.equal(extras?.worktreeStatus, undefined)
  assert.equal(extras?.worktreeError, undefined); assert.equal(extras?.profileId, 'owned')
  assert.deepEqual(chatRestoreMetadataFromNativeMetadata(metadata), {
    conversationId: 'chat', profileId: 'owned', scopeId: 'no-project:owned:1', browsingSessionId: 'browsing',
    persistenceRootPath: 'browser-shell:scratch:owned:browsing:chat',
  })
  assert.deepEqual(f.model, before, 'native observations are never changed optimistically')
  assert(!f.plans[0].operations.some(op => op.type === 'setTabLayout' || op.type === 'activateTab'))
})
test('detachment preserves ordinary group membership and non-target workspace context', () => {
  const f = fixture()
  f.model.groups[0].metadataJson = JSON.stringify({ radius: { group: { id: 'user', kind: 'user', pinned: true } } })
  f.service.execute('detach', { tabId: 1 })
  assert.equal(f.plans[0].operations.length, 1)
  assert.equal(f.plans[0].operations[0].type, 'setTabMetadata')
  assert.equal(browserShellTabExtrasFromMetadata(f.model.states[1].metadata)?.projectPath, '/repo')
})
test('legacy pins on source and peer folders do not move a detached split', () => {
  const f = fixture()
  f.model.states[2].groupId = 11
  f.model.groups.push({ id: 11, title: 'Other', collapsed: false, index: 2,
    metadataJson: JSON.stringify({ radius: { group: { id: 'other', kind: 'user', pinned: true } } }) })
  f.service.execute('detach', { tabId: 1 })
  assert.equal(f.plans.length, 1)
  assert.deepEqual(f.plans[0].operations.map(op => op.type), ['setTabMetadata', 'ungroupTabs'])
  assert.deepEqual(f.plans[0].operations[1], { type: 'ungroupTabs', wcIds: [1, 2] })
  f.model.groups[0].metadataJson = JSON.stringify({ radius: { group: {
    id: 'project', kind: 'project-chat', projectId: 'project:%2Frepo',
  } } })
  f.service.execute('detach', { tabId: 1 })
  assert.equal(f.plans[1].operations.at(-1)?.type, 'ungroupTabs')
})
test('invalid, stale and foreign detachment cannot partially mutate', () => {
  for (const request of [{ tabId: 99 }, { tabId: 1, expectedRevision: 6 }, { tabId: 1, expectedRevision: NaN },
    { tabId: 1, expectedContext: 'old' }, { tabId: 1, conversationId: 'other' }, { tabId: 1, profileId: 'foreign' },
    { tabId: 1, extras: {} }, { tabId: 1, conversationId: null }]) {
    const f = fixture()
    assert.throws(() => f.service.execute('detach', request)); assert.equal(f.plans.length, 0)
  }
  const f = fixture(); f.revoke()
  assert.throws(() => f.service.execute('detach', { tabId: 1 }), /authorized/); assert.equal(f.plans.length, 0)
})
test('protected sibling tabs and managed non-project groups reject detachment', () => {
  for (const protection of ['sibling', 'agent', 'managed']) {
    const f = fixture()
    if (protection === 'sibling') f.exclude([2])
    else f.model.groups[0].metadataJson = JSON.stringify({ radius: { group: { id: 'protected',
      kind: protection === 'agent' ? 'agent' : 'user', managed: true } } })
    assert.throws(() => f.service.execute('detach', { tabId: 1 }), /protected/)
    assert.equal(f.plans.length, 0)
  }
})
test('a rejected detachment transaction is never replayed', () => {
  const f = fixture(); let attempts = 0
  f.port.transaction = () => { attempts++; return { success: false, error: 'native rejected', revision: 7, layoutRevision: 2 } }
  assert.throws(() => f.service.execute('detach', { tabId: 1 }), /native rejected/)
  assert.equal(attempts, 1)
})
test('field-scoped context fencing preserves unrelated title changes', () => {
  const f = fixture(), expectedContext = workspaceContextIdentity(f.model.states[0].metadata)
  const metadata = f.model.states[0].metadata as { opaque: string }
  metadata.opaque = 'new opaque'
  f.model.revision++
  f.service.execute('detach', { tabId: 1, expectedContext })
  assert.equal((f.plans[0].operations[0].metadata as { opaque: string }).opaque, 'new opaque')
  assert.equal(f.plans[0].expectedRevision, 8)
})
