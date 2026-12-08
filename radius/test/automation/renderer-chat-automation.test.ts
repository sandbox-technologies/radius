import assert from 'node:assert/strict'
import test from 'node:test'

import {
  openAutomationProjectChat,
  sendAutomationChat,
  type ChatAutomationServices,
  type ProjectChatOpenServices,
} from '../../src/renderer/features/tabs/automation/renderer-chat-automation.ts'
import { TabAutomationAdapter } from '../../src/renderer/features/tabs/automation/tab-automation-adapter.ts'
import type { TabManager } from '../../src/renderer/features/tabs/runtime/tab-manager.ts'
import {
  EMPTY_WORKSPACE_SNAPSHOT,
  type TabWorkspaceModel,
} from '../../src/renderer/features/tabs/workspace/tab-workspace-model.ts'
import { NEWTAB_URL } from '../../src/shared/internal-pages/urls.ts'

function services(overrides: Partial<ChatAutomationServices> = {}) {
  const calls: unknown[][] = []
  const value: ChatAutomationServices = {
    attachProject: async (...args) => { calls.push(['attachProject', ...args]); return { status: 'completed' } },
    continueConversation: async (...args) => { calls.push(['continueConversation', ...args]); return 31 },
    createMessageId: () => 'message-1',
    openTab: async (...args) => { calls.push(['openTab', ...args]); return 30 },
    submitInitialMessage: async (options) => {
      calls.push(['submitInitialMessage', options])
      return { browserTabId: 30, chatId: 'conv-new', clientMessageId: 'message-1', ok: true }
    },
    ...overrides,
  }
  return { calls, value }
}

test('a new chat opens a background project tab and hands its first message to the chat queue', async () => {
  const { calls, value } = services()
  const result = await sendAutomationChat({ projectPath: '/Users/me/code/app/', prompt: 'Run the tests' }, value)
  assert.deepEqual(result, { conversationId: 'conv-new', projectPath: '/Users/me/code/app', tabId: 30 })
  assert.deepEqual(calls, [
    // Never active: starting work on a Mac must not take over its screen.
    ['openTab', NEWTAB_URL, { active: false }],
    ['attachProject', 30, '/Users/me/code/app', 'app', { workspaceKind: 'project' }],
    ['submitInitialMessage', {
      browserTabId: 30,
      forceNewConversation: true,
      initialMessage: { clientMessageId: 'message-1', displayText: 'Run the tests', text: 'Run the tests' },
      transitionInPlace: true,
    }],
  ])
})

test('a chosen agent and model travel with the first message', async () => {
  const { calls, value } = services()
  await sendAutomationChat({
    projectPath: '/p', prompt: 'x', runtime: { model: 'gpt-6.1-sol', provider: 'codex-bridge' },
  }, value)
  const submitted = calls.find(([name]) => name === 'submitInitialMessage')?.[1] as { runtime?: unknown }
  assert.deepEqual(submitted.runtime, { model: 'gpt-6.1-sol', provider: 'codex-bridge' })
})

test('each step that fails stops the send and says why', async () => {
  await assert.rejects(
    sendAutomationChat({ projectPath: '/p', prompt: 'x' }, services({ openTab: async () => null }).value),
    { code: 'COMMAND_CONFLICT' },
  )
  const rejected = services({ attachProject: async () => ({ status: 'rejected', message: 'Not a folder.' }) })
  await assert.rejects(
    sendAutomationChat({ projectPath: '/p', prompt: 'x' }, rejected.value),
    { code: 'COMMAND_CONFLICT', message: 'Not a folder.' },
  )
  assert.equal(rejected.calls.some(([name]) => name === 'submitInitialMessage'), false)
  await assert.rejects(
    sendAutomationChat({ projectPath: '/p', prompt: 'x' }, services({
      submitInitialMessage: async () => ({ clientMessageId: 'message-1', error: 'The chat tab could not accept the message.', ok: false }),
    }).value),
    { code: 'COMMAND_CONFLICT', message: 'The chat tab could not accept the message.' },
  )
  await assert.rejects(sendAutomationChat({ prompt: 'x' }, services().value), { code: 'INVALID_REQUEST' })
})

test('continuing a conversation queues the message in its own tab and opens no new one', async () => {
  const { calls, value } = services()
  const result = await sendAutomationChat({ conversationId: 'conv-1', prompt: 'And lint too' }, value)
  assert.deepEqual(result, { conversationId: 'conv-1', projectPath: null, tabId: 31 })
  assert.deepEqual(calls, [['continueConversation', 'conv-1', 'And lint too', 'message-1']])
  await assert.rejects(
    sendAutomationChat({ conversationId: 'conv-gone', prompt: 'x' }, services({ continueConversation: async () => null }).value),
    { code: 'CHAT_NOT_FOUND' },
  )
})

