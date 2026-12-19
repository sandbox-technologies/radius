import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import { radiusBrowserStatePath } from '../persistence/radius-browser-state.ts'

const PERSISTED_OUTPUT_LIMIT = 64 * 1024
const PERSISTENCE_MARKER = '... command output truncated for persistence ...'
export type CommandOutputArchive = { path: string; bytes: number }
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' ? value as Record<string, unknown> : undefined

/** Completed output received by Radius, before either journal caps apply.
 * This is not a reconstruction of output already truncated by the provider.
 * Synchronous atomic writes preserve the journal's notification order, as do
 * its existing image writes. Files are private and follow turn retention.
 */
export class CodexCommandOutputStore {
  constructor(private readonly root = radiusBrowserStatePath('codex-command-output')) {}

  private conversationDir(conversationId: string): string { return path.join(this.root, hash(conversationId)) }
  private turnDir(conversationId: string, turnId: string): string { return path.join(this.conversationDir(conversationId), hash(turnId)) }
  private fileName(threadId: string, itemId: string): string { return `${hash(threadId)}-${hash(itemId)}.txt` }

  preserve(event: CanonicalRadiusAgentEvent): CanonicalRadiusAgentEvent {
    if (event.source !== 'codex-bridge' || event.kind !== 'tool.completed' || event.payload.toolName !== 'CodexCommandExec') return event
    const result = record(event.payload.result)
    const success = record(result?.success)
    if (!success || success.outputArchive || success.outputArchiveUnavailable) return event
    const stdout = typeof success.stdout === 'string' ? success.stdout : ''
    const stderr = typeof success.stderr === 'string' ? success.stderr : ''
    const truncated = stdout.includes(PERSISTENCE_MARKER) || stderr.includes(PERSISTENCE_MARKER)
    const output = stderr ? `${stdout}\n--- stderr ---\n${stderr}` : stdout
    if (!truncated && Buffer.byteLength(output) <= PERSISTED_OUTPUT_LIMIT) return event
    const params = record(record(event.raw)?.params)
    const item = record(params?.item)
    const threadId = typeof params?.threadId === 'string' ? params.threadId : undefined
    const itemId = typeof item?.id === 'string' ? item.id : undefined
    let archive: CommandOutputArchive | null = null
    let temporary: string | undefined
    try {
      if (!truncated && threadId && itemId) {
        const dir = this.turnDir(event.conversationId, event.turnId)
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        const filePath = path.join(dir, this.fileName(threadId, itemId))
        temporary = `${filePath}.${randomUUID()}.tmp`
        writeFileSync(temporary, output, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
        renameSync(temporary, filePath)
        temporary = undefined
        archive = { path: filePath, bytes: Buffer.byteLength(output) }
      }
    } catch {
      // Best effort: a full disk must not turn a successful command into failure.
    } finally {
      if (temporary) { try { rmSync(temporary, { force: true }) } catch { /* best effort */ } }
    }
    const preview = (text: string) => text.length <= 32_768 ? text
      : `${text.slice(0, 16_384)}\n... output preview; open saved output for more ...\n${text.slice(-16_384)}`
    return { ...event, payload: { ...event.payload, result: { ...result, success: {
      ...success,
      ...(archive ? { stdout: preview(stdout), stderr: preview(stderr), outputArchive: archive }
        : { outputArchiveUnavailable: true }),
    } } } }
  }

  find(conversationId: string, threadId: string, itemId: string): CommandOutputArchive | null {
    try {
      const dir = this.conversationDir(conversationId)
      for (const turn of readdirSync(dir, { withFileTypes: true })) {
        if (!turn.isDirectory() || !/^[a-f0-9]{64}$/.test(turn.name)) continue
        const filePath = path.join(dir, turn.name, this.fileName(threadId, itemId))
        try {
          const stat = lstatSync(filePath)
          if (stat.isFile()) return { path: filePath, bytes: stat.size }
        } catch { /* This turn did not capture the command. */ }
      }
    } catch { /* Older conversations may have no output archive. */ }
    return null
  }

  deleteTurn(conversationId: string, turnId: string, strict = false): void {
    try {
      rmSync(this.turnDir(conversationId, turnId), { recursive: true, force: true })
    } catch (error) {
      if (strict) throw error
    }
  }

  deleteConversation(conversationId: string): void {
    try { rmSync(this.conversationDir(conversationId), { recursive: true, force: true }) } catch { /* best effort */ }
  }
}
