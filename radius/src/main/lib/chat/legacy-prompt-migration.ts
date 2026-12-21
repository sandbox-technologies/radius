import type { SqliteDatabaseLike } from '../persistence/sqlite-database'

const marker = 'legacy-prompt-turn-links-v1'

// Older submitters minted chat-<milliseconds>-<nonce> between saving the
// prompt and creating its journal turn. Never infer identity from position:
// deleting or retrying a turn can reuse its display index.
export function migrateLegacyPrompts(db: SqliteDatabaseLike): void {
  if (db.prepare('SELECT 1 FROM chat_schema_markers WHERE name = ?').get(marker)) return
  db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO chat_schema_markers(name, value) VALUES (?, 1)').run(marker)
    if (!db.prepare('SELECT 1 WHERE changes() = 1').get()) return
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='chat_messages'").get()) return

    db.exec(`
      WITH prompts AS MATERIALIZED (
        SELECT m.scope_hash, m.session_hash, m.ordinal, c.conversation_id,
          json_extract(m.message_json, '$.metadata.createdAt') AS stamp,
          json_extract(m.message_json, '$.metadata.turnId') AS linked,
          json_extract(m.message_json, '$.metadata.activeTurnIndex') AS idx
        FROM chat_messages m JOIN chat_sessions s USING(scope_hash, session_hash)
        JOIN chat_conversations c USING(scope_id, session_id, persistence_root_path)
        WHERE m.role = 'user' AND json_valid(m.message_json)
          AND json_extract(m.message_json, '$.role') = 'user'
          AND json_type(m.message_json, '$.parts') = 'array'
      ), candidates AS MATERIALIZED (
        SELECT p.*, t.id, t.active_turn_index, t.created_at, t.request_id,
          count(*) OVER (PARTITION BY p.scope_hash, p.session_hash, p.ordinal) AS attempts,
          count(*) OVER (PARTITION BY t.id) AS inputs
        FROM prompts p JOIN turns t ON t.conversation_id = p.conversation_id
        WHERE typeof(p.stamp) = 'integer' AND t.created_at BETWEEN p.stamp - 1000 AND p.stamp + 1000
      )
      UPDATE chat_messages AS m
      SET message_json = json_set(m.message_json, '$.metadata.turnId', a.id)
      FROM candidates a
      WHERE m.scope_hash = a.scope_hash AND m.session_hash = a.session_hash AND m.ordinal = a.ordinal
        AND a.attempts = 1 AND a.inputs = 1 AND a.linked IS NULL
        AND a.active_turn_index IS NOT NULL AND (a.idx IS NULL OR a.idx = a.active_turn_index)
        AND a.request_id GLOB 'chat-?????????????-?*'
        AND substr(a.request_id, 6, 13) NOT GLOB '*[^0-9]*'
        AND CAST(substr(a.request_id, 6, 13) AS INTEGER) BETWEEN a.stamp AND a.created_at
        AND NOT EXISTS (SELECT 1 FROM prompts other WHERE other.linked = a.id)
        AND NOT EXISTS (SELECT 1 FROM turns retry WHERE retry.conversation_id = a.conversation_id
          AND retry.active_turn_index = a.active_turn_index AND retry.id <> a.id)
    `)
  })()
}
