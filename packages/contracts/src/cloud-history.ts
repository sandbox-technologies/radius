/**
 * Radius chat history: what the desktop reports for every agent's turns, and
 * what the ChatGPT plugin reads back. One shape for all agents, taken from the
 * canonical turn, never from an agent's own transcript format.
 */
export const CLOUD_HISTORY_STATUSES = ['working', 'needs_input', 'finished', 'failed', 'stopped'] as const
export type CloudHistoryStatus = (typeof CLOUD_HISTORY_STATUSES)[number]

export const CLOUD_HISTORY_MAX_TEXT_CHARS = 64_000

export type CloudHistoryTurn = {
  turnId: string
  /** Position in the chat. Several turns can share one. */
  index: number
  user: string
  assistant: string
}

export type CloudHistoryPushRequest = {
  version: 1
  chatId: string
  /** `codex`, `claude-code`, `cursor`, `opencode`, ... */
  agent: string
  title: string
  projectKey: string
  branch: string | null
  machineId: string
  machineName: string
  status: CloudHistoryStatus
  /** When the status changed. An older report never overwrites a newer one. */
  statusAtMs: number
  /** The turn this report is about. */
  turn: CloudHistoryTurn
  /** What the agent is waiting for; only with `needs_input`. */
  attention: { id: string; text: string } | null
  /** An edited message removes the turns from this position on. */
  replacesFromIndex: number | null
}

export type CloudHistoryDeleteRequest = { version: 1; chatId: string } | { version: 1; all: true }

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u
const AGENT = /^[a-z0-9][a-z0-9._-]{0,63}$/u
const PROJECT_KEY = /^[a-z0-9._/-]{1,200}$/u

function fail(field: string): never {
  throw new Error(`invalid_${field}`)
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(field)
  return value as Record<string, unknown>
}

function match(value: unknown, pattern: RegExp, field: string): string {
  return typeof value === 'string' && pattern.test(value) ? value : fail(field)
}

function text(value: unknown, max: number, field: string, required = false): string {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) fail(field)
  // Postgres text and JSON cannot hold NUL.
  return (value as string).replaceAll('\0', '')
}

function whole(value: unknown, field: string): number {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : fail(field)
}

export function parseCloudHistoryPushRequest(value: unknown): CloudHistoryPushRequest {
  const body = record(value, 'request')
  if (body.version !== 1) fail('version')
  const status = CLOUD_HISTORY_STATUSES.find((s) => s === body.status) ?? fail('status')
  const turn = record(body.turn, 'turn')
  const attention = body.attention == null ? null : record(body.attention, 'attention')
  if ((status === 'needs_input') !== (attention !== null)) fail('attention')
  return {
    version: 1,
    chatId: match(body.chatId, ID, 'chat_id'),
    agent: match(body.agent, AGENT, 'agent'),
    title: text(body.title, 200, 'title'),
    projectKey: match(body.projectKey, PROJECT_KEY, 'project_key'),
    branch: body.branch == null ? null : text(body.branch, 255, 'branch', true),
    machineId: text(body.machineId, 128, 'machine_id', true),
    machineName: text(body.machineName, 64, 'machine_name', true),
    status,
    statusAtMs: whole(body.statusAtMs, 'status_at'),
    turn: {
      turnId: match(turn.turnId, ID, 'turn_id'),
      index: whole(turn.index, 'turn_index'),
      user: text(turn.user, CLOUD_HISTORY_MAX_TEXT_CHARS, 'user'),
      assistant: text(turn.assistant, CLOUD_HISTORY_MAX_TEXT_CHARS, 'assistant'),
    },
    attention: attention && {
      id: match(attention.id, ID, 'attention_id'),
      text: text(attention.text, 1_000, 'attention_text', true),
    },
    replacesFromIndex: body.replacesFromIndex == null ? null : whole(body.replacesFromIndex, 'replaces_from'),
  }
}

