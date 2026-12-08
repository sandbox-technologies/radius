/* global require, module */
/* eslint-disable @typescript-eslint/no-require-imports -- Also used by the Electron main-process fixture. */
const assert = require('node:assert/strict')

/** Observe the synchronous native commit, not all traffic while the renderer
 * folds it. Profile/context annotations may legitimately arrive independently. */
function assertAtomicGroupCreation(evidence) {
  const { tabId, title, nativeGroup, transactions, native } = evidence
  assert(Number.isSafeInteger(nativeGroup) && nativeGroup > 0, 'Missing native group')
  const structural = transactions.filter(({ plan }) => {
    assert(Array.isArray(plan.operations) && plan.operations.length > 0, 'Missing transaction operations')
    return plan.operations.some(operation => operation.type !== 'setTabMetadata')
  })
  assert.equal(structural.length, 1, 'Group creation requires exactly one structural transaction')
  const [{ plan, result, groups }] = structural
  assert.equal(plan.operations.length, 1, 'Ordinary group creation must not repair its topology')
  const [operation] = plan.operations
  assert.equal(operation.type, 'groupTabs')
  assert.deepEqual(operation.wcIds, [tabId])
  assert.equal(operation.title, title, 'Title must be present at group birth')
  assert.equal(operation.metadata?.radius?.group?.name, title, 'Metadata must be present at group birth')
  assert.equal(result?.success, true, 'Native group transaction must succeed')
  assert.equal(result.groupIds?.created, nativeGroup, 'Native receipt must identify the created group')
  const committed = groups.find(group => group.id === nativeGroup)
  for (const group of [committed, native]) {
    assert(group, 'Group must exist both at commit and after renderer fold')
    assert.equal(group.title, title)
    assert.deepEqual(group.tabIds, [tabId], 'Membership must be complete at group birth')
    assert.equal(group.metadata?.radius?.group?.name, title)
    assert.equal(group.metadata?.radius?.group?.id, operation.metadata.radius.group.id)
  }
  return { structuralTransactions: structural.length, metadataTransactions: transactions.length - structural.length }
}

module.exports = { assertAtomicGroupCreation }
