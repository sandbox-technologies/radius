import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, unlinkSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { join } from 'node:path'
import type { IpcMain, WebContents } from 'electron'
import { CONVERSATION_ATTACH, CONVERSATION_DETACH, conversationChannel } from '@shared/chat/conversation'
import { observeConversationCommits } from '../lib/chat/conversation-changes'
import { defaultAgentChatDbPath } from '../lib/chat/chat-sqlite'
import { radiusBrowserStatePath } from '../lib/persistence/radius-browser-state'
import { receive, send, type ActiveTurns, type Response } from './protocol'

interface Observer { sender: WebContents; token: string; id: string; limit: number; known: [string, string][] }

export function conversationSocketPath() {
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\radiusd-${createHash('sha256').update(defaultAgentChatDbPath()).digest('hex')}`
    : radiusBrowserStatePath('radiusd-v1.sock')
}

export function registerConversations(ipc: IpcMain, active: (id: string) => ActiveTurns) {
  const observers = new Map<string, Observer>()
  let socket: Socket | undefined
  let connecting = false
  let attempt = 0

  function attach(key: string, { id, limit, known }: Observer) {
    if (socket) send(socket, { op: 'attach', key, id, limit, known, active: active(id) })
  }

  function connect() {
    if (socket || connecting || !observers.size) return
    connecting = true
    const path = conversationSocketPath()
    try {
      const client = createConnection(path)
      client.once('connect', () => {
        socket = client
        connecting = false
        attempt = 0
        receive<Response>(client, ({ key, update }) => {
          const observer = observers.get(key)
          if (observer?.id === update.conversationId && !observer.sender.isDestroyed()) {
            observer.sender.send(conversationChannel(observer.token), update)
          }
        })
        for (const [key, observer] of observers) attach(key, observer)
      })
      client.on('error', (error: NodeJS.ErrnoException) => {
        // Only remove an abandoned socket. A live server wins concurrent starts.
        if (error.code === 'ECONNREFUSED' && process.platform !== 'win32' && !socket) {
          try { unlinkSync(path) } catch { /* another launch cleaned it */ }
        }
      })
      client.once('close', () => {
        socket = undefined
        reconnect(path)
      })
    } catch {
      reconnect(path)
    }
  }

  function reconnect(path: string) {
    if (observers.size && attempt++ % 10 === 0) {
      try {
        // Electron's own Node runtime can import bundled ESM inside app.asar.
        const helper = (process as NodeJS.Process & { helperExecPath?: string }).helperExecPath
        const command = helper && existsSync(helper) ? helper : process.execPath
        const entry = [join(__dirname, 'radiusd.js'), join(__dirname, '..', 'radiusd.js')].find(existsSync)
        if (!entry) throw new Error('Missing radiusd entry')
        const child = spawn(command, [entry, path, defaultAgentChatDbPath()], {
          detached: true, stdio: 'ignore', env: { PATH: process.env.PATH, HOME: process.env.HOME, ELECTRON_RUN_AS_NODE: '1' },
        })
        child.on('error', () => console.warn('[radiusd] Launch failed'))
        child.unref()
      } catch {
        console.warn('[radiusd] Could not launch conversation service')
      }
    }
    connecting = false
    if (observers.size) setTimeout(() => connect(), Math.min(1000, 25 * attempt)).unref()
  }

  observeConversationCommits(id => {
    if (socket && [...observers.values()].some(observer => observer.id === id)) {
      send(socket, { op: 'refresh', id, active: active(id) })
    }
  })
  function detach(key: string) {
    if (observers.delete(key) && socket) send(socket, { op: 'detach', key })
  }
  const senders = new WeakSet<WebContents>()
  ipc.on(CONVERSATION_ATTACH, ({ sender }, token: string, id: string, limit: number, known: [string, string][] = []) => {
    if (typeof token !== 'string' || typeof id !== 'string' || !id.trim() || !Number.isSafeInteger(limit) || limit < 0) return
    if (!senders.has(sender)) {
      senders.add(sender)
      sender.once('destroyed', () => {
        for (const [key, observer] of observers) if (observer.sender === sender) detach(key)
      })
    }
    const key = sender.id + '/' + token
    const observer = { sender, token, id, limit, known }
    observers.set(key, observer)
    if (socket) attach(key, observer)
    else connect()
  })
  ipc.on(CONVERSATION_DETACH, ({ sender }, token: string) => detach(sender.id + '/' + token))
}