export function parseCloudHistoryDeleteRequest(value: unknown): CloudHistoryDeleteRequest {
  const body = record(value, 'request')
  if (body.version !== 1) fail('version')
  if (body.all === true) return { version: 1, all: true }
  return { version: 1, chatId: match(body.chatId, ID, 'chat_id') }
}

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/gu,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/gu,
  /\b(?:gh[pousr]_|github_pat_|glpat-|npm_|xox[abeoprs]-|hf_|whsec_|AIza|ya29\.|dop_v1_|ph[cx]_|sb_secret_|rk_live_|rk_test_)[\w.+/=-]{16,}/gu,
  /\bsk[-_][\w-]{16,}/gu,
]
// Keeps the name, so a reader still sees which value was there.
const ASSIGNED_SECRET =
  /(\b[\w-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)["']?\s*[:=]\s*)(?:"[^"\n]{6,}"|'[^'\n]{6,}'|[^\s"',;)}\]]{8,})/giu
const AUTH_HEADER = /(\b(?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{12,}/gu
const URL_PASSWORD = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:)[^\s/@]+(?=@)/giu

/** Removes credentials an agent or a person pasted into a chat. */
export function redactSecrets(value: string): string {
  let out = value
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, '[redacted]')
  return out
    .replace(URL_PASSWORD, '$1[redacted]')
    .replace(AUTH_HEADER, '$1[redacted]')
    .replace(ASSIGNED_SECRET, '$1[redacted]')
}

/** A chat as another of the person's computers continues it. */
export type CloudHistoryChatSummary = {
  chatId: string
  agent: string
  title: string
  projectKey: string
  branch: string | null
  machineName: string
  status: CloudHistoryStatus
  statusAtMs: number
}
export type CloudHistoryChatList = { version: 1; chats: CloudHistoryChatSummary[]; nextCursor: string | null }
/** Turns oldest first. */
export type CloudHistoryChatPage = {
  version: 1
  chat: CloudHistoryChatSummary
  turns: Array<CloudHistoryTurn & { atMs: number }>
  nextCursor: string | null
}

function parseSummary(value: unknown): CloudHistoryChatSummary {
  const chat = record(value, 'chat')
  return {
    chatId: match(chat.chatId, ID, 'chat_id'),
    agent: match(chat.agent, AGENT, 'agent'),
    title: text(chat.title, 200, 'title'),
    projectKey: match(chat.projectKey, PROJECT_KEY, 'project_key'),
    branch: chat.branch == null ? null : text(chat.branch, 255, 'branch'),
    machineName: text(chat.machineName, 64, 'machine_name'),
    status: CLOUD_HISTORY_STATUSES.find((s) => s === chat.status) ?? fail('status'),
    statusAtMs: whole(chat.statusAtMs, 'status_at'),
  }
}

function parsePage<T>(items: unknown, parse: (item: unknown) => T, max: number): T[] {
  if (!Array.isArray(items) || items.length > max) fail('page')
  return items.map(parse)
}
const parseCursor = (value: unknown): string | null => (value == null ? null : text(value, 1_000, 'cursor', true))

export function parseCloudHistoryChatList(value: unknown): CloudHistoryChatList {
  const body = record(value, 'response')
  return { version: 1, chats: parsePage(body.chats, parseSummary, 100), nextCursor: parseCursor(body.nextCursor) }
}

export function parseCloudHistoryChatPage(value: unknown): CloudHistoryChatPage {
  const body = record(value, 'response')
  return {
    version: 1,
    chat: parseSummary(body.chat),
    turns: parsePage(body.turns, (item) => {
      const turn = record(item, 'turn')
      return {
        turnId: match(turn.turnId, ID, 'turn_id'),
        index: whole(turn.index, 'turn_index'),
        user: text(turn.user, CLOUD_HISTORY_MAX_TEXT_CHARS + 1_000, 'user'),
        assistant: text(turn.assistant, CLOUD_HISTORY_MAX_TEXT_CHARS + 1_000, 'assistant'),
        atMs: whole(turn.atMs, 'at'),
      }
    }, 50),
    nextCursor: parseCursor(body.nextCursor),
  }
}
