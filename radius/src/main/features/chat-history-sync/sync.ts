import {
  CLOUD_HISTORY_MAX_TEXT_CHARS, redactSecrets,
  type CloudHistoryDeleteRequest, type CloudHistoryPushRequest,
} from '@inspector/contracts/cloud-history'
import type { ChatStorage } from '../../lib/chat/chat-storage-contracts'
import type { HistoryReport } from '../../lib/chat/history-outbox'

type Outbox = Pick<ChatStorage, 'pendingHistory' | 'acknowledgeHistory' | 'discardHistory'>

export interface HistorySyncDeps {
  outbox: Outbox
  /** Null while sync cannot run: no account, or a build without sign-in. */
  connection(): Promise<{ url: string; token: string } | null>
  enabled(): boolean
  machine: { id: string; name: string }
  project(cwd: string): Promise<{ key: string; branch: string | null }>
  fetch?: typeof fetch
}

const BATCH = 20
const MIN_RETRY_MS = 5_000
const MAX_RETRY_MS = 10 * 60_000

/** Redacted here, before anything leaves this Mac. A long reply keeps its end, where the result is. */
function clean(text: string, max: number, keep: 'start' | 'end' = 'start'): string {
  const safe = redactSecrets(text)
  if (safe.length <= max) return safe
  return keep === 'start' ? `${safe.slice(0, max - 1)}…` : `…${safe.slice(1 - max)}`
}

export function createHistorySync(deps: HistorySyncDeps) {
  const send = deps.fetch ?? fetch
  let running: Promise<void> | undefined
  let again = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let retryMs = MIN_RETRY_MS

  async function toRequest(report: Extract<HistoryReport, { deleted: false }>): Promise<CloudHistoryPushRequest> {
    const project = await deps.project(report.cwd)
    return {
      version: 1,
      chatId: report.conversationId,
      agent: report.agent === 'codex-bridge' ? 'codex' : report.agent,
      title: clean(report.title, 200),
      projectKey: project.key,
      branch: project.branch?.slice(0, 255) ?? null,
      machineId: deps.machine.id,
      machineName: (report.remoteHost ?? deps.machine.name).slice(0, 64),
      status: report.status,
      statusAtMs: report.changedAt,
      turn: {
        turnId: report.turnId,
        index: report.index,
        user: clean(report.user, CLOUD_HISTORY_MAX_TEXT_CHARS),
        assistant: clean(report.assistant, CLOUD_HISTORY_MAX_TEXT_CHARS, 'end'),
      },
      attention: report.attention && { id: report.attention.id, text: clean(report.attention.text, 1_000) },
      replacesFromIndex: report.replacesFrom,
    }
  }

  /** False means try later. A report the server calls malformed is dropped, so it cannot block the rest. */
  async function deliver(connection: { url: string; token: string }, report: HistoryReport): Promise<boolean> {
    const [path, body]: [string, CloudHistoryPushRequest | CloudHistoryDeleteRequest] = report.deleted
      ? ['delete', { version: 1, chatId: report.conversationId }]
      : ['push', await toRequest(report)]
    const response = await send(`${connection.url}/v1/history/${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${connection.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
    if (response.status === 400 || response.status === 413) {
      console.warn(`[history-sync] Report rejected (${response.status})`)
      return true
    }
    return response.ok
  }

  async function drain(): Promise<boolean> {
    if (!deps.enabled()) await deps.outbox.discardHistory()
    let reports = await deps.outbox.pendingHistory(BATCH)
    if (!reports.length) return true
    const connection = await deps.connection()
    if (!connection) return false
    while (reports.length) {
      for (const report of reports) {
        if (!report.deleted && !deps.enabled()) continue
        if (!(await deliver(connection, report))) return false
        const { conversationId, turnId, changedAt } = report
        await deps.outbox.acknowledgeHistory({ conversationId, turnId, changedAt })
      }
      if (!deps.enabled()) await deps.outbox.discardHistory()
      reports = await deps.outbox.pendingHistory(BATCH)
    }
    return true
  }

  function schedule(ms: number): void {
    clearTimeout(timer)
    timer = setTimeout(run, ms)
    timer.unref?.()
  }

  function run(): void {
    clearTimeout(timer)
    if (running) {
      again = true
      return
    }
    running = drain().catch(() => false).then((done) => {
      running = undefined
      retryMs = done ? MIN_RETRY_MS : Math.min(retryMs * 2, MAX_RETRY_MS)
      if (!done) schedule(retryMs)
      else if (again) schedule(0)
      again = false
    })
  }

  return {
    /** The outbox, the setting or the account changed. */
    changed(): void {
      // Turn events come in bursts; one pass sends them all.
      if (!running) schedule(250)
      else again = true
    },
    async settled(): Promise<void> { while (running) await running },
    stop(): void { clearTimeout(timer) },
  }
}
