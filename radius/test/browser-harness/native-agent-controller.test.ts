import assert from 'node:assert/strict'
import test from 'node:test'
import type { WebContents } from 'electron'
import { AgentTabsController } from '../../src/main/features/browser-harness/agent-tabs/agent-tabs-controller'
import { registerBrowserHarnessTurn, unregisterBrowserHarnessTurn } from '../../src/main/features/browser-harness/rpc/browser-harness-turn-registry'
import { AgentTabsOwnershipStore } from '../../src/shared/tabs/agent-tabs-ownership-store'
import { agentTabOwnerId, type AgentTabsCommand, type AgentTabsResponse, type AgentTabSnapshot } from '../../src/shared/tabs/agent-tabs'
import { makeHarnessContext } from './helpers/session-fakes'

function fixture() {
  const controller = new AgentTabsController()
  const policy = new AgentTabsOwnershipStore()
  const lease = {requestId:'pending-controller',turnId:'turn',token:'private'}
  const ownerId = agentTabOwnerId(lease)!
  let sourceClosed = false
  const source = {id:1,isDestroyed:()=>sourceClosed,send:()=>assert.fail('No renderer commands')} as unknown as WebContents
  const target = {id:2,isDestroyed:()=>false,send:()=>assert.fail('No renderer commands')} as unknown as WebContents
  registerBrowserHarnessTurn(lease, source)
  let ownerWindow = source
  let resume!: () => void
  let began!: () => void
  const gate = new Promise<void>(resolve => {resume=resolve})
  const started = new Promise<void>(resolve => {began=resolve})
  const identity = {tabId:'42',browserTabId:'42',browserWindowId:'1',targetId:null,targetWebContentsId:null}
  const tab: AgentTabSnapshot = {identity,...identity,title:'Target',url:'https://target.test/',active:false,
    ownership:null,groupId:null,control:{status:'unresolved',reason:'fixture'}}
  const commands: string[] = []
  const service = (host: WebContents) => ({ ownership: policy, ownsOwner: (key: string) => host === ownerWindow && Boolean(policy.get(42,key)),
    handleCommand: async (command: AgentTabsCommand): Promise<AgentTabsResponse> => {
      commands.push(command.kind)
      if (command.kind === 'commitClaim' || command.kind === 'open') {
        began(); await gate
        policy.set(42, {ownership:'owned'}, ownerId)
      }
      if (command.kind === 'releaseOwner') policy.deleteOwner(command.ownerId!)
      if (command.kind === 'setControlState') policy.setOwnerControlState(command.ownerId!, command.state)
      return {ok:true,requestId:command.requestId,tab}
    },
  })
  controller.registerWindow(source, service(source), () => true)
  controller.registerWindow(target, service(target), () => true)
  const context = {...makeHarnessContext(), controlLease:lease}
  return {controller,policy,lease,context,ownerId,source,target,started,resume,commands,
    transfer: () => {ownerWindow=target;sourceClosed=true},
    cleanup: () => {resume();unregisterBrowserHarnessTurn(lease)},
  }
}

for (const transfer of [false,true]) {
  test(`release during a pending claim cannot resurrect ownership${transfer ? ' after native transfer and source closure' : ''}`, async t => {
    const f=fixture(); t.after(f.cleanup)
    const pending=f.controller.claim(f.context,{tabId:'42'})
    await f.started
    await f.controller.releaseOwner({controlLease:f.lease})
    if (transfer) f.transfer()
    f.resume(); await pending
    assert.deepEqual([...f.policy.ownedTabIds()], [])
    assert.equal(f.controller.ownsRenderer(f.lease, f.target), false)
    assert(f.commands.includes('releaseOwner'))
  })
}

test('late claim inherits the current stale-control state, not its initial active state', async t => {
  const f=fixture(); t.after(f.cleanup)
  const pending=f.controller.claim(f.context,{tabId:'42'})
  await f.started
  await f.controller.setControlState(f.context, 'stale')
  f.resume(); await pending
  assert.equal(f.policy.get(42,f.ownerId)?.controlState, 'stale')
  assert.deepEqual([...f.policy.claimedTabIds()], [])
})

test('missing native window service fails immediately instead of waiting for a renderer', async t => {
  const f=fixture(); t.after(f.cleanup)
  const controller=new AgentTabsController()
  const result=await controller.list(f.context)
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.code, 'agent-tabs/unavailable')
})

test('owner release includes detached targets with no current window service', async t => {
  const f=fixture(); t.after(f.cleanup)
  f.policy.set(99,{ownership:'owned'},f.ownerId)
  await f.controller.releaseOwner({controlLease:f.lease})
  assert.deepEqual([...f.policy.ownedTabIds()],[])
})