function adapter(sendChat?: ConstructorParameters<typeof TabAutomationAdapter>[0]['sendChat']) {
  const snapshot = { ...EMPTY_WORKSPACE_SNAPSHOT, workspaceRevision: 4, nativeRevision: 7, nativeLayoutRevision: 2 }
  return new TabAutomationAdapter({
    manager: { list: () => [], observedState: () => undefined } as unknown as TabManager,
    navigate: async () => {},
    openTab: async () => null,
    ...(sendChat ? { sendChat } : {}),
    workspaceModel: { getLatest: () => snapshot, getSnapshot: () => snapshot } as unknown as TabWorkspaceModel,
  })
}

test('chat send over automation: validates before it touches the window, and returns public ids', async () => {
  const requests: unknown[] = []
  const live = adapter(async (request) => {
    requests.push(request)
    return { conversationId: 'conv-new', projectPath: '/Users/me/code/app', tabId: 30 }
  })
  const result = await live.execute({
    resource: 'chat', verb: 'send', subject: ' Run the tests ', options: { projectPath: '/Users/me/code/app' },
  }) as Record<string, unknown>
  assert.equal(result.conversationId, 'conv-new')
  assert.equal(result.tabId, 'tab_30')
  assert.deepEqual(requests, [{ projectPath: '/Users/me/code/app', prompt: 'Run the tests' }])

  await live.execute({
    resource: 'chat', verb: 'send', subject: 'x', options: { model: 'gpt-6.1-sol', projectPath: '/p', provider: 'codex-bridge' },
  })
  assert.deepEqual(requests.pop(), { projectPath: '/p', prompt: 'x', runtime: { model: 'gpt-6.1-sol', provider: 'codex-bridge' } })

  for (const command of [
    { resource: 'chat', verb: 'send', subject: 'x', options: { projectPath: '/p', provider: 'codex-bridge' } },
    { resource: 'chat', verb: 'send', subject: 'x', options: { conversationId: 'c', model: 'm', provider: 'p' } },
    { resource: 'chat', verb: 'send', options: { projectPath: '/p' } },
    { resource: 'chat', verb: 'send', subject: 'x' },
    { resource: 'chat', verb: 'send', subject: 'x', options: { projectPath: 'relative/path' } },
  ] as const) {
    await assert.rejects(live.execute(command), { code: 'INVALID_REQUEST' })
  }
  assert.equal(requests.length, 1)
  await assert.rejects(
    adapter().execute({ resource: 'chat', verb: 'send', subject: 'x', options: { projectPath: '/p' } }),
    { code: 'CAPABILITY_UNAVAILABLE' },
  )
  await assert.rejects(live.execute({ resource: 'chat', verb: 'events', subject: 'conv-new' }), { code: 'CAPABILITY_UNAVAILABLE' })
})

const APP_PROJECT = 'project:' + encodeURIComponent('/Users/me/code/app')

function projectChatServices(overrides: Partial<ProjectChatOpenServices> = {}) {
  const calls: unknown[][] = []
  const value: ProjectChatOpenServices = {
    activateTab: (...args) => { calls.push(['activateTab', ...args]) },
    attachProject: async (...args) => { calls.push(['attachProject', ...args]); return { status: 'completed' } },
    groups: () => [
      { id: 'g-app', name: 'app', tabIds: [7], collapsed: false, createdAt: 0, kind: 'project-chat', projectId: APP_PROJECT },
      { id: 'g-other', name: 'other', tabIds: [8], collapsed: false, createdAt: 0, kind: 'project-chat', projectId: 'project:%2Fother' },
      { id: 'g-plain', name: 'plain', tabIds: [9], collapsed: false, createdAt: 0 },
    ],
    nativeGroupId: (groupId) => (groupId === 'g-app' ? 501 : null),
    openTab: async (...args) => { calls.push(['openTab', ...args]); return 40 },
    projectTabExtras: (projectPath) => ({ projectPath }),
    splitWithNewTab: (...args) => { calls.push(['splitWithNewTab', ...args]); return 41 },
    tabMetadata: (projectPath, groupId) => ({ projectPath, groupId }),
    ...overrides,
  }
  return { calls, value }
}

const projectChatRequest = {
  active: true, expectedRevision: 3, keepAnchorActive: false, projectPath: '/Users/me/code/app/',
}

