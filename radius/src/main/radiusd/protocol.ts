import { createInterface } from 'node:readline'
import type { Socket } from 'node:net'
import type { ConversationUpdate } from '@shared/chat/conversation'

export type ActiveTurns = NonNullable<ConversationUpdate['active']>[]

export type Request =
  | { op: 'attach'; key: string; id: string; limit: number; known?: [string, string][]; active: ActiveTurns }
  | { op: 'detach'; key: string }
  | { op: 'refresh'; id: string; active: ActiveTurns }

export type Response = { key: string; update: ConversationUpdate }

export function receive<T>(socket: Socket, accept: (msg: T) => void): void {
  const reader = createInterface({ input: socket, crlfDelay: Infinity })
  reader.on('error', () => socket.destroy())
  reader.on('line', line => {
    try {
      accept(JSON.parse(line))
    } catch {
      socket.destroy()
    }
  })
}

export function send(socket: Socket, msg: Request | Response) {
  return socket.write(JSON.stringify(msg) + '\n')
}
