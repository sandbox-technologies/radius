import test from 'node:test'
import assert from 'node:assert/strict'
import { createChatDeliveryReporter, setChatDeliveryReporter } from '../../src/shared/observability/chat-delivery-diagnostics'
import { getRadiusCoreSurfaceAllowedHostChannels } from '../../src/shared/radius-core-surfaces/capabilities'
import type { RadiusCoreSurfaceName } from '../../src/shared/radius-core-surfaces/manifest'
import { buildRadiusCoreSurfaceUrl } from '../../src/shared/radius-core-surfaces/urls'

import {
  dispatchDomEventInWebContents,
  fanOutInternalPageMessage,
  runInWebContents,
  type NewtabHostWebContents,
} from '../../src/renderer/features/tabs/internal-pages/newtab-host-bridge-helpers.ts'

interface FakeWebContents {
  executed: string[]
  postMessages: Array<{ channel: string; payload: unknown }>
  sendCalls: Array<{ channel: string; payload: unknown }>
  legacyCalls: Array<{ channel: string; payload: unknown }>
  wc: NewtabHostWebContents
}

test('missing ready-manifest channels report immediately without payloads or fallback delivery', () => {
  const fake = makeFakeWebContents()
  fake.wc.internalPages!.getInfo = () => ({ allowedEmbedderChannels: ['chat:snapshot'] })
  const issues: unknown[] = []
  const restore = setChatDeliveryReporter(createChatDeliveryReporter({
    captureMessage: (message, context) => issues.push({ message, ...context }),
  }))
  try {
    for (let i = 0; i < 3; i++) fanOutInternalPageMessage(fake.wc, 'newtab:start-chat-result', {
      clientMessageId: 'reply-1', text: 'private answer', attachment: '/private/file',
    })
    assert.equal(issues.length, 1, 'retry diagnostics are rate limited')
    assert.match(JSON.stringify(issues), /bridge.channel_not_allowed/)
    assert.match(JSON.stringify(issues), /reply-1/)
    assert.ok(!JSON.stringify(issues).includes('private'))
    assert.equal(fake.postMessages.length, 3, 'native remains authoritative if document metadata changes')
    assert.equal(fake.executed.length, 0)
    assert.equal(fake.sendCalls.length, 0)
  } finally { restore() }
})

test('a channel only other surfaces take is not a rejection on the surface it was offered to', () => {
  const stagesFor = (surface: RadiusCoreSurfaceName, channel: string, allowed: readonly string[]) => {
    const fake = makeFakeWebContents()
    fake.wc.internalPages!.getInfo = () => ({
      url: buildRadiusCoreSurfaceUrl(surface, { query: { path: '/tmp/a.ts' } }),
      allowedEmbedderChannels: [...allowed],
    })
    const stages: string[] = []
    const restore = setChatDeliveryReporter(stage => stages.push(stage))
    try { fanOutInternalPageMessage(fake.wc, channel, {}) } finally { restore() }
    assert.equal(fake.postMessages.length, 1, 'native delivery is still attempted')
    return stages
  }
  // The host offers these two to whichever tab is active or focused.
  for (const surface of ['terminal', 'diffs', 'files'] as const) {
    const allowed = getRadiusCoreSurfaceAllowedHostChannels(surface)
    for (const channel of ['newtab:focus-intent', 'project-branches:updated']) {
      assert.ok(!allowed.includes(channel))
      assert.deepEqual(stagesFor(surface, channel, allowed), [], `${surface} ${channel}`)
    }
    assert.deepEqual(stagesFor(surface, 'fixture:forbidden', allowed), ['bridge.channel_not_allowed'],
      'a channel no surface declares is still reported')
  }
  // A chat or new tab page whose ready manifest lost one of its own channels
  // is the drift this diagnostic exists for.
  for (const surface of ['chat', 'newtab'] as const) {
    const channel = 'project-branches:updated'
    const allowed = getRadiusCoreSurfaceAllowedHostChannels(surface).filter(entry => entry !== channel)
    assert.deepEqual(stagesFor(surface, channel, allowed), ['bridge.channel_not_allowed'], surface)
  }
})

test('unready metadata does not misdiagnose the native readiness queue as rejection', () => {
  const fake = makeFakeWebContents()
  fake.wc.internalPages!.getInfo = () => null
  const events: string[] = []
  const restore = setChatDeliveryReporter(stage => events.push(stage))
  try {
    fanOutInternalPageMessage(fake.wc, 'newtab:start-chat-result', { clientMessageId: 'reply' })
    assert.equal(fake.postMessages.length, 1)
    assert.deepEqual(events, [], 'readiness is not rejection')
  } finally { restore() }
})

test('native send exceptions retain their behavior and have distinct diagnostics', () => {
  const fake = makeFakeWebContents()
  const failure = new Error('private native exception')
  fake.wc.internalPages!.postMessage = () => { throw failure }
  const events: unknown[] = []
  const restore = setChatDeliveryReporter((stage, context) => events.push({ stage, context }))
  try {
    assert.throws(() => fanOutInternalPageMessage(fake.wc, 'newtab:start-chat-result', {}), error => error === failure)
    assert.match(JSON.stringify(events), /bridge.send_failed/)
    assert.ok(!JSON.stringify(events).includes('private'))
    assert.equal(fake.executed.length, 0)
  } finally { restore() }
})

