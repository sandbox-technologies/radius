import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CreateElicitationRequest, RequestPermissionRequest, SessionUpdate } from '@agentclientprotocol/sdk'
import type { AgentPermissionRequest } from '@inspector/chat-core'
import { requestAcpPermission, type PermissionReply } from '../../src/main/lib/acp/permissions.ts'
import { requestAcpAnswers } from '../../src/main/lib/acp/questions.ts'
import { AcpTranscript } from '../../src/main/lib/acp/transcript.ts'
import { claudeAcpMode, claudeAcpSessionOptions } from '../../src/main/lib/claude-code/acp-turn.ts'
import type { RuntimeAgentCanonicalEventInput, RuntimeAgentTurnStartInput } from '../../src/main/lib/agent-runtime/extensions/types.ts'

function turn(runtime: object = {}) {
  const events: RuntimeAgentCanonicalEventInput[] = []
  const input = {
    requestId: 'r', cwd: '/work',
    request: {
      conversationId: 'c', sessionId: 's', request: {},
      context: { identity: { cwdPath: '/work' }, openBrowserTabs: [], runtime: { model: 'claude-code/claude-haiku-5-5', ...runtime } },
    },
    sink: { emitCanonicalEvents: (batch: RuntimeAgentCanonicalEventInput[]) => { events.push(...batch) } },
  } as unknown as RuntimeAgentTurnStartInput
  const planMode = input.request.context.runtime.chatMode === 'plan'
  const transcript = new AcpTranscript(input, 'run', { provider: 'claude-code', label: 'Claude Code', planMode })
  return { input, events, transcript, permissions: new Map<string, PermissionReply>() }
}

function call(update: object): SessionUpdate {
  return { sessionUpdate: 'tool_call', toolCallId: 't', status: 'pending', ...update } as SessionUpdate
}

function ask(agent: ReturnType<typeof turn>, toolCall: object, first: 'allow_once' | 'reject_once' = 'allow_once') {
  const options = [
    { optionId: 'yes', name: 'Yes', kind: 'allow_once' }, { optionId: 'no', name: 'No', kind: 'reject_once' },
  ].sort(({ kind }) => kind === first ? -1 : 1)
  const params = { sessionId: 's', toolCall: { toolCallId: 't', ...toolCall }, options } as RequestPermissionRequest
  return requestAcpPermission(params, agent.input, agent.transcript, agent.permissions, () => true,
    { provider: 'claude-code', approvesAutomatically: true, planTools: 'browser' })
}

const chosen = (optionId: string) => ({ outcome: { outcome: 'selected', optionId } })

test('a session only gets to bypass permissions in a chat set to that', () => {
  assert.equal(claudeAcpSessionOptions(turn({ permissionMode: 'default' }).input).allowDangerouslySkipPermissions, false)
  assert.equal(claudeAcpSessionOptions(turn({ permissionMode: 'bypass' }).input).allowDangerouslySkipPermissions, true)
  assert.equal(claudeAcpSessionOptions(turn().input).model, 'claude-haiku-5-5')
  assert.equal(claudeAcpMode(turn({ permissionMode: 'bypass', chatMode: 'plan' }).input.request), 'plan')
  assert.equal(claudeAcpMode(turn({ permissionMode: 'auto-approve' }).input.request), 'default')
})

test('approving automatically leaves what Claude wants a person to look at', async () => {
  const agent = turn({ permissionMode: 'auto-approve' })
  assert.deepEqual(await ask(agent, { kind: 'execute' }), chosen('yes'))
  void ask(agent, { kind: 'execute' }, 'reject_once')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(agent.permissions.size, 1)
})

test('Plan mode refuses commands, even with full access, and allows the browser', async () => {
  const agent = turn({ permissionMode: 'bypass', chatMode: 'plan' })
  assert.deepEqual(await ask(agent, { kind: 'execute' }), chosen('no'))
  agent.transcript.update(call({ toolCallId: 'b', name: 'mcp__radius_browser__browser_tabs', kind: 'other' }))
  assert.deepEqual(await ask(agent, { toolCallId: 'b', kind: 'other' }), chosen('yes'))
})

