import * as chatCore from '@inspector/chat-core'
import * as canonical from '@inspector/chat-core/agent/canonical-radius-events'
import type { RuntimeAgentCanonicalEventInput } from '../agent-runtime/extensions/types.ts'
import { unwrapModuleNamespace } from '../module-interop.ts'

const { RadiusAgentEventReducer } = unwrapModuleNamespace(chatCore)
const { createCanonicalRadiusAgentEvent } = unwrapModuleNamespace(canonical)

// Child runs persist their final items, not a SQLite event journal. Both
// providers can retract earlier messages, so keep the ordered inputs only
// for the lifetime of the live child, without provider wire frames.
export class SubagentStream {
  private readonly journal: canonical.CanonicalRadiusAgentEvent[] = []
  private readonly reducer = new RadiusAgentEventReducer()
  constructor(private readonly conversationId: string, private readonly runId: string) {}

  append(events: RuntimeAgentCanonicalEventInput[], isStreaming: boolean, createdAt = Date.now(), turnId = this.runId) {
    const batch = events.map((event, index) => createCanonicalRadiusAgentEvent({
      ...event, raw: undefined, conversationId: this.conversationId, runId: this.runId, turnId,
      seq: this.journal.length + index + 1, createdAt,
    }))
    this.journal.push(...batch)
    return this.reducer.apply(batch, { isStreaming, readJournal: () => this.journal })
  }

  getState() {
    return this.reducer.getState()
  }
}
