import type { BrowserHarnessRpcHandler } from '../../features/browser-harness/rpc/browser-harness-rpc-core'
import type { ClaudePreferences } from '../claude-code/preferences'
import { acquireBackgroundRendering } from '../../features/browser-harness/session/background-rendering'
import { onContentsDestroyed } from '../../browser-runtime/window-lifetime'
import { runtimeHost } from '../runtime-host'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { join } from 'node:path'
import type { App, IpcMain, WebContents } from 'electron'
import { parseChatPageUrl, parseSubagentPageUrl } from '@shared/chat/chat-url'
import { CONVERSATION_PAGE_SIZE, CONVERSATION_ATTACH, CONVERSATION_DETACH, conversationChannel } from '@shared/chat/conversation'
import type { HostEffect } from './turn-host'
import { defaultAgentChatDbPath } from './chat-sqlite'
import { radiusBrowserStatePath } from '../persistence/radius-browser-state'
import { hello, receive, send, type Request, type Response } from '../../radiusd/protocol'
import type { commands } from '../../radiusd/commands'
import type { ChatStorage } from './chat-storage-contracts'

type Commands = typeof commands & ChatStorage

interface Observer {
  sender: WebContents
  token: string
  id: string
  limit: number
  opening?: boolean
  known: [string, string][]
}

export function conversationSocketPath() {
  const hash = createHash('sha256').update(defaultAgentChatDbPath()).digest('hex')
  if (process.platform === 'win32') return `\\\\.\\pipe\\radiusd-v2-${hash}`
  const path = radiusBrowserStatePath('radiusd-v2.sock')
  // Darwin's sockaddr_un allows only 103 pathname bytes. A long profile
  // directory must never truncate the socket name or alias another profile.
  if (Buffer.byteLength(path) <= 103) return path
  const uid = process.getuid?.()
  if (uid === undefined) throw Error('Cannot determine radiusd socket owner')
  const dir = join('/tmp', 'radiusd-' + uid)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dir)
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077)) throw Error('Unsafe radiusd socket directory')
  return join(dir, hash + '.sock')
}

type Command = Extract<Request, { op: 'command' }>
interface Pending {
  request: Command
  resolve(value: unknown): void
  reject(error: Error): void
  sent: boolean
}
const pending = new Map<number, Pending>()
let serial = 0
interface Desktop {
  app: App
  onEffect(effect: HostEffect): void
  handleBrowserRpc: BrowserHarnessRpcHandler
  preferences(): ClaudePreferences
}
let desktop: Desktop | undefined

export function updateDaemonPreferences() {
  if (desktop && socket) send(socket, { op: 'desktop', preferences: desktop.preferences() })
}
export function call<K extends keyof Commands>(
  method: K,
  ...args: Parameters<Commands[K]>
): Promise<Awaited<ReturnType<Commands[K]>>> {
  return new Promise((resolve, reject) => {
    const id = ++serial
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(Error('radiusd timed out: ' + method))
    }, 120_000)
    const entry: Pending = {
      request: { op: 'command', id, method, args },
      resolve(value) {
        clearTimeout(timer)
        resolve(value as Awaited<ReturnType<Commands[K]>>)
      },
      reject(error) {
        clearTimeout(timer)
        reject(error)
      },
      sent: false,
    }
    pending.set(id, entry)
    if (socket) transmit(entry)
    else connect()
  })
}

function transmit(entry: Pending) {
  if (!socket || entry.sent) return
  try {
    send(socket, entry.request)
    entry.sent = true
  } catch (error) {
    pending.delete(entry.request.id)
    entry.reject(error as Error)
  }
}

const observers = new Map<string, Observer>()
// The subscription sender is the shell, while the compositor belongs to
// the chat document. Keep only live transcript surfaces producing frames.
const pages = new Map<WebContents, { id: string; release?: () => void }>()
function renderConversation(id: string, streaming: boolean) {
  for (const [contents, page] of pages) {
    if (page.id !== id || contents.isDestroyed() || streaming === !!page.release) continue
    if (streaming) page.release = acquireBackgroundRendering(contents)
    else {
      page.release?.()
      page.release = undefined
    }
  }
}

let socket: Socket | undefined
let connecting = false
let attempt = 0

function attach(key: string, { id, limit, known, opening }: Observer) {
  if (socket) send(socket, { op: 'attach', key, id, limit, known, opening })
}

