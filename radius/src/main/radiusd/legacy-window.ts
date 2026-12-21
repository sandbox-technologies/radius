import { createHash } from 'node:crypto'
import type { ChatMessage } from '@inspector/contracts'
import type { ConversationTurn } from '@shared/chat/conversation'
import type { SqliteDatabaseLike } from '../lib/persistence/sqlite-database'

type Reader = Pick<SqliteDatabaseLike, 'prepare'>
type Group = { first: number; last: number; index: number; bytes: number }
type Header = { ordinal: number; starts: number; idx: number | null; bytes: number }
export interface LegacyGroupCache {
  key?: string
  groups?: Group[]
}

export function hasLegacyMessages(db: Reader): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='chat_messages'").get()
}

/** Compatibility for pre-journal sessions only. The caller owns the snapshot.
 * Never search every profile for a matching session ID. */
function legacySource(db: Reader, id: string, exactAttempt = false) {
  if (!hasLegacyMessages(db)) return
  const owner = db.prepare(`
    SELECT scope_id, persistence_root_path, session_id FROM chat_conversations WHERE conversation_id = ?
  `).get(id) as { scope_id: string; persistence_root_path: string; session_id: string } | undefined
  if (!owner) return
  const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24)
  const scope = hash(owner.persistence_root_path)
  const session = hash(owner.session_id)
  const source = db.prepare(`
    SELECT updated_at FROM chat_sessions WHERE scope_hash = ? AND session_hash = ?
    AND scope_id = ? AND session_id = ? AND persistence_root_path = ?
  `).get(scope, session, owner.scope_id, owner.session_id, owner.persistence_root_path) as { updated_at: number } | undefined
  if (!source) return
  const marker = 'legacy-prefix:' + hash(id) + ':' + scope + ':' + session
  const cutoff = db.prepare('SELECT value FROM chat_schema_markers WHERE name = ?').get(marker) as { value: number } | undefined
  // Never infer a prefix for a previously journaled conversation: an old
  // snapshot may contain messages already retracted or replaced by the user.
  if (!exactAttempt && !cutoff && db.prepare('SELECT 1 FROM turns WHERE conversation_id = ? LIMIT 1').get(id)) return
  return { scope, session, marker, before: cutoff?.value ?? Number.MAX_SAFE_INTEGER, updatedAt: source.updated_at }
}

/** Old journals sometimes lack the input. Never match by display index alone:
 * a resubmit reuses that index. Build the ordinal lookup once per read and
 * fetch only requested prompts, never persisted assistant output. */
export function mixedPrompts(db: Reader, id: string) {
  let lookup: Map<string, number[]> | undefined
  let source: ReturnType<typeof legacySource>
  return (turnId: string, index: number): ChatMessage[] => {
    if (!lookup) {
      lookup = new Map()
      source = legacySource(db, id, true)
      if (!source) return []
      const headers = db.prepare(`
        SELECT ordinal, json_extract(message_json, '$.metadata.turnId') AS attempt
        FROM chat_messages WHERE scope_hash = ? AND session_hash = ?
          AND role = 'user' AND json_valid(message_json) ORDER BY ordinal`)
      const args = [source.scope, source.session]
      for (const raw of headers.iterate?.(...args) ?? headers.all(...args)) {
        const { ordinal, attempt } = raw as { ordinal: number; attempt: unknown }
        if (typeof attempt !== 'string') continue
        const ordinals = lookup.get(attempt) ?? []
        ordinals.push(ordinal)
        lookup.set(attempt, ordinals)
      }
    }
    const ordinals = lookup.get(turnId)
    if (!source || !ordinals) return []
    const read = db.prepare('SELECT message_json FROM chat_messages WHERE scope_hash = ? AND session_hash = ? AND ordinal = ?')
    const result: ChatMessage[] = []
    for (const ordinal of ordinals) {
      const row = read.get(source.scope, source.session, ordinal) as { message_json: string }
      const message = JSON.parse(row.message_json) as ChatMessage
      if (message.role !== 'user' || !Array.isArray(message.parts)) continue
      if (message.metadata?.activeTurnIndex != null && message.metadata.activeTurnIndex !== index) continue
      const metadata = { ...message.metadata, activeTurnIndex: index, turnId }
      Reflect.deleteProperty(metadata, 'restoredTurnLayout')
      result.push({ ...message, metadata })
    }
    return result
  }
}

