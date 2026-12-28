import assert from 'node:assert/strict'
import test from 'node:test'

import {
  RADIUS_AUTOMATION_CAPABILITIES,
  decodeChatCursor,
  type RadiusAutomationCommand,
  type RadiusChatEventsPage,
  type RadiusChatStatus,
} from '@sandbox-technologies/radius-cli/protocol'

import {
  automationCapabilitiesForAccess,
  isAgentChatCommand,
} from '../../src/main/features/automation/automation-access-policy.ts'
import {
  executeChatCommand,
  isMainChatCommand,
  type ChatAutomationHost,
} from '../../src/main/features/automation/chat-automation.ts'
import type { ChatConversationJournalPage } from '../../src/main/lib/chat/chat-turn-service.ts'

type Turn = ChatConversationJournalPage['turns'][number]
type Event = ChatConversationJournalPage['events'][number]

function turn(id: string, status: Turn['status'], error?: string): Turn {
  return {
    activeTurnIndex: 0,
    conversationId: 'conv-1',
    createdAt: 1,
    id,
    model: 'test',
    requestId: `req-${id}`,
    status,
    ...(error ? { error } : {}),
  }
}

function event(turnId: string, seq: number, kind = 'message.delta'): Event {
  return {
    conversationId: 'conv-1',
    createdAt: seq,
    eventId: `${turnId}-${seq}`,
    kind,
    payload: { text: `${turnId}#${seq}` },
    protocol: 'radius-agent-event',
    runId: 'run-1',
    seq,
    source: 'pi',
    turnId,
    version: 1,
  } as unknown as Event
}

/** A journal of two turns, read the way ChatTurnService.readConversationJournal reads it. */
function host(overrides: Partial<ChatAutomationHost> = {}, state: {
  activeTurnId?: string | null
  pending?: ChatConversationJournalPage['pendingPermissions']
} = {}) {
  const turns = [turn('turn-a', 'completed'), turn('turn-b', 'running')]
  const journal: Record<string, Event[]> = {
    'turn-a': [event('turn-a', 0), event('turn-a', 1)],
    'turn-b': [event('turn-b', 0), event('turn-b', 1, 'permission.requested'), event('turn-b', 2)],
  }
  const calls: unknown[] = []
  const value: ChatAutomationHost = {
    cancelConversation: (conversationId) => { calls.push(['cancel', conversationId]) },
    readConversationJournal: (conversationId, after, limit) => {
      if (conversationId !== 'conv-1') return null
      const cursorIndex = after ? turns.findIndex((candidate) => candidate.id === after.turnId) : -1
      const events: Event[] = []
      let truncated = false
      for (let index = Math.max(cursorIndex, 0); index < turns.length && !truncated; index += 1) {
        for (const candidate of journal[turns[index].id]) {
          if (index === cursorIndex && after && candidate.seq <= after.seq) continue
          if (events.length >= limit) { truncated = true; break }
          events.push(candidate)
        }
      }
      return {
        activeTurnId: state.activeTurnId === undefined ? 'turn-b' : state.activeTurnId,
        events,
        pendingPermissions: state.pending ?? [],
        truncated,
        turns,
      }
    },
    replyToPermission: async (payload) => { calls.push(['reply', payload]); return { ok: true } },
    ...overrides,
  }
  return { calls, value }
}

const chat = (verb: string, subject?: string, extra: Partial<RadiusAutomationCommand> = {}): RadiusAutomationCommand => ({
  resource: 'chat', verb, ...(subject ? { subject } : {}), ...extra,
})

test('chat events: a reader that reconnects with its last cursor gets exactly what it missed', async () => {
  const { value } = host()
  const first = await executeChatCommand(chat('events', 'conv-1', { options: { limit: 3 } }), value) as RadiusChatEventsPage
  assert.deepEqual(first.events.map((entry) => entry.cursor), ['turn-a:0', 'turn-a:1', 'turn-b:0'])
  assert.equal(first.truncated, true)
  assert.equal(first.cursor, 'turn-b:0')
  assert.equal(first.activeTurnId, 'turn-b')
  assert.deepEqual(first.turns, [{ id: 'turn-a', status: 'completed' }, { id: 'turn-b', status: 'running' }])

  const rest = await executeChatCommand(chat('events', 'conv-1', { options: { after: first.cursor } }), value) as RadiusChatEventsPage
  assert.deepEqual(rest.events.map((entry) => entry.cursor), ['turn-b:1', 'turn-b:2'])
  assert.equal(rest.truncated, false)
  // A permission prompt is an ordinary journaled event: a reader that was away still sees it.
  assert.equal(rest.events[0].kind, 'permission.requested')

  const idle = await executeChatCommand(chat('events', 'conv-1', { options: { after: rest.cursor } }), value) as RadiusChatEventsPage
  assert.deepEqual(idle.events, [])
  assert.equal(idle.cursor, 'turn-b:2')
})

test('chat events: a cursor into a turn that was replaced starts over instead of skipping everything', async () => {
  const { value } = host()
  const page = await executeChatCommand(chat('events', 'conv-1', { options: { after: 'turn-gone:9' } }), value) as RadiusChatEventsPage
  assert.equal(page.events.length, 5)
  assert.equal(page.cursor, 'turn-b:2')
  await assert.rejects(
    executeChatCommand(chat('events', 'conv-1', { options: { after: 'not a cursor' } }), value),
    { code: 'INVALID_REQUEST' },
  )
})

test('chat cursors round-trip turn ids that themselves contain colons', () => {
  assert.deepEqual(decodeChatCursor('turn:with:colons:12'), { seq: 12, turnId: 'turn:with:colons' })
  assert.equal(decodeChatCursor('no-seq'), null)
  assert.equal(decodeChatCursor('turn:abc'), null)
})

