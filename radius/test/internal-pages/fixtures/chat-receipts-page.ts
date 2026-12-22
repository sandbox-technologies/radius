import { FirstChatSubmit } from '../../../src/renderer/internal-pages/chat/first-chat-submit'
import { setChatDeliveryReporter } from '../../../src/shared/observability/chat-delivery-diagnostics'
import type { NewtabStartChatResult } from '../../../src/shared/internal-pages/newtab-commands'
import type {} from '../../../src/renderer/lib/internal-pages/types'

const bridge = window.contentViewPage!
const outbox = new FirstChatSubmit(100, 1_500)
const state = { received: [] as Array<{ channel: string; sequence?: number }>,
  first: 'idle', events: [] as string[] }
setChatDeliveryReporter(stage => state.events.push(stage))
for (const channel of new Set([...bridge.info.allowedEmbedderChannels,
  'newtab:start-chat-result', 'chat:visibility-state', 'fixture:forbidden'])) {
  bridge.onMessage(channel, (payload: unknown) => {
    const fixture = payload as { sequence?: number; active?: boolean; confirmedIds?: string[] }
    state.received.push({ channel, sequence: fixture?.sequence })
    if (channel === 'newtab:start-chat-result') outbox.settle(payload as NewtabStartChatResult)
    if (channel === 'chat:visibility-state' && fixture.active) outbox.finishStarting()
    if (channel === 'chat:snapshot' && fixture.confirmedIds) {
      outbox.reconcile(new Set(fixture.confirmedIds), 'fixture-chat', 1)
    }
  })
}
Object.assign(window, { fixture: {
  state,
  sendAll() {
    for (const channel of [...bridge.info.allowedPageChannels, 'fixture:forbidden']) {
      bridge.postMessage(channel, { fixture: true })
    }
    bridge.postMessage('radius-api:ready-request', { barrier: true })
  },
  startFirst() {
    state.first = 'pending'
    void outbox.submit({ clientMessageId: 'first', prompt: 'synthetic fixture' }, payload =>
      bridge.postMessage('newtab:start-chat', payload)).then(result => {
      state.first = result.ok ? 'accepted' : 'failed'
    })
  },
  status() { return { ...state, starting: outbox.getIsStarting(), pending: outbox.pendingClientMessageId ?? null } },
} })