/** Record a boundary, never duplicate the transcript. A retry can only
 * shorten the original prefix. Resolve ownership before deleting any turns. */
export function legacyBoundary(db: Reader, id: string, index: number) {
  const source = legacySource(db, id)
  if (!source || source.before <= index) return
  return () => db.prepare(`
    INSERT INTO chat_schema_markers(name, value) VALUES (?, ?)
    ON CONFLICT(name) DO UPDATE SET value = MIN(value, excluded.value)
  `).run(source.marker, index)
}

function legacyGroups(db: Reader, id: string, before = Number.MAX_SAFE_INTEGER, cache?: LegacyGroupCache) {
  const source = legacySource(db, id)
  if (!source) return
  const key = [source.marker, source.updatedAt, source.before, before].join('/')
  if (cache?.key === key && cache.groups) return { ...source, groups: cache.groups }
  const { scope, session } = source
  const headers = db.prepare(`
    SELECT ordinal, octet_length(message_json) AS bytes,
      CASE WHEN role = 'user' THEN json_extract(message_json, '$.metadata.delivery') IS NOT 'steer' ELSE 0 END AS starts,
      CASE WHEN role = 'user' THEN json_extract(message_json, '$.metadata.activeTurnIndex') END AS idx
    FROM chat_messages WHERE scope_hash = ? AND session_hash = ? ORDER BY ordinal
  `)
  const groups: Group[] = []
  let index = 0
  for (const row of headers.iterate?.(scope, session) ?? headers.all(scope, session)) {
    const h = row as Header
    let group = groups.at(-1)
    if (!group || h.starts) {
      const stamped = h.idx !== null && Number.isSafeInteger(h.idx) && h.idx >= 0 ? h.idx : index
      group = { first: h.ordinal, last: h.ordinal, index: stamped, bytes: 0 }
      groups.push(group)
      index = Math.max(index, stamped + 1)
    }
    group.last = h.ordinal
    group.bytes += h.bytes
  }
  const visible = groups.filter(group => group.index < Math.min(before, source.before))
  if (cache) {
    cache.key = key
    cache.groups = visible
  }
  return { ...source, groups: visible }
}

export function legacyTurnStats(db: Reader, id: string) {
  const groups = legacyGroups(db, id)?.groups
  if (!groups?.length) return
  return { last: groups.reduce((max, g) => Math.max(max, g.index), -1), count: groups.length }
}

export function legacyWindow(db: Reader, id: string, limit: number, known: ReadonlyMap<string, string>,
  options: { before?: number; history?: ChatMessage[]; cache?: LegacyGroupCache } = {}) {
  const { before, history, cache } = options
  const source = legacyGroups(db, id, before, cache)
  if (!source?.groups.length) return
  const { scope, session, groups } = source
  const select = () => db.prepare(`
    SELECT message_json FROM chat_messages
    WHERE scope_hash = ? AND session_hash = ? AND ordinal BETWEEN ? AND ? ORDER BY ordinal
  `)
  const revisions = new Map<string, string>()
  const changed: string[] = []
  let payloads: ReturnType<typeof select> | undefined
  for (const group of limit > 0 ? groups.slice(-limit) : []) {
    const turnId = 'legacy:' + scope + ':' + session + ':' + group.first
    const revision = source.updatedAt + '/completed'
    revisions.set(turnId, revision)
    if (known.get(turnId) === revision) continue
    const messages: ChatMessage[] = []
    const args = [scope, session, group.first, group.last]
    payloads ??= select()
    for (const row of payloads.iterate?.(...args) ?? payloads.all(...args)) {
      const message = JSON.parse((row as { message_json: string }).message_json) as ChatMessage
      const metadata = { ...message.metadata, activeTurnIndex: group.index, turnId }
      Reflect.deleteProperty(metadata, 'restoredTurnLayout')
      messages.push({ ...message, metadata })
    }
    if (history) {
      for (const message of messages) history.push(message)
      continue
    }
    const turn: ConversationTurn = {
      id: turnId, index: group.index, seq: source.updatedAt, status: 'completed',
      messages, legacyMessages: true, runs: [], plans: [],
    }
    changed.push(JSON.stringify(turn))
  }
  return { changed, revisions, hasEarlier: groups.length > limit }
}
