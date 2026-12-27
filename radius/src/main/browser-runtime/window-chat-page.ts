import { randomUUID } from 'node:crypto'
import type { BrowserWindow } from 'electron'
import { stripChatCreationSeed } from '@shared/chat/chat-creation-seed'
import { stripInitialChatComposerFocus } from '@shared/chat/chat-url'
import { stripNewtabPresentationSeedFromUrl, withNewtabPresentationSeed, type NewtabPresentationSeed } from '@shared/internal-pages/newtab-presentation-seed'
import {
  isReadyChatCommand,
  WARM_NEWTAB_ADOPT_ACK_TIMEOUT_MS,
  WARM_NEWTAB_PAGE_ADOPT_ACK_CHANNEL,
  WARM_NEWTAB_PAGE_ADOPT_CHANNEL,
  WARM_NEWTAB_PAGE_ADOPT_COMMIT_CHANNEL,
} from '@shared/tabs/warm-newtab-surface'

export type NativeMessage = { webContentsHandleId: number; url: string; message: {
  kind?: string; channel?: string; args?: unknown; documentId?: string; documentNavigationId?: number
} }
export interface ChatPagePortWindow {
  isDestroyed(): boolean
  setBrowserSurfaceMessagesEnabled(id: number, enabled: boolean): boolean
  postBrowserSurfaceMessage(id: number, documentId: string, channel: string, payload: unknown): Promise<void>
  on(event: 'browser-surface-message', listener: (event: unknown, payload: NativeMessage) => void): unknown
  removeListener(event: 'browser-surface-message', listener: (event: unknown, payload: NativeMessage) => void): unknown
}
export interface ChatPagePort {
  window: ChatPagePortWindow
  enabled(): boolean
  authorized(): boolean
  target(): string
  options(url: string): Record<string, unknown>
  seed(): NewtabPresentationSeed
}

// Boot removes one-shot presentation parameters with replaceState. Accept
// only those exact removals, never a changed seed, route, scope or fragment.
export function bootUrls(url: string): Set<string> {
  const urls = new Set([url])
  for (const strip of [stripNewtabPresentationSeedFromUrl, stripChatCreationSeed, stripInitialChatComposerFocus]) {
    for (const candidate of [...urls]) urls.add(strip(candidate))
  }
  return urls
}

type Commit = (id: number, metadata: unknown) => boolean
export interface WindowChatPage {
  refresh(): void
  dispose(): void
  open(cause?: unknown): number | null
  promoteTabWith(commit: Commit): number | null
  hold?(id: string): void
  release?(id: string): void
}

type Preparation = {
  id: number
  url: string
  version: string
  signal: AbortSignal
  invalidate(): void
  ready(activate: () => void): void
}

// The page, unlike a static app page, has a real editor and a document-bound
// host bridge. Only the matching generation and reset receipt can unlock it.
function prepareChat(window: ChatPagePortWindow, page: Preparation) {
  const urls = bootUrls(page.url)
  const adoptId = randomUUID()
  let document = '', pending = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const receive: Parameters<typeof window.on>[1] = (_event, payload) => {
    if (payload.webContentsHandleId !== page.id || !urls.has(payload.url)) return
    const message = payload.message
    if (message?.kind !== 'message' || !message.documentId || !Number.isSafeInteger(message.documentNavigationId)) return
    const identity = message.documentId + ':' + message.documentNavigationId
    if (document && document !== identity) return page.invalidate()
    document = identity
    if (!pending && message.channel === 'chat:command' && isReadyChatCommand(message.args, page.version)) {
      pending = true
      timer = setTimeout(page.invalidate, WARM_NEWTAB_ADOPT_ACK_TIMEOUT_MS)
      void window.postBrowserSurfaceMessage(page.id, identity, WARM_NEWTAB_PAGE_ADOPT_CHANNEL, { adoptId })
        .catch(page.invalidate)
    } else if (pending && message.channel === WARM_NEWTAB_PAGE_ADOPT_ACK_CHANNEL &&
        (message.args as { adoptId?: unknown } | null)?.adoptId === adoptId) {
      clearTimeout(timer)
      page.ready(() => {
        void window.postBrowserSurfaceMessage(page.id, identity, WARM_NEWTAB_PAGE_ADOPT_COMMIT_CHANNEL,
          { adoptId, browserTabId: page.id }).catch(error => console.warn('[new-chat] Activation delivery failed', error))
      })
    }
  }
  window.on('browser-surface-message', receive)
  page.signal.addEventListener('abort', () => {
    clearTimeout(timer)
    window.removeListener('browser-surface-message', receive)
    if (!window.isDestroyed()) window.setBrowserSurfaceMessagesEnabled(page.id, false)
  }, { once: true })
}

// Local structural typing lets an already installed Electron finish updating.
type PageTabs = Pick<BrowserWindow['tabs'], 'create'> & {
  setPrerenderPolicy?(policy: {
    version(): string | null
    create(): { url: string; metadata?: unknown; title?: string }
    prepare(page: Preparation): void
  }): { refresh(): void; dispose(): void; promote(commit: Commit): number | null }
}

export function configureChatPage(tabs: PageTabs, port: ChatPagePort): WindowChatPage | null {
  if (!tabs.setPrerenderPolicy) return null
  const enabled = () => port.authorized() && port.enabled()
  const control = tabs.setPrerenderPolicy({
    version: () => enabled() ? port.seed().generation : null,
    create() {
      if (!enabled()) throw Error('The default chat page is no longer available')
      const options = port.options(withNewtabPresentationSeed(port.target(), port.seed()))
      if (typeof options.url !== 'string') throw Error('Missing chat page URL')
      return { url: options.url, metadata: options.metadata,
        ...(typeof options.title === 'string' ? { title: options.title } : {}) }
    },
    prepare: page => prepareChat(port.window, page),
  })
  return {
    open: cause => enabled() ? (cause === undefined ? tabs.create() : tabs.create({ cause })) : null,
    promoteTabWith: commit => control.promote(commit),
    refresh: () => control.refresh(),
    dispose: () => control.dispose(),
  }
}