test('chat status and events: an unknown conversation is CHAT_NOT_FOUND, not an empty success', async () => {
  const { value } = host()
  for (const verb of ['status', 'events', 'cancel', 'approve']) {
    await assert.rejects(executeChatCommand(chat(verb, 'conv-missing'), value), { code: 'CHAT_NOT_FOUND' }, verb)
  }
  await assert.rejects(executeChatCommand(chat('status'), value), { code: 'INVALID_REQUEST' })
})

test('chat status: reports the running turn and the prompts it waits on, without request ids', async () => {
  const { value } = host({}, {
    pending: [{ permissionId: 'perm-1', requestId: 'req-turn-b', toolName: 'Bash', turnId: 'turn-b' }],
  })
  const status = await executeChatCommand(chat('status', 'conv-1'), value) as RadiusChatStatus
  assert.deepEqual(status, {
    activeTurnId: 'turn-b',
    conversationId: 'conv-1',
    pendingPermissions: [{ permissionId: 'perm-1', toolName: 'Bash', turnId: 'turn-b' }],
    turns: [{ id: 'turn-a', status: 'completed' }, { id: 'turn-b', status: 'running' }],
  })
})

test('chat approve and deny: answer the waiting prompt once, and never as a standing approval', async () => {
  const pending = [{ permissionId: 'perm-1', requestId: 'req-turn-b', toolName: 'Bash', turnId: 'turn-b' }]
  const approved = host({}, { pending })
  assert.deepEqual(
    await executeChatCommand(chat('approve', 'conv-1'), approved.value),
    { conversationId: 'conv-1', decision: 'allow_once', permissionId: 'perm-1' },
  )
  assert.deepEqual(approved.calls, [['reply', { decision: 'allow_once', permissionId: 'perm-1', requestId: 'req-turn-b' }]])

  const denied = host({}, { pending })
  await executeChatCommand(chat('deny', 'conv-1', { values: ['perm-1'], options: { guidance: 'use the staging db' } }), denied.value)
  assert.deepEqual(denied.calls, [['reply', {
    decision: 'deny', guidance: 'use the staging db', permissionId: 'perm-1', requestId: 'req-turn-b',
  }]])
})

test('chat approve: refuses to guess between prompts, and reports one that is no longer waiting', async () => {
  const two = host({}, { pending: [
    { permissionId: 'perm-1', requestId: 'req-turn-b', turnId: 'turn-b' },
    { permissionId: 'perm-2', requestId: 'req-turn-b', turnId: 'turn-b' },
  ] })
  await assert.rejects(executeChatCommand(chat('approve', 'conv-1'), two.value), { code: 'INVALID_REQUEST' })
  await assert.rejects(executeChatCommand(chat('approve', 'conv-1', { values: ['perm-9'] }), two.value), { code: 'COMMAND_CONFLICT' })
  assert.deepEqual(two.calls, [])

  const none = host()
  await assert.rejects(executeChatCommand(chat('approve', 'conv-1'), none.value), { code: 'COMMAND_CONFLICT' })

  const refused = host(
    { replyToPermission: async () => ({ ok: false, error: 'This request is no longer awaiting a response.' }) },
    { pending: [{ permissionId: 'perm-1', requestId: 'req-turn-b', turnId: 'turn-b' }] },
  )
  await assert.rejects(
    executeChatCommand(chat('approve', 'conv-1'), refused.value),
    { code: 'COMMAND_CONFLICT', message: 'This request is no longer awaiting a response.' },
  )
})

test('chat cancel: stops the conversation and says whether anything was running', async () => {
  const running = host()
  assert.deepEqual(await executeChatCommand(chat('cancel', 'conv-1'), running.value), { cancelled: true, conversationId: 'conv-1' })
  assert.deepEqual(running.calls, [['cancel', 'conv-1']])
  const idle = host({}, { activeTurnId: null })
  assert.deepEqual(await executeChatCommand(chat('cancel', 'conv-1'), idle.value), { cancelled: false, conversationId: 'conv-1' })
})

test('main answers every chat verb except send, which needs a window', () => {
  for (const verb of ['events', 'status', 'approve', 'deny', 'cancel']) assert.equal(isMainChatCommand(chat(verb)), true, verb)
  assert.equal(isMainChatCommand(chat('send')), false)
  assert.equal(isMainChatCommand({ resource: 'tab', verb: 'events' }), false)
})

test('chat belongs to a person: an agent token is offered none of it and is refused all of it', () => {
  const agent = automationCapabilitiesForAccess(RADIUS_AUTOMATION_CAPABILITIES, 'agent')
  const user = automationCapabilitiesForAccess(RADIUS_AUTOMATION_CAPABILITIES, 'user')
  const chatCapabilities = Object.keys(RADIUS_AUTOMATION_CAPABILITIES).filter((name) => name.startsWith('chat.'))
  assert.deepEqual(chatCapabilities.sort(), ['chat.cancel', 'chat.events', 'chat.pull', 'chat.reply', 'chat.send', 'chat.status', 'chat.synced'])
  for (const name of chatCapabilities) {
    assert.equal(agent[name], undefined, name)
    assert.equal(user[name], 1, name)
  }
  assert.equal(agent['tabs.open'], 1)
  for (const verb of ['send', 'events', 'status', 'approve', 'deny', 'cancel', 'synced', 'pull']) {
    assert.equal(isAgentChatCommand(chat(verb, 'conv-1')), true, verb)
  }
  assert.equal(isAgentChatCommand({ resource: 'tab', verb: 'open' }), false)
})
