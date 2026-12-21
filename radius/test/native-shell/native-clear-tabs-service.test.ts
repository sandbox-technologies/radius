import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserWindowCommand, BrowserWindowModel } from '@inspector/browser-runtime'
import { NativeClearTabsService, requireNativeClearTabsWindow } from '../../src/main/features/tabs/native-clear-tabs-service'

function setup() {
  const metadata = JSON.stringify({ radius: { group: { pinned: false } }, opaque: 'keep' })
  const model: BrowserWindowModel = { revision: 9, layoutRevision: 7, ids: [1, 2, 3, 4], activeTabId: 1,
    states: [{ id: 1, pinned: true }, { id: 2, groupId: 2 }, { id: 3, groupId: 3 }, { id: 4 }],
    groups: [{ id: 2, collapsed: false, metadataJson: JSON.stringify({ radius: { group: { pinned: true } } }) },
      { id: 3, collapsed: false, metadataJson: metadata }],
    layout: { slots: [], activeSlotId: null, focusedCellId: null } }
  const plan: { tabIds: number[]; expectedModelRevision: string; expectedGroupMetadata: Record<string, string> } = {
    tabIds: [4, 3], expectedModelRevision: '18446744073709551615', expectedGroupMetadata: { '3': metadata } }
  const commands: BrowserWindowCommand[] = [], exclusions: number[][] = []
  const receipt = { closedTabIds: [4], blockedTabIds: [3], results: { 4: { closed: true }, 3: { closed: false } } }
  const window = { getBrowserTabModelSnapshot: () => model, getBrowserTabCloseAllPlan: (ids: number[]) => {
    exclusions.push(ids); return plan
  } }
  const service = new NativeClearTabsService(window, async command => { commands.push(command); return receipt })
  return { service, model, plan, commands, exclusions, receipt, window }
}

test('main clear policy protects pinned groups and preserves native order, metadata and uint64 fences', async () => {
  const f = setup(), before = structuredClone(f.model)
  assert.equal(await f.service.execute('clear', { expectedRevision: 9 }), f.receipt)
  assert.deepEqual(f.exclusions, [[2]])
  assert.deepEqual(f.commands, [{ type: 'close-tabs', ...f.plan, expectedRevision: 9 }])
  assert.deepEqual(f.model, before)
})

test('clear policy rejects stale renderer revisions and renderer-selected targets before planning', async () => {
  for (const argument of [{ expectedRevision: 8 }, { expectedRevision: '9' }, { expectedRevision: -1 },
    { tabIds: [1] }, { excludedGroupIds: [] }, null, []]) {
    const f = setup()
    await assert.rejects(f.service.execute('clear', argument))
    assert.deepEqual(f.exclusions, [])
    assert.deepEqual(f.commands, [])
  }
})

test('malformed group policy fails closed instead of clearing a possibly protected group', async () => {
  for (const metadataJson of ['broken JSON', 'null', '[]', 'true']) {
    const f = setup(); f.model.groups[0].metadataJson = metadataJson
    await assert.rejects(f.service.execute('clear', undefined))
    assert.deepEqual(f.commands, [])
  }
})

test('a native clear plan cannot include protected or foreign targets or repeat an identity', async () => {
  for (const tabIds of [[1], [2], [99], [3, 3], [0], [1.5]]) {
    const f = setup(); f.plan.tabIds = tabIds
    await assert.rejects(f.service.execute('clear', undefined))
    assert.deepEqual(f.commands, [])
  }
})

test('all-protected windows still use one empty native batch and never invent a replacement', async () => {
  const f = setup(); f.plan.tabIds = []; f.plan.expectedGroupMetadata = {}
  await f.service.execute('clear', undefined)
  assert.deepEqual(f.commands, [{ type: 'close-tabs', ...f.plan }])
})

test('missing native clear APIs, unsupported commands and disposed capabilities fail explicitly', async () => {
  assert.throws(() => requireNativeClearTabsWindow({ getBrowserTabModelSnapshot() {} }), /getBrowserTabCloseAllPlan/)
  const f = setup()
  await assert.rejects(f.service.execute('delete-all', undefined), /Unsupported/)
  f.service.dispose()
  await assert.rejects(f.service.execute('clear', undefined), /disposed/)
  assert.deepEqual(f.commands, [])
})

test('Recent excludes every group and rejects a grouped target even in a stale plan', async () => {
  const f = setup()
  await assert.rejects(f.service.execute('clear-recent', { expectedRevision: 8 }), /stale/)
  await assert.rejects(f.service.execute('clear-recent', { expectedRevision: 9 }), /protected/)
  assert.deepEqual(f.commands, [])
  assert.deepEqual(f.exclusions, [[2, 3]])
  f.plan.tabIds = [4]
  f.plan.expectedGroupMetadata = {}
  await f.service.execute('clear-recent', { expectedRevision: 9 })
  assert.deepEqual(f.commands, [{ type: 'close-tabs', ...f.plan, expectedRevision: 9 }])
})
