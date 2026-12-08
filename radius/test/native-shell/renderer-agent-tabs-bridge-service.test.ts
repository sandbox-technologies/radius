import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentTabsOwnershipStore, type AgentTabsOwnershipSnapshot } from '../../src/shared/tabs/agent-tabs-ownership-store'
import { AgentTabsOwnershipProjection } from '../../src/renderer/features/tabs/agent-tabs/agent-tabs-ownership-store'
import { RendererAgentTabsBridgeService } from '../../src/renderer/features/tabs/agent-tabs/renderer-agent-tabs-bridge-service'

test('UI subscription projects revisioned main ownership without command or popup handlers', () => {
  const main = new AgentTabsOwnershipStore()
  const projection = new AgentTabsOwnershipProjection()
  let listener!: (value: AgentTabsOwnershipSnapshot) => void
  let subscriptions = 0
  let releases = 0
  const service = new RendererAgentTabsBridgeService({ available: () => true, subscribe: value => {
    subscriptions++; listener = value; return () => { releases++ }
  } }, projection)
  const runtime = { browser: { tabs: [] }, switchTab: async () => {} }
  const owner = {}
  service.bind(owner, runtime)
  main.set(1, { ownership: 'owned' }, 'secret-owner-token')
  const first = main.snapshot(new Set([1]))
  listener(first)
  assert.equal(projection.ownership(1), 'owned')
  assert.equal(JSON.stringify(first).includes('secret-owner-token'), false)
  main.deleteOwner('secret-owner-token')
  listener(main.snapshot(new Set([1])))
  listener(first)
  assert.equal(projection.ownership(1), null, 'late initial snapshots cannot resurrect old control')
  service.bind(owner, runtime)
  assert.equal(subscriptions, 1)
  assert.equal(service.release({}), false)
  assert.equal(service.release(owner), true)
  assert.equal(releases, 1)
  listener({ revision: 999, tabs: first.tabs })
  assert.equal(projection.ownership(1), null, 'detached adapters ignore queued delivery')
})

test('unmount and a replacement adapter do not release main-owned tabs', () => {
  const main = new AgentTabsOwnershipStore()
  main.set(7, { ownership: 'owned' }, 'owner')
  const projection = new AgentTabsOwnershipProjection()
  const runtime = { browser: { tabs: [] }, switchTab: async () => {} }
  const service = new RendererAgentTabsBridgeService({ available: () => true,
    subscribe: listener => { listener(main.snapshot(new Set([7]))); return () => {} },
  }, projection)
  const first = {}
  service.bind(first, runtime)
  service.release(first)
  assert.deepEqual([...main.ownedTabIds()], [7])
  service.bind({}, runtime)
  assert.deepEqual([...projection.ownedTabIds()], [7])
})
