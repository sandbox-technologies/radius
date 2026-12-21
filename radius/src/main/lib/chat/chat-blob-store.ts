/**
 * Disk-backed store for chat image blobs extracted from event payloads.
 *
 * Bytes live under `<radius state>/chat-blobs/<turnId>/<seq>-<index>.<ext>`; the
 * ref id is the path relative to the store root, so a ref resolves back to its
 * file without any index. Writes are best-effort: on any failure `store`
 * returns null and the caller keeps the image inline (correctness over the
 * memory optimization).
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { ChatImageBlobInput } from './chat-event-blobs.ts'

// Kept in lockstep with the renderer's MIME_TO_EXTENSION (shared/chat/image-helpers.ts)
// so a filed-back blob always reads back as the exact mime the model emitted and the
// `<img>` accept list renders. Any mime not here is a format we can't round-trip, so
// `store` keeps it inline rather than mislabel it (correctness over the memory win).
const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/apng': 'apng',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
}
const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  apng: 'image/apng',
  ico: 'image/x-icon',
}

const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/
// `<turnId>/<seq>-<index>.<ext>`
const SAFE_REF_ID = /^[A-Za-z0-9_-]+\/\d+-\d+\.[a-z0-9]+$/

/** Extension for a mime we can faithfully round-trip, or null to keep it inline. */
function extForMime(mimeType: string): string | null {
  return MIME_TO_EXT[mimeType.toLowerCase()] ?? null
}

function mimeForExt(ext: string): string {
  return EXT_TO_MIME[ext.toLowerCase()] ?? 'application/octet-stream'
}

export interface ChatBlobReadResult {
  mimeType: string
  base64: string
}

export class ChatBlobStore {
  constructor(private readonly rootDir: string) {}

  /** Write the bytes and return the ref id, or null on any failure. */
  store(input: ChatImageBlobInput): string | null {
    const turnSegment = SAFE_SEGMENT.test(input.turnId) ? input.turnId : null
    if (!turnSegment) return null
    if (!Number.isFinite(input.seq) || !Number.isFinite(input.index)) return null
    const ext = extForMime(input.mimeType)
    // Unknown/unrenderable format: keep it inline so the bytes and mime survive intact.
    if (ext === null) return null
    try {
      const refId = `${turnSegment}/${Math.floor(input.seq)}-${Math.floor(input.index)}.${ext}`
      const filePath = path.join(this.rootDir, refId)
      mkdirSync(path.dirname(filePath), { recursive: true })
      writeFileSync(filePath, Buffer.from(input.base64, 'base64'))
      return refId
    } catch {
      return null
    }
  }

  /**
   * Remove every blob filed under a turn. Best-effort: called when a turn is
   * pruned from the journal so its on-disk images don't outlive the conversation.
   */
  deleteTurn(turnId: string, strict = false): void {
    if (!SAFE_SEGMENT.test(turnId)) return
    try {
      rmSync(path.join(this.rootDir, turnId), { recursive: true, force: true })
    } catch (error) {
      if (strict) throw error
      // A leftover directory next to a deleted turn is harmless; never block prune.
    }
  }

  /** Resolve a ref id back to displayable bytes, or null if missing/invalid. */
  read(refId: string): ChatBlobReadResult | null {
    if (typeof refId !== 'string' || !SAFE_REF_ID.test(refId)) return null
    try {
      const filePath = path.join(this.rootDir, refId)
      // Defense in depth: never escape the store root.
      if (!filePath.startsWith(this.rootDir + path.sep)) return null
      if (!existsSync(filePath)) return null
      const ext = path.extname(filePath).slice(1)
      const bytes = readFileSync(filePath)
      return { mimeType: mimeForExt(ext), base64: bytes.toString('base64') }
    } catch {
      return null
    }
  }
}
