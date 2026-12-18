import { serialize, deserialize } from 'node:v8'
import type { Socket } from 'node:net'
import type { ConversationFrame } from '@shared/chat/conversation'
import type { HostEffect } from './host'
import type { ChatStorage } from '../lib/chat/chat-storage-contracts'

export type Commands = typeof import('./commands').commands & ChatStorage
declare const __RADIUS_BUILD__: string
export const hello = {
  op: 'hello',
  protocol: 1,
  build: typeof __RADIUS_BUILD__ === 'string' ? __RADIUS_BUILD__ : 'development',
} as const

export type Request =
  | { op: 'hello'; protocol: number; build: string }
  | { op: 'attach'; opening?: boolean; itemPatches?: boolean; key: string; id: string; limit: number; known?: [string, string][] }
  | { op: 'desktop' }
  | { op: 'browserReply'; id: number; value?: unknown; error?: string }
  | { op: 'detach'; key: string }
  | { op: 'command'; id: number; method: keyof Commands; args: unknown[] }

export type Response =
  | { hello: 'accepted' | 'replacing' | 'incompatible'; protocol: number; build: string }
  | { browser: import('../features/browser-harness/rpc/browser-harness-rpc-core').BrowserHarnessRpcPayload; id: number }
  | { key: string; known: [string, string][]; update: ConversationFrame } | { effect: HostEffect } | { id: number; value?: unknown; error?: string }

// Both ends use the same bundled Node runtime. Frame commands and opaque
// transcript strings without encoding them again as JSON lines.
const MAX_FRAME = 256 * 1024 * 1024
export function receive<T>(socket: Socket, accept: (msg: T) => void): void {
  let size = 0
  socket.on('readable', () => {
    try {
      while (!socket.destroyed) {
        if (!size) {
          const prefix = socket.read(4) as Buffer | null
          if (!prefix) return
          size = prefix.readUInt32BE()
          if (!size || size > MAX_FRAME) throw Error('Invalid radiusd frame')
        }
        const data = socket.read(size) as Buffer | null
        if (!data) return
        if (data.length !== size) throw Error('Truncated radiusd frame')
        size = 0
        accept(deserialize(data))
      }
    } catch (error) {
      socket.destroy(error as Error)
    }
  })
}

export function send(socket: Socket, msg: Request | Response) {
  const bytes = serialize(msg)
  const header = Buffer.allocUnsafe(4)
  header.writeUInt32BE(bytes.length)
  socket.cork()
  socket.write(header)
  const writable = socket.write(bytes)
  socket.uncork()
  return writable
}
