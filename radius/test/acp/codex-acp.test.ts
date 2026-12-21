import assert from 'node:assert/strict'
import test from 'node:test'
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk'
import { requestAcpPermission, type PermissionReply } from '../../src/main/lib/acp/permissions.ts'
import { applyAcpOptions } from '../../src/main/lib/acp/session-config.ts'
import { AcpTranscript } from '../../src/main/lib/acp/transcript.ts'
import type {
  RuntimeAgentCanonicalEventInput,
  RuntimeAgentTurnStartInput,
} from '../../src/main/lib/agent-runtime/extensions/types.ts'
import { codexAcpOptions } from '../../src/main/lib/codex/acp-turn.ts'

const allow = { optionId: 'yes', name: 'Yes', kind: 'allow_once' } as const
const reject = { optionId: 'no', name: 'No', kind: 'reject_once' } as const

function turn(runtime: Record<string, unknown>) {
  const events: RuntimeAgentCanonicalEventInput[] = []
  const input = {
    requestId: 'r', cwd: '/work', request: { context: { runtime: { model: 'codex-bridge/gpt-6.1-sol', ...runtime } } },
    sink: { emitCanonicalEvents: (batch: RuntimeAgentCanonicalEventInput[]) => { events.push(...batch) } },
  } as unknown as RuntimeAgentTurnStartInput
  const transcript = new AcpTranscript(input, 'run', { provider: 'codex', label: 'Codex', planMode: runtime.chatMode === 'plan' })
  const permissions = new Map<string, PermissionReply>()
  const ask = (toolCall: RequestPermissionRequest['toolCall']) => requestAcpPermission(
    { sessionId: 's', toolCall, options: [allow, reject] }, input, transcript, permissions, () => true, { provider: 'codex' })
  return { input, events, transcript, permissions, ask }
}

const options = (runtime: Record<string, unknown>) =>
  Object.fromEntries(codexAcpOptions(turn(runtime).input.request).map(({ id, value }) => [id, value]))

test('only a chat set to approve automatically gets the mode where a model approves', () => {
  for (const permissionMode of ['ask', 'default', 'auto-accept-edits', undefined]) {
    assert.equal(options({ permissionMode }).mode, 'workspace-write')
  }
  assert.equal(options({ permissionMode: 'auto-approve' }).mode, 'agent')
  assert.equal(options({ permissionMode: 'bypass' }).mode, 'agent-full-access')
})

test('the model comes from the chat, or from config.toml when the chat says so', () => {
  const chosen = options({ intelligenceLevel: 'low', speed: 'fast', chatMode: 'plan' })
  assert.deepEqual(chosen, {
    mode: 'workspace-write', collaboration_mode: 'plan', model: 'gpt-6.1-sol', reasoning_effort: 'low', 'fast-mode': 'fast',
  })
  assert.deepEqual(options({ model: 'codex-bridge/configured' }), { mode: 'workspace-write', collaboration_mode: 'default' })
})

test('a missing permission mode fails the turn, and a missing effort does not', async () => {
  const acp = { setSessionConfigOption: async () => assert.fail('nothing to set') }
  const apply = (option: Parameters<typeof applyAcpOptions>[3][number]) =>
    applyAcpOptions(acp, 's', { configOptions: [] }, [option], 'Codex')
  await assert.rejects(apply({ id: 'mode', value: 'workspace-write' }), /does not offer "workspace-write" for mode/)
  await apply({ id: 'reasoning_effort', value: 'ultra', optional: true })
})

test('a request to start on the plan becomes the plan card, and nothing is implemented', async () => {
  const { ask, events, transcript, permissions } = turn({ chatMode: 'plan', permissionMode: 'bypass' })
  const review = { toolCallId: 'plan-review:1', kind: 'switch_mode', title: 'Implement this plan?', rawInput: { plan: '1. Add README' } } as const
  assert.deepEqual(await ask(review), { outcome: { outcome: 'selected', optionId: 'no' } })
  assert.equal(permissions.size, 0)
  transcript.update({ sessionUpdate: 'tool_call_update', toolCallId: review.toolCallId, status: 'completed' })
  transcript.finish({ proposePlan: true })
  const proposal = events.at(-1)?.payload as { planProposal?: { state: string }; result?: { success: { markdown: string } } }
  assert.equal(proposal.planProposal?.state, 'awaiting-response')
  assert.equal(proposal.result?.success.markdown, '1. Add README')
  assert.deepEqual(events.map(event => event.kind), ['tool.started', 'tool.completed'])
})

test('Radius browser tools run without asking, show as browser actions, and are refused in Plan mode', async () => {
  const call = { sessionUpdate: 'tool_call', toolCallId: 'b', title: 'radius_browser: browser_tabs', kind: 'execute',
    rawInput: { server: 'radius_browser', tool: 'browser_tabs', arguments: {} } } as const
  const agent = turn({ permissionMode: 'ask' })
  agent.transcript.update(call)
  assert.deepEqual(await agent.ask({ toolCallId: 'b' }), { outcome: { outcome: 'selected', optionId: 'yes' } })
  agent.transcript.update({ sessionUpdate: 'tool_call_update', toolCallId: 'b', status: 'completed',
    rawOutput: { result: { content: [{ type: 'text', text: 'Two tabs' }] }, error: null } })
  const done = agent.events.at(-1)?.payload as { tool: { kind: string }; toolName: string; text: string }
  assert.deepEqual([done.tool.kind, done.toolName, done.text], ['browser', 'browser_tabs', 'Two tabs'])

  const plan = turn({ permissionMode: 'ask', chatMode: 'plan' })
  plan.transcript.update(call)
  assert.deepEqual(await plan.ask({ toolCallId: 'b' }), { outcome: { outcome: 'selected', optionId: 'no' } })
})

test('another MCP server still asks', async () => {
  const { ask, transcript, permissions } = turn({ permissionMode: 'ask' })
  transcript.update({ sessionUpdate: 'tool_call', toolCallId: 'o', title: 'other: browser_tabs', kind: 'execute',
    rawInput: { server: 'other', tool: 'browser_tabs', arguments: {} } })
  const pending = ask({ toolCallId: 'o' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(permissions.size, 1)
  for (const reply of permissions.values()) reply()
  await pending
})

test('denying picks the refusal that lets the turn continue', async () => {
  const { input, transcript, permissions } = turn({ permissionMode: 'ask' })
  const pending = requestAcpPermission({
    sessionId: 's',
    toolCall: { toolCallId: 'c', title: 'touch /x', kind: 'execute' },
    options: [allow,
      { optionId: 'never', name: 'Never', kind: 'reject_always' },
      { optionId: 'decline', name: 'No, continue', kind: 'reject_once' },
      { optionId: 'cancel', name: 'No, stop', kind: 'reject_once' }],
  }, input, transcript, permissions, () => true, { provider: 'codex' })
  await new Promise(resolve => setImmediate(resolve))
  const [[permissionId, reply]] = permissions
  reply({ requestId: 'r', permissionId, decision: 'deny' })
  assert.deepEqual(await pending, { outcome: { outcome: 'selected', optionId: 'decline' } })
})
