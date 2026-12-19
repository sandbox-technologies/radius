import type { ClaudePreferences } from '../lib/claude-code/preferences'
import { serialize, deserialize } from 'node:v8'
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import type { Socket } from 'node:net'
import type { ConversationFrame } from '@shared/chat/conversation'
import type { HostEffect } from '../lib/chat/turn-host'
import type { BrowserHarnessRpcPayload } from '../features/browser-harness/rpc/browser-harness-rpc-core'

declare const __RADIUS_BUILD__: string
export const hello = {
  op: 'hello',
  protocol: 2,
  zstd: true,
  idleHandoff: true,
  build: typeof __RADIUS_BUILD__ === 'string' ? __RADIUS_BUILD__ : 'development',
} as const

export type Request =
  | { op: 'hello'; protocol: number; build: string; zstd?: boolean; idleHandoff?: boolean }
  | { op: 'attach'; opening?: boolean; key: string; id: string; limit: number; known?: [string, string][] }
  | { op: 'desktop'; preferences: ClaudePreferences }
  | { op: 'browserReply'; id: number; value?: unknown; error?: string }
  | { op: 'detach'; key: string }
  | { op: 'command'; id: number; method: string; args: unknown[] }

export type Response =
  | { hello: 'accepted' | 'replacing' | 'incompatible'; protocol: number; build: string; idleHandoff?: boolean }
  | { idle: true }
  | { browser: BrowserHarnessRpcPayload; id: number }
  | { key: string; known: [string, string][]; update: ConversationFrame } | { effect: HostEffect } | { id: number; value?: unknown; error?: string }

// Both ends use the same bundled Node runtime. Frame commands and opaque
// transcript strings without encoding them again as JSON lines.
const MAX_FRAME = 256 * 1024 * 1024
// The high bit is outside the allowed size range. Only send compressed
// snapshots to a desktop that advertised support in its hello. An older
// desktop can still reconnect to running turns after an update or rollback.
const ZSTD_FLAG = 0x80000000
const COMPRESS_FROM = 256 * 1024

export function receive<T>(socket: Socket, accept: (msg: T) => void): void {
  let size = 0
  let compressed = false
  function readFrames() {
    try {
      while (!socket.destroyed) {
        if (!size) {
          const prefix = socket.read(4) as Buffer | null
          if (!prefix) return
          const header = prefix.readUInt32BE()
          compressed = header >= ZSTD_FLAG
          size = header & ~ZSTD_FLAG
          if (!size || size > MAX_FRAME) throw Error('Invalid radiusd frame')
        }
        const data = socket.read(size) as Buffer | null
        if (!data) return
        if (data.length !== size) throw Error('Truncated radiusd frame')
        size = 0
        accept(deserialize(compressed ? zstdDecompressSync(data, { maxOutputLength: MAX_FRAME }) : data))
      }
    } catch (error) {
      socket.destroy(error as Error)
    }
  }
  socket.on('readable', readFrames)
  socket.once('close', () => socket.off('readable', readFrames))
}

export function send(socket: Socket, msg: Request | Response, allowCompression = false) {
  const raw = serialize(msg)
  if (raw.length > MAX_FRAME) throw Error('Oversized radiusd frame')
  const packed = allowCompression && raw.length >= COMPRESS_FROM
    ? zstdCompressSync(raw, { params: { [constants.ZSTD_c_compressionLevel]: 1 } })
    : null
  const bytes = packed && packed.length < raw.length ? packed : raw
  const header = Buffer.allocUnsafe(4)
  header.writeUInt32BE(bytes.length + (bytes === raw ? 0 : ZSTD_FLAG))
  socket.cork()
  socket.write(header)
  const writable = socket.write(bytes)
  socket.uncork()
  return writable
}