test('tab open --project-path creates the chat inside the project group, attaches it, then shows it', async () => {
  const { calls, value } = projectChatServices()
  assert.equal(await openAutomationProjectChat(projectChatRequest, value), 40)
  assert.deepEqual(calls, [
    // One native create, already in the project's group (native id 501) and
    // already carrying the project, so its first frame is that project's chat.
    ['openTab', NEWTAB_URL, { active: false, expectedRevision: 3, group: 501, tabExtras: { projectPath: '/Users/me/code/app' } }],
    ['attachProject', 40, '/Users/me/code/app', 'app', { workspaceKind: 'project' }],
    // Shown only once it is in its project group, never as a scratch chat.
    ['activateTab', 40],
  ])
})

test('a project without a group yet gets one when the new chat is attached', async () => {
  const { calls, value } = projectChatServices({ groups: () => [] })
  await openAutomationProjectChat(projectChatRequest, value)
  assert.deepEqual(calls[0], ['openTab', NEWTAB_URL, { active: false, expectedRevision: 3, tabExtras: { projectPath: '/Users/me/code/app' } }])
  assert.deepEqual(calls[1], ['attachProject', 40, '/Users/me/code/app', 'app', { workspaceKind: 'project' }])
})

test('tab open --project-path --background never activates the chat', async () => {
  const { calls, value } = projectChatServices()
  await openAutomationProjectChat({ ...projectChatRequest, active: false }, value)
  assert.equal(calls.some(([name]) => name === 'activateTab'), false)
})

test('a project chat split needs an anchor in the same project group', async () => {
  const { calls, value } = projectChatServices()
  assert.equal(await openAutomationProjectChat({
    ...projectChatRequest, anchorTabId: 7, direction: 'right', keepAnchorActive: true, size: 0.4,
  }, value), 41)
  assert.deepEqual(calls, [
    // The pane carries its project and group from the first frame.
    ['splitWithNewTab', 7, NEWTAB_URL, {
      activeTab: 'anchor', expectedRevision: 3,
      metadata: { projectPath: '/Users/me/code/app', groupId: 'g-app' },
      direction: 'right', size: 0.4,
    }],
    ['attachProject', 41, '/Users/me/code/app', 'app', { workspaceKind: 'project' }],
  ])

  for (const anchorTabId of [8, 9, 99]) {
    await assert.rejects(
      openAutomationProjectChat({ ...projectChatRequest, anchorTabId }, projectChatServices().value),
      (error: Error & { code?: string }) => error.code === 'INVALID_SPLIT',
    )
  }
})

test('project split attachment awaits the main creation receipt and does not retry a rejection', async () => {
  let finish!: (id: number) => void
  const gate = new Promise<number>(resolve => { finish = resolve })
  const { calls, value } = projectChatServices({ splitWithNewTab: () => gate })
  const pending = openAutomationProjectChat({ ...projectChatRequest, anchorTabId: 7, direction: 'right' }, value)
  await Promise.resolve(); assert.deepEqual(calls, [])
  finish(41); assert.equal(await pending, 41)
  assert.deepEqual(calls, [['attachProject', 41, '/Users/me/code/app', 'app', { workspaceKind: 'project' }]])
  calls.length = 0
  value.splitWithNewTab = async () => { throw Error('native rejected') }
  await assert.rejects(openAutomationProjectChat({ ...projectChatRequest, anchorTabId: 7 }, value), /native rejected/)
  assert.deepEqual(calls, [])
})

test('a requested group must exist and belong to the project', async () => {
  await assert.rejects(
    openAutomationProjectChat({ ...projectChatRequest, requestedGroupId: 'missing' }, projectChatServices().value),
    (error: Error & { code?: string }) => error.code === 'GROUP_NOT_FOUND',
  )
  await assert.rejects(
    openAutomationProjectChat({ ...projectChatRequest, requestedGroupId: 'g-other' }, projectChatServices().value),
    (error: Error & { code?: string }) => error.code === 'INVALID_REQUEST',
  )
  assert.equal(
    await openAutomationProjectChat({ ...projectChatRequest, requestedGroupId: 'g-app' }, projectChatServices().value),
    40,
  )
})

test('a project chat that cannot be created or attached reports it', async () => {
  assert.equal(
    await openAutomationProjectChat(projectChatRequest, projectChatServices({ openTab: async () => null }).value),
    null,
  )
  const { calls, value } = projectChatServices({
    attachProject: async () => ({ status: 'rejected', message: 'No such folder' }),
  })
  await assert.rejects(openAutomationProjectChat(projectChatRequest, value), /No such folder/)
  assert.equal(calls.some(([name]) => name === 'activateTab'), false)
})