function makeFakeWebContents(options: {
  executesScripts?: boolean
  hasInternalPagesPostMessage?: boolean
  hasInternalPagesSend?: boolean
  hasLegacySend?: boolean
  rejectScripts?: boolean
} = {}): FakeWebContents {
  const {
    executesScripts = true,
    hasInternalPagesPostMessage = true,
    hasInternalPagesSend = true,
    hasLegacySend = true,
    rejectScripts = false,
  } = options
  const executed: string[] = []
  const postMessages: Array<{ channel: string; payload: unknown }> = []
  const sendCalls: Array<{ channel: string; payload: unknown }> = []
  const legacyCalls: Array<{ channel: string; payload: unknown }> = []

  const internalPages: NonNullable<NewtabHostWebContents['internalPages']> = {}
  if (hasInternalPagesPostMessage) {
    internalPages.postMessage = (channel, payload) => {
      postMessages.push({ channel, payload })
    }
  }
  if (hasInternalPagesSend) {
    internalPages.send = (channel, payload) => {
      sendCalls.push({ channel, payload })
    }
  }

  const wc: NewtabHostWebContents = {
    id: 1,
    url: 'radius://newtab/',
    loadURL: () => {},
    internalPages,
    sendToInternalPage: hasLegacySend
      ? (channel, payload) => legacyCalls.push({ channel, payload })
      : undefined,
  } as unknown as NewtabHostWebContents

  if (executesScripts) {
    wc.executeJavaScript = async <T = unknown>(code: string): Promise<T> => {
      executed.push(code)
      if (rejectScripts) throw new Error('boom')
      return true as unknown as T
    }
  }

  return { executed, postMessages, sendCalls, legacyCalls, wc }
}

test('runInWebContents returns false when executeJavaScript is absent', async () => {
  const fake = makeFakeWebContents({ executesScripts: false })
  const ok = await runInWebContents(fake.wc, '1+1')
  assert.equal(ok, false)
})

test('runInWebContents catches script rejections and returns false', async () => {
  const fake = makeFakeWebContents({ rejectScripts: true })
  const ok = await runInWebContents(fake.wc, '1+1')
  assert.equal(ok, false)
})

test('runInWebContents returns true on resolved boolean ack', async () => {
  const fake = makeFakeWebContents()
  const ok = await runInWebContents(fake.wc, 'noop;')
  assert.equal(ok, true)
  assert.equal(fake.executed[0], 'noop;')
})

test('dispatchDomEventInWebContents JSON-escapes the event name and detail', async () => {
  const fake = makeFakeWebContents()
  const ok = await dispatchDomEventInWebContents(fake.wc, 'event/with quotes', {
    payload: 'value "with" quotes',
  })
  assert.equal(ok, true)
  assert.equal(fake.executed.length, 1)
  const code = fake.executed[0]
  assert.match(code, /new CustomEvent\("event\/with quotes",/)
  assert.match(code, /"payload":"value \\"with\\" quotes"/)
})

test('dispatchDomEventInWebContents returns false when executeJavaScript is absent', async () => {
  const fake = makeFakeWebContents({ executesScripts: false })
  const ok = await dispatchDomEventInWebContents(fake.wc, 'evt', {})
  assert.equal(ok, false)
})

test('dispatchDomEventInWebContents returns false when the snippet rejects', async () => {
  const fake = makeFakeWebContents({ rejectScripts: true })
  const ok = await dispatchDomEventInWebContents(fake.wc, 'evt', {})
  assert.equal(ok, false)
})

test('fanOutInternalPageMessage delivers once through the native bridge when it exists', () => {
  const fake = makeFakeWebContents()
  fanOutInternalPageMessage(fake.wc, 'chan:test', { hello: 'world' })
  assert.deepEqual(fake.postMessages, [{ channel: 'chan:test', payload: { hello: 'world' } }])
  // The native bridge queues until the document handshake and fences on
  // document identity; a second executeJavaScript dispatch would make the page
  // parse every payload twice.
  assert.equal(fake.sendCalls.length, 0)
  assert.equal(fake.legacyCalls.length, 0)
  assert.equal(fake.executed.length, 0)
})

test('fanOutInternalPageMessage falls back to every legacy sink without the native bridge', () => {
  const fake = makeFakeWebContents({ hasInternalPagesPostMessage: false })
  fanOutInternalPageMessage(fake.wc, 'chan:test', { hello: 'world' })
  assert.equal(fake.postMessages.length, 0)
  assert.deepEqual(fake.sendCalls, [{ channel: 'chan:test', payload: { hello: 'world' } }])
  assert.deepEqual(fake.legacyCalls, [{ channel: 'chan:test', payload: { hello: 'world' } }])
  assert.equal(fake.executed.length, 1)
  assert.match(fake.executed[0], /window\.__dispatchContentViewPageMessage/)
  assert.match(fake.executed[0], /"chan:test"/)
  assert.match(fake.executed[0], /"hello":"world"/)
})

test('fanOutInternalPageMessage still uses the page dispatcher when no native sinks exist', () => {
  const fake = makeFakeWebContents({
    hasInternalPagesPostMessage: false,
    hasInternalPagesSend: false,
    hasLegacySend: false,
  })
  fanOutInternalPageMessage(fake.wc, 'chan:test', { hello: 'world' })
  assert.equal(fake.postMessages.length, 0)
  assert.equal(fake.sendCalls.length, 0)
  assert.equal(fake.legacyCalls.length, 0)
  assert.equal(fake.executed.length, 1)
})

test('fanOutInternalPageMessage skips missing sinks individually', () => {
  const fake = makeFakeWebContents({
    hasInternalPagesPostMessage: false,
    hasInternalPagesSend: true,
    hasLegacySend: false,
  })
  fanOutInternalPageMessage(fake.wc, 'chan:test', { hello: 'world' })
  assert.equal(fake.postMessages.length, 0)
  assert.equal(fake.sendCalls.length, 1)
  assert.equal(fake.legacyCalls.length, 0)
})
