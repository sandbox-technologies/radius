import assert from 'node:assert/strict'
import test from 'node:test'
import { agentTabsOwnershipStore as projection } from '../../src/renderer/features/tabs/agent-tabs/agent-tabs-ownership-store'
import { AgentTabsOwnershipStore } from '../../src/shared/tabs/agent-tabs-ownership-store'
import { controlAgentTab } from '../../src/renderer/features/tabs/agent-tabs/agent-tab-user-control'

const store = new AgentTabsOwnershipStore()
store.subscribe(() => projection.accept(store.snapshot(new Set([71, 72, 73]))))

test('page controls target the presented owner and reject stale clicks after ownership changes', async () => {
  const lease = { requestId: 'request-one', turnId: 'turn-one', token: 'private-token' }
  const next = { requestId: 'request-two', turnId: 'turn-two', token: 'next-private-token' }
  const calls: unknown[] = []
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    browserShell: { agentTabs: { control: async (request: unknown) => { calls.push(request); return { ok: true } } } },
  } })
  try {
    store.set(71, { ownership: 'borrowed', controlLease: lease }, 'owner-one')
    const firstID = store.controlId(71)!
    assert.equal(firstID.includes(lease.token), false, 'native chrome never receives lease tokens')
    assert.equal(await controlAgentTab(71, firstID, 'take-control'), true)
    assert.deepEqual(calls, [{ controlLease: lease, action: 'take-control' }])
    store.deleteOwner('owner-one')
    store.set(71, { ownership: 'borrowed', controlLease: next }, 'owner-two')
    assert.equal(await controlAgentTab(71, firstID, 'stop'), false)
    assert.equal(calls.length, 1, 'an old button must not stop the replacement run')
    assert.equal(await controlAgentTab(71, store.controlId(71)!, 'stop'), true)
    assert.deepEqual(calls[1], { controlLease: next, action: 'stop' })
    store.setOwnerControlState('owner-two', 'stale')
    assert.equal(store.controlId(71), undefined)
    assert.equal(await controlAgentTab(71, `${next.requestId}:${next.turnId}`, 'stop'), false)
  } finally {
    store.delete(71)
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('the active control owner is independent of stale owned-tab persistence metadata', () => {
  store.set(72, { ownership: 'owned', controlState: 'stale' }, 'stale')
  const lease = { requestId: 'borrower', turnId: 'turn', token: 'token' }
  store.set(72, { ownership: 'borrowed', controlLease: lease }, 'active')
  try {
    assert.equal(store.ownership(72), 'owned')
    assert.equal(store.activeControl(72)?.controlLease, lease)
    store.copyOwners(72, 73)
    assert.equal(store.controlId(73), store.controlId(72))
    store.deleteOwner('active')
    assert.equal(store.controlId(72), undefined)
    assert.equal(store.controlId(73), undefined)
  } finally { store.delete(72); store.delete(73) }
})
