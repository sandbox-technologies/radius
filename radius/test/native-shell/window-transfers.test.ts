import assert from 'node:assert/strict'
import test from 'node:test'
import { WindowTransferService, type NativeWindowTransferCommand, type WindowTransferOwner } from '../../src/main/browser-runtime/window-transfers'
import type { BrowserWindowModel } from '@inspector/browser-runtime'

const request = { targetWindowId: 20, tabIds: [1, 2], activeTabId: 2, index: 0, expectedRevision: 7, expectedTargetRevision: 3 }
function fixture() {
  let allowed = true, targetProfile = 'profile'
  const calls: NativeWindowTransferCommand[] = []
  const excluded = new Set<number>()
  const model: BrowserWindowModel = { revision: 7, layoutRevision: 4, ids: [1, 2, 3], activeTabId: 1,
    states: [{ id: 1 }, { id: 2 }, { id: 3 }], groups: [], layout: { slots: [], activeSlotId: null, focusedCellId: null } }
  const source: WindowTransferOwner = { id: 10, profileId: () => 'profile', read: () => model, authorize: () => () => allowed }
  const target: WindowTransferOwner = { id: 20, profileId: () => targetProfile, read: () => ({ ...model, revision: 3, ids: [4] }),
    authorize: () => () => allowed, transfer: command => {
      calls.push(command); return { success: true, error: '', revision: 4, layoutRevision: 5, sourceRevision: 8 }
    } }
  const service = new WindowTransferService({ source, target: id => id === 20 ? target : null, excludedTabIds: () => excluded })
  return { service, calls, source, target, model, excluded, revoke: () => { allowed = false }, foreign: () => { targetProfile = 'other' } }
}

test('transfer policy sends one native command with both captured owners and no supplied layout', async () => {
  const f = fixture()
  assert.deepEqual(await f.service.execute('transfer', request), { nativeCommitted: true, tabIds: [1, 2], targetWindowId: 20,
    revision: 4, layoutRevision: 5, sourceRevision: 8 })
  assert.deepEqual(f.calls, [{ sourceWindowId: 10, tabIds: [1, 2], activeTabId: 2, index: 0, expectedSourceRevision: 7, expectedRevision: 3 }])
})

test('malformed, stale and foreign transfers cannot mutate either native window', async () => {
  for (const patch of [{ targetWindowId: 10 }, { targetWindowId: 999 }, { expectedRevision: 6 }, { expectedTargetRevision: 2 },
    { tabIds: [2, 1] }, { tabIds: [1, 1] }, { tabIds: [1, 8] }, { tabIds: [] }, { activeTabId: 3 },
    { index: -1 }, { index: 99 }, { index: 0.1 }, { layout: {} }, { profileId: 'foreign' }, { metadata: {} }]) {
    const f = fixture()
    await assert.rejects(f.service.execute('transfer', { ...request, ...patch }))
    assert.deepEqual(f.calls, [])
  }
  for (const invalidate of ['revoke', 'foreign', 'dispose', 'exclude'] as const) {
    const f = fixture()
    if (invalidate === 'dispose') f.service.dispose()
    else if (invalidate === 'exclude') f.excluded.add(2)
    else f[invalidate]()
    await assert.rejects(f.service.execute('transfer', request))
    assert.deepEqual(f.calls, [])
  }
})

test('managed native groups move whole while partial extraction is rejected', async () => {
  const f = fixture()
  f.model.groups = [{ id: 9, collapsed: false, metadataJson: JSON.stringify({ radius: { group: { id: 'managed', managed: true } } }) }]
  f.model.states = [{ id: 1, groupId: 9 }, { id: 2, groupId: 9 }, { id: 3 }]
  await assert.rejects(f.service.execute('transfer', { ...request, tabIds: [1], activeTabId: 1 }), /complete native collection/)
  await f.service.execute('transfer', request)
  assert.equal(f.calls.length, 1)
})

test('missing APIs and native rejection never retry or report a successful transfer', async () => {
  const f = fixture()
  f.target.transfer = undefined
  await assert.rejects(f.service.execute('transfer', request), /must provide/)
  f.target.transfer = command => { f.calls.push(command); return { success: false, error: 'native source changed' } }
  await assert.rejects(f.service.execute('transfer', request), /native source changed/)
  assert.equal(f.calls.length, 1)
})

test('destination-owned receive uses the same two-owner policy and source revision fence', async () => {
  const f = fixture()
  const receiver = new WindowTransferService({ source: f.target, target: id => id === 10 ? f.source : null, excludedTabIds: () => f.excluded })
  const request = { sourceWindowId: 10, tabIds: [1, 2], activeTabId: 2, expectedSourceRevision: 7, expectedRevision: 3 }
  await receiver.execute('receive', request)
  assert.deepEqual(f.calls, [{ sourceWindowId: 10, tabIds: [1, 2], activeTabId: 2, expectedSourceRevision: 7, expectedRevision: 3 }])
  await assert.rejects(receiver.execute('receive', { ...request, expectedSourceRevision: 6 }), /stale/)
  f.source.read = () => { f.foreign(); return f.model }
  await assert.rejects(receiver.execute('receive', request), /authorization/)
  assert.equal(f.calls.length, 1)
})