function connect() {
  if (socket || connecting || (!observers.size && !pending.size)) return
  connecting = true
  const path = conversationSocketPath()
  try {
    const client = createConnection(path)
    let handshakeTimeout = false
    client.once('connect', () => {
      client.setTimeout(5000, () => {
        handshakeTimeout = true
        client.destroy()
      })
      send(client, hello)
      receive<Response>(client, (message) => {
        if ('hello' in message) {
          if (message.hello !== 'accepted' || message.protocol !== hello.protocol || socket) {
            if (message.hello === 'incompatible') {
              for (const entry of pending.values()) entry.reject(Error('An active Radius session requires a different protocol'))
              pending.clear()
              attempt = 9
            } else attempt = 0
            client.destroy()
            return
          }
          client.setTimeout(0)
          socket = client
          connecting = false
          attempt = 0
          updateDaemonPreferences()
          for (const [key, observer] of observers) attach(key, observer)
          for (const entry of pending.values()) transmit(entry)
          return
        }
        if (socket !== client) return client.destroy()
        if ('browser' in message) {
          const id = message.id
          if (!desktop) return client.destroy()
          void desktop.handleBrowserRpc(message.browser)
            .then(value => {
              if (!client.destroyed) send(client, { op: 'browserReply', id, value })
            })
            .catch(error => {
              if (!client.destroyed) send(client, { op: 'browserReply', id, error: error instanceof Error ? error.message : String(error) })
            })
          return
        }
        if ('effect' in message) return desktop?.onEffect(message.effect)
        if ('id' in message) {
          const entry = pending.get(message.id)
          pending.delete(message.id)
          if (message.error) entry?.reject(Error(message.error))
          else entry?.resolve(message.value)
          return
        }
        const { key, update } = message
        const observer = observers.get(key)
        if (observer?.id === update.conversationId && !observer.sender.isDestroyed()) {
          if (observer.limit) renderConversation(observer.id, !!update.active)
          observer.known = message.known
          observer.sender.send(conversationChannel(observer.token), update)
        }
      })
    })
    client.on('error', (error: NodeJS.ErrnoException) => {
      // Only remove an abandoned socket. A live server wins concurrent starts.
      if (error.code === 'ECONNREFUSED' && process.platform !== 'win32' && !socket) {
        try {
          unlinkSync(path)
        } catch {
          /* another launch cleaned it */
        }
      }
    })
    client.once('close', () => {
      // A lost acknowledgement cannot safely replay a side-effecting command.
      for (const [id, entry] of pending)
        if (entry.sent) {
          pending.delete(id)
          entry.reject(Error('Lost radiusd connection'))
        }
      socket = undefined
      if (handshakeTimeout) {
        // A pre-handshake server only exits after a minute without clients.
        // Repeated probes would keep it alive, and unlinking it risks two writers.
        desktop?.onEffect({ type: 'daemon-error', operation: 'handshake', code: 'ETIMEDOUT' })
        setTimeout(() => {
          connecting = false
          connect()
        }, 61_000).unref()
      } else reconnect(path)
    })
  } catch {
    reconnect(path)
  }
}

function reportLaunchError(code: string) {
  console.warn('[radiusd] Launch failed', code)
  desktop?.onEffect({ type: 'daemon-error', operation: 'launch', code })
}

function reconnect(path: string) {
  if ((observers.size || pending.size) && attempt++ % 10 === 0) {
    try {
      // Electron's own Node runtime can import bundled ESM inside app.asar.
      const host = runtimeHost()
      const entry = [join(__dirname, 'radiusd.js'), join(__dirname, '..', 'radiusd.js')].find(existsSync)
      if (!entry) throw new Error('Missing radiusd entry')
      const child = spawn(host.nodeExecutable, [entry, path, defaultAgentChatDbPath(), JSON.stringify(host)], {
        detached: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
        },
      })
      child.once('error', (error: NodeJS.ErrnoException) => reportLaunchError(error.code ?? 'spawn'))
      child.once('exit', (code, signal) => {
        if (code !== 0) reportLaunchError(signal ?? 'exit_' + code)
      })
      child.unref()
    } catch {
      reportLaunchError('configuration')
    }
  }
  connecting = false
  if (observers.size || pending.size) setTimeout(() => connect(), Math.min(1000, 25 * attempt)).unref()
}

export function registerConversations(
  ipc: IpcMain,
  options?: Desktop,
) {
  desktop = options
  updateDaemonPreferences()
  function detach(key: string) {
    if (observers.delete(key) && socket) send(socket, { op: 'detach', key })
  }
  // Navigation starts before the chat document, its JavaScript and the
  // surface bridge exist. A pending document owns only a server cursor. It
  // cannot receive data and relinquishes the cursor on attach or navigation.
  options?.app?.on('web-contents-created', (_, contents) => {
    const key = 'opening/' + contents.id
    function releasePage() {
      pages.get(contents)?.release?.()
      pages.delete(contents)
      detach(key)
    }
    onContentsDestroyed(contents, releasePage)
    contents.on('did-start-navigation', (_event, url, inPlace, mainFrame) => {
      if (!mainFrame) return
      const id = parseChatPageUrl(url)
      if (inPlace && pages.get(contents)?.id === id) return
      releasePage()
      if (!id || parseSubagentPageUrl(url)) return
      pages.set(contents, { id })
      if (inPlace) return
      const observer = { sender: contents, opening: true, token: '', id, limit: CONVERSATION_PAGE_SIZE, known: [] }
      observers.set(key, observer)
      if (socket) attach(key, observer)
      else connect()
    })
  })
  const senders = new WeakSet<WebContents>()
  ipc.on(
    CONVERSATION_ATTACH,
    ({ sender }, token: string, id: string, limit: number, known: [string, string][] = []) => {
      if (
        typeof token !== 'string' ||
        typeof id !== 'string' ||
        !id.trim() ||
        !Number.isSafeInteger(limit) ||
        limit < 0
      )
        return
      if (!senders.has(sender)) {
        senders.add(sender)
        onContentsDestroyed(sender, () => {
          for (const [key, observer] of observers) if (observer.sender === sender) detach(key)
        })
      }
      const key = sender.id + '/' + token
      const observer = { sender, token, id, limit, known }
      observers.set(key, observer)
      if (socket) attach(key, observer)
      else connect()
      for (const [opening, pending] of observers) {
        if (pending.opening && pending.id === id) detach(opening)
      }
    },
  )
  ipc.on(CONVERSATION_DETACH, ({ sender }, token: string) => detach(sender.id + '/' + token))
}