test('handing over a plan shows the plan card and no other row', async () => {
  const agent = turn({ chatMode: 'plan' })
  agent.transcript.update(call({ kind: 'switch_mode', title: 'Approve Plan' }))
  assert.deepEqual(await ask(agent, { kind: 'switch_mode', rawInput: { plan: '# Steps' } }), chosen('no'))
  assert.equal(agent.transcript.reviewedPlan, true)
  agent.transcript.finish({ proposePlan: true })
  assert.deepEqual(agent.events.map(({ kind, payload }) => [kind, payload.toolName]),
    [['tool.started', 'AcpPlan'], ['tool.completed', 'AcpPlan']])
})

test('rows show what a tool returned and leave out plumbing', () => {
  const { transcript, events } = turn()
  transcript.update(call({ toolCallId: 'search', name: 'ToolSearch', kind: 'other' }))
  transcript.update(call({ toolCallId: 'child', _meta: { claudeCode: { parentToolUseId: 'task' } } }))
  transcript.update(call({ name: 'Bash', kind: 'execute', rawInput: { command: 'cat a', description: 'Show a' } }))
  transcript.update(call({ sessionUpdate: 'tool_call_update', status: undefined,
    content: [{ type: 'content', content: { type: 'text', text: 'Show a' } }] }))
  assert.equal(events.at(-1)?.payload.text, undefined)
  transcript.update(call({ sessionUpdate: 'tool_call_update', status: 'completed',
    content: [{ type: 'content', content: { type: 'text', text: '```console\nalpha\n```' } }] }))
  assert.equal(events.at(-1)?.payload.result, 'alpha')
  assert.deepEqual([...new Set(events.map(event => event.parentId))], ['t'])
})

test('command output sent beside the call ends up on its row', () => {
  const { transcript, events } = turn()
  const chunk = (data: string) => call({ sessionUpdate: 'tool_call_update', status: undefined, _meta: { terminal_output_delta: { data } } })
  transcript.update(call({ kind: 'execute', status: 'in_progress' }))
  for (let i = 0; i < 500; i++) transcript.update(chunk(`${i}\n`))
  assert.equal(events.at(-1)?.payload.text, '499\n')
  transcript.update(call({ sessionUpdate: 'tool_call_update', status: 'completed', rawOutput: { exit_code: 0 } }))
  assert.match(String(events.at(-1)?.payload.result), /^0\n1\n[^]*\n499\n$/)
})

test('a multiple choice question returns the options and the typed answer apart', async () => {
  const agent = turn()
  const form = {
    sessionId: 's', toolCallId: 'q', mode: 'form', message: 'Please answer the following questions.',
    requestedSchema: { type: 'object', properties: {
      question_0: { type: 'array', title: 'Features', description: 'Which features?', items: { anyOf: [
        { const: 'Search' }, { const: 'Search, advanced' }, { const: 'Export' }] } },
      question_0_custom: { type: 'string', title: 'Other' },
    } },
  } as unknown as CreateElicitationRequest
  const response = requestAcpAnswers(form, new AbortController().signal, agent.input, agent.transcript, agent.permissions, { provider: 'claude-code' })
  const { request } = agent.events.find(event => event.kind === 'permission.requested')!.payload as unknown as { request: AgentPermissionRequest }
  assert.deepEqual(request.questions?.map(({ question, header, multiSelect }) => ({ question, header, multiSelect })),
    [{ question: 'Which features?', header: 'Features', multiSelect: true }])
  const [[permissionId, reply]] = agent.permissions
  reply({ requestId: 'r', permissionId, decision: 'allow_once', answers: { question_0: 'Search, advanced, Export, Dark mode, please' } })
  assert.deepEqual(await response, { action: 'accept', content: {
    question_0: ['Search, advanced', 'Export'], question_0_custom: 'Dark mode, please',
  } })
})

test('an agent that resends all the output so far does not show it twice', () => {
  const { transcript, events } = turn()
  const content = (text: string) => call({ sessionUpdate: 'tool_call_update', status: undefined,
    content: [{ type: 'content', content: { type: 'text', text } }] })
  transcript.update(call({ kind: 'execute' }))
  for (const text of ['one\n', 'one\ntwo\n']) transcript.update(content(text))
  transcript.update(call({ sessionUpdate: 'tool_call_update', status: undefined, title: 'renamed' }))
  assert.deepEqual(events.slice(1).map(event => event.payload.text), ['one\n', 'two\n', ''])
})
