import test from 'node:test'
import assert from 'node:assert/strict'

import { subscribeChatTurnStream } from '../../src/renderer/features/radius-core-surfaces/host-api-dispatch.ts'
import {
  installRadiusCoreSurfaceHostApiBridge,
  setRadiusCoreSurfaceChatConversationScope,
} from '../../src/renderer/features/radius-core-surfaces/host-api-bridge'
import type { BrowserShellChatTurnEventsPayload } from '../../src/shared/chat/contracts'

type SubscribeResponse = { ok: boolean; active: boolean; subscriptionId?: string }
type ControlAttachResponse = { ok: boolean; active: boolean; attachmentId?: string }

function installBrowserShellStub({
  subscribe = async (): Promise<SubscribeResponse> => ({
    ok: true,
    active: true,
    subscriptionId: 'sub-1',
  }),
  attach = async (): Promise<ControlAttachResponse> => ({
    ok: true,
    active: true,
    attachmentId: 'control-1',
  }),
}: {
  subscribe?: () => Promise<SubscribeResponse>
  attach?: () => Promise<ControlAttachResponse>
} = {}) {
  const calls = {
    subscribe: 0,
    unsubscribe: [] as Array<{ turnId: string; conversationId: string; subscriptionId?: string }>,
    attach: 0,
    detach: [] as Array<{
      turnId: string
      conversationId: string
      surfaceId: string
      attachmentId: string
    }>,
    offEvents: 0,
    offEnd: 0,
  }
  const shell = {
    onChatTurnEvents: () => () => { calls.offEvents += 1 },
    onChatTurnEnd: () => () => { calls.offEnd += 1 },
    chatTurnSubscribe: () => { calls.subscribe += 1; return subscribe() },
    chatTurnUnsubscribe: (request: { turnId: string; conversationId: string; subscriptionId?: string }) => {
      calls.unsubscribe.push(request)
    },
    chatTurnControlAttach: () => { calls.attach += 1; return attach() },
    chatTurnControlDetach: (request: {
      turnId: string
      conversationId: string
      surfaceId: string
      attachmentId: string
    }) => {
      calls.detach.push(request)
    },
  }
  ;(globalThis as { window?: unknown }).window = { browserShell: shell }
  return calls
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

test('platform delivery flushes before end and drops pending envelopes on scope and document release', async () => {
  installBrowserShellStub()
  type Host = Parameters<typeof installRadiusCoreSurfaceHostApiBridge>[0]
  type Platform = Parameters<NonNullable<NonNullable<Host['platformApis']>['install']>>[0]
  let platform!: Platform
  let events!: (payload: BrowserShellChatTurnEventsPayload) => void
  let end!: () => void
  window.browserShell.onChatTurnEvents = (_, fn) => { events = fn; return () => {} }
  window.browserShell.onChatTurnEnd = (_, fn) => { end = () => fn({ ok: true }); return () => {} }
  const host = {
    id: 97, url: 'radius://chat/?id=conversation-own',
    lifecycleVisibility: 'hidden', pageVisible: false, boundToViewport: false, viewportVisible: false,
    observeState: () => () => {},
    internalPages: { postMessage: () => {} },
    platformApis: { install: (options: Platform) => { platform = options; return () => {} } },
  } as unknown as Host
  const cleanup = installRadiusCoreSurfaceHostApiBridge(host)
  assert(platform.resolveContext && platform.subscribe)
  const context = await platform.resolveContext({ webContents: host, page: null })
  assert(context)
  const out: unknown[] = []
  const receive = (p: unknown) => out.push(p)
  const offEnd = platform.subscribe('agent.turnEnd', ['t'], receive, context)
  const offEvents = platform.subscribe('agent.turnEvents', ['t'], receive, context)
  const delta: BrowserShellChatTurnEventsPayload = { turnId: 't', events: [{
    protocol: 'radius.agent.event', version: 1, conversationId: 'conversation-own', runId: 'r',
    turnId: 't', seq: 1, eventId: '1', createdAt: 1, source: 'pi', payload: { text: 'x' }, kind: 'message.delta',
  }] }
  try {
    events(delta)
    assert.equal(out.length, 0)
    setRadiusCoreSurfaceChatConversationScope(host, null)
    events(delta)
    setRadiusCoreSurfaceChatConversationScope(host, 'conversation-own')
    events(delta)
    end()
    assert.deepEqual(out, [delta, { ok: true }])
    events(delta)
    offEvents?.()
    end()
    assert.equal(out.length, 3)
  } finally {
    offEvents?.()
    offEnd?.()
    cleanup()
  }
})

test('a visible surface releases its observer and control attachments exactly once', async () => {
  const calls = installBrowserShellStub()
  const cleanup = subscribeChatTurnStream(
    'events',
    'turn-1',
    'conversation-own',
    () => {},
    'radius-core:7',
  )
  await tick()
  assert.equal(calls.subscribe, 1)
  assert.equal(calls.attach, 1)
  cleanup()
  cleanup()
  assert.deepEqual(calls.unsubscribe, [{
    turnId: 'turn-1',
    conversationId: 'conversation-own',
    subscriptionId: 'sub-1',
  }])
  assert.deepEqual(calls.detach, [{
    turnId: 'turn-1',
    conversationId: 'conversation-own',
    surfaceId: 'radius-core:7',
    attachmentId: 'control-1',
  }])
  assert.equal(calls.offEvents, 1)
})

test('event and end observers share one control attachment for the same surface', async () => {
  let subscription = 0
  const calls = installBrowserShellStub({
    subscribe: async () => ({
      ok: true,
      active: true,
      subscriptionId: `sub-${++subscription}`,
    }),
  })
  const cleanupEvents = subscribeChatTurnStream(
    'events',
    'turn-1',
    'conversation-own',
    () => {},
    'radius-core:7',
  )
  const cleanupEnd = subscribeChatTurnStream(
    'end',
    'turn-1',
    'conversation-own',
    () => {},
    'radius-core:7',
  )
  await tick()
  assert.equal(calls.subscribe, 2)
  assert.equal(calls.attach, 1)

  cleanupEvents()
  assert.equal(calls.detach.length, 0)
  cleanupEnd()
  assert.equal(calls.detach.length, 1)
})

test('an observer without a visible surface never attaches browser control', async () => {
  const calls = installBrowserShellStub()
  const cleanup = subscribeChatTurnStream('events', 'turn-1', 'conversation-own', () => {})
  await tick()
  assert.equal(calls.subscribe, 1)
  assert.equal(calls.attach, 0)
  cleanup()
  assert.equal(calls.detach.length, 0)
})

test('denied or ended observer and control requests are never detached', async () => {
  const denied = installBrowserShellStub({
    subscribe: async () => ({ ok: false, active: false }),
    attach: async () => ({ ok: false, active: false }),
  })
  const cleanupDenied = subscribeChatTurnStream(
    'end',
    'turn-1',
    'conversation-own',
    () => {},
    'radius-core:8',
  )
  await tick()
  cleanupDenied()
  assert.equal(denied.unsubscribe.length, 0)
  assert.equal(denied.detach.length, 0)

  const ended = installBrowserShellStub({
    subscribe: async () => ({ ok: true, active: false }),
    attach: async () => ({ ok: true, active: false }),
  })
  const cleanupEnded = subscribeChatTurnStream(
    'events',
    'turn-2',
    'conversation-own',
    () => {},
    'radius-core:9',
  )
  await tick()
  cleanupEnded()
  assert.equal(ended.unsubscribe.length, 0)
  assert.equal(ended.detach.length, 0)
})

test('unmount before acknowledgements releases both late-granted attachments', async () => {
  const calls = installBrowserShellStub({
    subscribe: async () => ({
      ok: true,
      active: true,
      subscriptionId: 'sub-late',
    }),
    attach: async () => ({
      ok: true,
      active: true,
      attachmentId: 'control-late',
    }),
  })
  const cleanup = subscribeChatTurnStream(
    'events',
    'turn-1',
    'conversation-own',
    () => {},
    'radius-core:10',
  )
  cleanup()
  assert.equal(calls.unsubscribe.length, 0)
  assert.equal(calls.detach.length, 0)
  await tick()
  assert.equal(calls.unsubscribe.length, 1)
  assert.equal(calls.detach.length, 1)
})
