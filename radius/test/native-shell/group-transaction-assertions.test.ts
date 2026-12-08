import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

const { assertAtomicGroupCreation } = createRequire(import.meta.url)('./fixtures/group-transaction-assertions.cjs')
function fixture() {
  const group = { id: 11, title: 'Named group', tabIds: [7],
    metadata: { radius: { group: { id: 'alias', name: 'Named group' } } } }
  return { tabId: 7, title: 'Named group', nativeGroup: 11, native: structuredClone(group), transactions: [{
    plan: { expectedRevision: 9, operations: [{ type: 'groupTabs', wcIds: [7], title: 'Named group', metadata: structuredClone(group.metadata) }] },
    result: { success: true, groupIds: { created: 11 } }, groups: [structuredClone(group)],
  }] }
}

test('group evidence permits independent tab metadata before and after the atomic group transaction', () => {
  const f = fixture()
  assert.deepEqual(assertAtomicGroupCreation(f), { structuralTransactions: 1, metadataTransactions: 0 })
  const annotation = { plan: { operations: [{ type: 'setTabMetadata', wcId: 7, metadata: { profileId: 'default' } }] } }
  const before = JSON.stringify(f)
  assert.deepEqual(assertAtomicGroupCreation({ ...f, transactions: [annotation, ...f.transactions, annotation] }),
    { structuralTransactions: 1, metadataTransactions: 2 })
  assert.equal(JSON.stringify(f), before, 'Validation must not mutate recorded evidence')
})

test('group evidence rejects replay and separate structural or title repair transactions', () => {
  const f = fixture()
  assert.throws(() => assertAtomicGroupCreation({ ...f, transactions: [...f.transactions, ...f.transactions] }), /exactly one/)
  for (const type of ['updateTabGroup', 'groupTabs', 'moveTabs']) {
    assert.throws(() => assertAtomicGroupCreation({ ...f, transactions: [...f.transactions, { plan: { operations: [{ type }] } }] }), /exactly one/)
  }
  assert.throws(() => assertAtomicGroupCreation({ ...f, transactions: [] }), /exactly one/)
})

test('group evidence rejects incomplete membership or title at commit even if later repaired', () => {
  for (const key of ['title', 'tabIds', 'metadata'] as const) {
    const f = fixture(), committed = f.transactions[0].groups[0]
    if (key === 'title') committed.title = 'Untitled'
    if (key === 'tabIds') committed.tabIds = []
    if (key === 'metadata') committed.metadata.radius.group.name = 'Untitled'
    assert.throws(() => assertAtomicGroupCreation(f))
  }
})

test('group evidence rejects wrong target, failed receipt, wrong identity and post-fold divergence', () => {
  const wrongTarget = fixture(); wrongTarget.transactions[0].plan.operations[0].wcIds = [8]
  const failed = fixture(); failed.transactions[0].result.success = false
  const wrongId = fixture(); wrongId.transactions[0].result.groupIds.created = 12
  const diverged = fixture(); diverged.native.tabIds = [7, 8]
  for (const f of [wrongTarget, failed, wrongId, diverged]) assert.throws(() => assertAtomicGroupCreation(f))
})
