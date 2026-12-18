// Test-only producer. Never imported by production code. The daemon's own
// journal commit notifications drive all subscriptions and socket delivery.
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { performance } from 'node:perf_hooks'
import { clearTimeout, setImmediate, setTimeout } from 'node:timers'

const stable = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)

// An independent read-only snapshot must not see the writer's pending rows.
// Only the small expected digests survive the release of each test producer.
export function verifyPersistedTurns(databasePath, expected) {
  const reader = new DatabaseSync(databasePath, { readOnly: true })
  try {
    reader.exec('BEGIN')
    const select = reader.prepare('SELECT seq, payload_json FROM events WHERE turn_id = ? ORDER BY seq')
    const verified = expected.map(({ conversationId, events, sha256 }) => {
      const id = conversationId + '-live'
      const hash = createHash('sha256')
      let count = 0
      for (const row of select.iterate(id)) {
        const event = JSON.parse(row.payload_json)
        if (row.seq !== ++count || event.seq !== row.seq || event.turnId !== id || event.conversationId !== conversationId)
          throw Error('Sequence or conversation mismatch')
        hash.update(stable(event) + '\n')
      }
      const actual = hash.digest('hex')
      if (actual !== sha256 || count !== events) throw Error('Persisted output differs')
      return { conversationId, events: count, sha256: actual }
    })
    reader.exec('COMMIT')
    return verified
  } finally {
    reader.close()
  }
}

