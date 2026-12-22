import type { BrowserShellChatTurnStartRequest, QueueCommand } from '@shared/chat/contracts'
import { conversationCommitted } from './conversation-changes'
import type { TurnContext } from './turn-host'

type Entry = { request: BrowserShellChatTurnStartRequest; host: TurnContext }
type Result = { ok: boolean; error?: string }

/** A queued send has one owner until the provider accepts it or the user removes it. */
export class TurnQueue {
  private readonly entries = new Map<string, Entry[]>()
  private readonly sending = new Set<string>()

  constructor(
    private readonly active: (id: string) => boolean,
    private readonly deliver: (entry: Entry, steer: boolean) => Promise<Result>,
    private readonly onDrop?: (requestId: string) => void,
  ) {}

  get busy() {
    return this.entries.size > 0 || this.sending.size > 0
  }

  snapshot(id: string) {
    return this.entries.get(id)
  }

  add(request: BrowserShellChatTurnStartRequest, host: TurnContext) {
    if (!request.queue || request.queue.id !== request.requestId) throw Error('Invalid queue entry')
    const id = request.conversationId
    const entries = this.entries.get(id) ?? []
    if (entries.some((e) => e.request.requestId === request.requestId)) return
    this.entries.set(id, [...entries, { request, host }])
    conversationCommitted(id)
    void this.drain(id)
  }

  matches(contains: (cwd: string) => boolean, remove = false) {
    let found = false
    for (const [id, entries] of this.entries) {
      for (const entry of entries) {
        if (!contains(entry.host.cwd)) continue
        found = true
        if (remove) this.drop(id, entry)
      }
    }
    return found
  }

  private drop(id: string, entry: Entry, started = false) {
    const entries = this.entries.get(id)
    if (!entries?.includes(entry)) return
    const remaining = entries.filter((item) => item !== entry)
    if (remaining.length) this.entries.set(id, remaining)
    else this.entries.delete(id)
    if (!started) this.onDrop?.(entry.request.requestId)
    conversationCommitted(id)
  }

  async update(command: QueueCommand) {
    const id = command.conversationId
    const entries = this.entries.get(id) ?? []
    if (command.action === 'clear') {
      for (const entry of entries) this.drop(id, entry)
      return
    }
    const entry = entries.find((e) => e.request.requestId === command.id)
    if (!entry) return { ok: false, error: 'Message is no longer queued.' }
    if (command.action === 'remove') {
      this.drop(id, entry)
      void this.drain(id)
      return
    }
    if (!entry.request.queue?.steerBlockedReason && this.active(id)) {
      const result = await this.drain(id, entry)
      if (result) return result
    }
    return { ok: false, error: 'Message could not be steered.' }
  }

  async drain(id: string, steer?: Entry) {
    const entry = steer ?? this.entries.get(id)?.[0]
    if (!entry || this.sending.has(id) || (!steer && this.active(id))) return
    this.sending.add(id)
    let result: Result
    try {
      result = await this.deliver(entry, !!steer)
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) }
    } finally {
      this.sending.delete(id)
    }
    if (result.ok) this.drop(id, entry, !steer)
    else {
      const entries = this.entries.get(id)
      if (entries?.includes(entry) && entry.request.queue) {
        entry.request.queue.steerError = result.error ?? 'Message delivery failed.'
        this.entries.set(id, [...entries])
        conversationCommitted(id)
        if (!steer) return result
      }
    }
    // Completion may have arrived while awaiting a steer acknowledgement.
    if (!this.active(id)) void this.drain(id)
    return result
  }
}
