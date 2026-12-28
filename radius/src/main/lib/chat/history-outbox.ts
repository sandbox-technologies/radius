import type { CloudHistoryStatus } from '@inspector/contracts/cloud-history'
import { ensureAgentChatSchema, openAgentChatDatabase, type AgentChatDatabase } from './chat-sqlite'
import { turnText } from './provider-history'

export type HistoryAttention = { id: string; text: string }
export type HistoryReceipt = { conversationId: string; turnId: string; changedAt: number }
export type HistoryReport = HistoryReceipt & (
  | { deleted: true }
  | {
      deleted: false
      agent: string
      cwd: string
      status: CloudHistoryStatus
      title: string
      attention: HistoryAttention | null
      replacesFrom: number | null
      remoteHost: string | null
      index: number
      user: string
      assistant: string
    }
)

/** What the person is being asked, in one line. */
export function attentionFor(
  id: string, pending: { toolName?: string; request?: unknown },
): HistoryAttention {
  const request = (pending.request ?? {}) as { summary?: unknown; questions?: Array<{ question?: unknown }> }
  const text = [request.questions?.[0]?.question, request.summary, pending.toolName && `Approve ${pending.toolName}`]
    .find((value): value is string => typeof value === 'string' && Boolean(value.trim())) ?? 'Waiting for your answer'
  return { id, text: text.trim() }
}

/**
 * The turns the person's Radius account has not been told about yet. radiusd
 * records them, so a turn that ends while the app is closed or offline is sent
 * later. A row holds the latest status only; the text stays in the journal and
 * is read when the row is sent.
 */
export class HistoryOutbox {
  constructor(private readonly db: AgentChatDatabase = openAgentChatDatabase()) {
    ensureAgentChatSchema(db)
  }

  record(turn: {
    conversationId: string
    turnId: string
    agent: string
    cwd: string
    status: CloudHistoryStatus
    attention: HistoryAttention | null
    replacesFrom: number | null
  }): void {
    this.db.prepare(`
      INSERT INTO chat_history_outbox (conversation_id, turn_id, status, agent, cwd, attention_json, replaces_from, changed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (conversation_id, turn_id) DO UPDATE SET status = excluded.status, attention_json = excluded.attention_json,
        replaces_from = COALESCE(replaces_from, excluded.replaces_from), changed_at = excluded.changed_at
    `).run(turn.conversationId, turn.turnId, turn.status, turn.agent, turn.cwd,
      turn.attention && JSON.stringify(turn.attention), turn.replacesFrom, this.nextTime())
  }

  pending(limit: number): HistoryReport[] {
    const rows = this.db.prepare(`
      SELECT o.*, t.active_turn_index, t.remote_host, c.label
      FROM chat_history_outbox o
      LEFT JOIN turns t ON t.id = o.turn_id
      LEFT JOIN chat_conversations c ON c.conversation_id = o.conversation_id
      WHERE o.status <> 'synced' ORDER BY o.changed_at LIMIT ?
    `).all(limit) as Array<{
      conversation_id: string; turn_id: string; status: string; agent: string; cwd: string; attention_json: string | null
      replaces_from: number | null; changed_at: number; active_turn_index: number | null; remote_host: string | null; label: string | null
    }>
    const reports: HistoryReport[] = []
    for (const row of rows) {
      const receipt = { conversationId: row.conversation_id, turnId: row.turn_id, changedAt: row.changed_at }
      if (row.status === 'deleted') {
        reports.push({ ...receipt, deleted: true })
      } else if (row.active_turn_index === null) {
        // An edit removed the turn. The turn that replaced it reports that.
        this.acknowledge(receipt)
      } else {
        reports.push({
          ...receipt, deleted: false, agent: row.agent, cwd: row.cwd, status: row.status as CloudHistoryStatus,
          title: row.label ?? '', attention: row.attention_json ? JSON.parse(row.attention_json) as HistoryAttention : null,
          replacesFrom: row.replaces_from, remoteHost: row.remote_host, index: row.active_turn_index,
          ...turnText(this.db, row.turn_id),
        })
      }
    }
    return reports
  }

  /** A change made while its report was on the way keeps its row. */
  acknowledge({ conversationId, turnId, changedAt }: HistoryReceipt): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM chat_history_outbox WHERE conversation_id = ? AND turn_id = ? AND changed_at = ?')
        .run(conversationId, turnId, changedAt)
      if (!turnId) return
      this.db.prepare(`INSERT INTO chat_history_outbox (conversation_id, turn_id, status, changed_at)
        VALUES (?, '', 'synced', ?) ON CONFLICT DO NOTHING`).run(conversationId, changedAt)
    })()
  }

  discard(): void {
    this.db.prepare("DELETE FROM chat_history_outbox WHERE turn_id <> ''").run()
  }

  deleteChat(conversationId: string): void {
    this.db.transaction(() => {
      // A report may be on its way right now, so unsent turns count as synced too.
      const known = this.db.prepare('SELECT 1 FROM chat_history_outbox WHERE conversation_id = ? LIMIT 1').get(conversationId)
      if (!known) return
      this.db.prepare('DELETE FROM chat_history_outbox WHERE conversation_id = ?').run(conversationId)
      this.db.prepare(`INSERT INTO chat_history_outbox (conversation_id, turn_id, status, changed_at) VALUES (?, '', 'deleted', ?)`)
        .run(conversationId, this.nextTime())
    })()
  }

  /** Strictly increasing, so order and receipts hold within one millisecond. */
  private nextTime(): number {
    const { last } = this.db.prepare('SELECT MAX(changed_at) AS last FROM chat_history_outbox').get() as { last: number | null }
    return Math.max(Date.now(), (last ?? 0) + 1)
  }
}