export function daemonReplay(config, journal, databasePath) {
  const turns = new Map(), ids = new Set(config.conversationIds)
  const activeIds = new Set(config.activeConversationIds ?? config.conversationIds)
  if (!activeIds.size || [...activeIds].some(id => !ids.has(id))) throw Error('Invalid active conversation subset')
  const historyCount = id => config.historyTurnsByConversation?.[id] ?? config.historyTurnsPerConversation
  // Only the blocked-socket test requests distinct, hard-to-compress bodies.
  // The normal heavy replay keeps its original history and payload hashes.
  const historyText = index => 'History ' + index + ': ' + (config.socketPressureHistory
    ? createHash('shake256', { outputLength: 2925 }).update(String(index)).digest('base64')
    : 'historical text '.repeat(260))
  let timer, tick = 0, startedAt, finishedAt
  const lag = []
  const cleanup = () => { clearTimeout(timer); journal.flushAll() }
  const canonical = (turn, kind, payload = {}) => ({ protocol: 'radius.agent.event', version: 1,
    eventId: `${turn.id}:${++turn.seq}`, conversationId: turn.conversationId, turnId: turn.id,
    runId: turn.requestId, seq: turn.seq, createdAt: 1800000000000 + turn.seq, kind, source: 'pi', payload })
  function emit(turn, kind, payload) {
    const event = canonical(turn, kind, payload)
    journal.appendEvents([event])
    turn.digest.update(stable(event) + '\n')
  }
  return {
    runningTurns(id) {
      return [...turns.values()].filter(t => !t.ended && t.conversationId === id)
        .map(t => ({ turnId: t.id, requestId: t.requestId }))
    },
    attach(conversationId) {
      if (!activeIds.has(conversationId)) throw Error('Not active')
      const id = conversationId + '-live'
      if (turns.has(id)) throw Error('Duplicate start')
      const requestId = id + '-request'
      journal.createTurn({ id, conversationId, requestId, model: 'synthetic-replay',
        status: 'running', activeTurnIndex: historyCount(conversationId), createdAt: 1800000010000 })
      turns.set(id, { id, conversationId, requestId, seq: 0, digest: createHash('sha256'),
        ended: false, segmentText: '' })
      return id
    },
    async seed(conversationId) {
      if (!ids.has(conversationId)) throw Error('Foreign conversation')
      for (let index = 0; index < historyCount(conversationId); index++) {
        const turn = { id: `${conversationId}-history-${index}`, conversationId, requestId: `${conversationId}-history-${index}`, seq: 0 }
        journal.createTurn({ id: turn.id, conversationId, requestId: turn.requestId,
          model: 'synthetic-replay', status: 'running', activeTurnIndex: index, createdAt: 1800000000000 + index })
        journal.appendEvents([canonical(turn, 'turn.started', { userMessage: { id: turn.id + '-user', role: 'user', parts: [{ type: 'text', text: 'Question ' + index }] } }), canonical(turn, 'message.completed',
          { itemId: 'answer', text: historyText(index) }), canonical(turn, 'turn.completed')])
        journal.completeTurn(turn.id, 'completed', undefined, 1800000000000 + index + 1)
        if (index % 32 === 0) await new Promise(resolve => setImmediate(resolve))
      }
      journal.flushAll()
      return journal.listConversationTurns(conversationId).length
    },
    start() {
      if (startedAt || turns.size !== activeIds.size)
        throw Error('All production transports must be attached before replay')
      startedAt = performance.now()
      for (const turn of turns.values()) { emit(turn, 'turn.started', { userMessage: { id: turn.id + '-user', role: 'user', parts: [{ type: 'text', text: 'Synthetic heavy replay: no external model call.' }] } }); emit(turn, 'tool.started', { toolId: 'read', toolName: 'Read' }) }
      function pump() {
        tick++
        lag.push(Math.max(0, performance.now() - startedAt - tick * 1000 / config.hz))
        for (const turn of turns.values()) {
          const index = config.conversationIds.indexOf(turn.conversationId)
          const tool = tick % 4 === 0
          const text = ` H${index}Tick${tick}End ` + 's'.repeat(240)
          if (!tool) turn.segmentText += text
          emit(turn, tool ? 'tool.output.delta' : 'message.delta', {
            ...(tool ? { toolId: 'read' } : { itemId: 'answer-' + Math.floor((tick - 1) / 64) }), text,
          })
          // Completion replaces accumulated deltas with the provider's full
          // message. Bounded segments also avoid exceeding per-item limits.
          if (tick % 64 === 0) {
            emit(turn, 'message.completed', { itemId: 'answer-' + Math.floor((tick - 1) / 64), text: turn.segmentText })
            turn.segmentText = ''
          }
        }
        if (tick < config.durationSeconds * config.hz) {
          timer = setTimeout(pump, Math.max(0, startedAt + (tick + 1) * 1000 / config.hz - performance.now()))
        } else {
          for (const turn of turns.values()) {
            emit(turn, 'tool.completed', { toolId: 'read', toolName: 'Read' })
            if (turn.segmentText) emit(turn, 'message.completed', {
              itemId: 'answer-' + Math.floor((tick - 1) / 64), text: turn.segmentText,
            })
            emit(turn, 'turn.completed', {})
            turn.ended = true
            journal.completeTurn(turn.id, 'completed', undefined, 1800000020000)
          }
          journal.flushAll(); finishedAt = performance.now()
        }
      }
      timer = setTimeout(pump, 1000 / config.hz)
      return true
    },
    state() { return { count: turns.size,
      tick, startedAt, finishedAt, active: [...turns.values()].filter(turn => !turn.ended).length } },
    verifyHistory(conversationId) {
      if (!ids.has(conversationId)) throw Error('Foreign conversation')
      const reader = new DatabaseSync(databasePath, { readOnly: true })
      try {
        reader.exec('BEGIN')
        const select = reader.prepare('SELECT seq, payload_json FROM events WHERE turn_id = ? ORDER BY seq')
        const verified = []
        for (let i = 0; i < historyCount(conversationId); i++) {
          const id = conversationId + '-history-' + i
          const rows = select.all(id)
          const events = rows.map(row => JSON.parse(row.payload_json))
          if (rows.length !== 3 || events.some((e, j) =>
            e.conversationId !== conversationId || e.turnId !== id || e.seq !== j + 1 || rows[j].seq !== e.seq) ||
            events[0].kind !== 'turn.started' || events[0].payload.userMessage.id !== id + '-user' ||
            events[0].payload.userMessage.parts[0].text !== 'Question ' + i ||
            events[1].kind !== 'message.completed' ||
            events[1].payload.text !== historyText(i) ||
            events[2].kind !== 'turn.completed') throw Error('Historical content mismatch: ' + id)
          verified.push(id)
        }
        return verified
      } finally {
        reader.close()
      }
    },
    verify() {
      if (!finishedAt) throw Error('Replay not finished')
      const started = performance.now()
      const verified = verifyPersistedTurns(databasePath, [...turns.values()].map(turn => ({
        conversationId: turn.conversationId, events: turn.seq, sha256: turn.digest.copy().digest('hex'),
      })))
      return { ...this.state(), producerScheduleLatenessMs: lag, turns: verified,
        verificationSource: 'independent-read-only-sqlite', verifyMs: performance.now() - started }
    },
    cleanup,
  }
}
