import {
  recordBenchmarkDuration,
  recordBenchmarkEvent,
} from '../lib/benchmark-diagnostics'
import type { WebContentsHandle } from './tab-manager'
import type {
  ActiveContentViewRegistry,
  RendererContentViewRegistryService,
} from '../state/active-contentview-registry'

const LOG_NEWTAB_COMMANDS = import.meta.env?.DEV === true

export interface ActiveContentViewCommandHandlers {
  handlePageMessage: (channel: string, payload: unknown) => boolean
  observeStateUrl: (
    rawUrl: string,
    options?: { source: 'navigation' | 'state' },
  ) => boolean
}

export interface RendererActiveContentViewCommandRuntimeBinding {
  buildHandlers: (webContents: WebContentsHandle) => ActiveContentViewCommandHandlers
  getActiveTabId: () => number | null
  getWebContentsById: (tabId: number) => WebContentsHandle | null
}

function performanceNow(): number {
  return globalThis.performance?.now?.() ?? Date.now()
}

function debugNewtabCommand(message: string, detail?: unknown): void {
  if (!LOG_NEWTAB_COMMANDS) return
  if (detail === undefined) {
    console.debug(`[browser-shell:newtab-command] ${message}`)
  } else {
    console.debug(`[browser-shell:newtab-command] ${message}`, detail)
  }
}

export function contentViewBoundWebContentsId(
  contentView: ContentViewElement,
): number | null {
  const candidate = contentView.getBoundWebContentsId?.()
    ?? contentView.webContents?.id
    ?? null
  return typeof candidate === 'number' && Number.isFinite(candidate)
    ? candidate
    : null
}

export function bindActiveContentViewCommandListeners(
  activeContentView: ContentViewElement,
  commands: ActiveContentViewCommandHandlers,
): () => void {
  const webContentsId = contentViewBoundWebContentsId(activeContentView)
  const handleInternalPageMessage = (event: Event) => {
    const startedAtMs = performanceNow()
    const typedEvent = event as Event & {
      channel?: string
      args?: unknown
      detail?: { channel?: string; args?: unknown; payload?: unknown }
    }
    const channel = typedEvent.channel ?? typedEvent.detail?.channel ?? ''
    const payload = typedEvent.args ?? typedEvent.detail?.args ?? typedEvent.detail?.payload
    if (!channel) return
    const handled = commands.handlePageMessage(channel, payload)
    recordBenchmarkDuration('newtabCommand.contentviewMessage', startedAtMs, {
      channel,
      handled,
      webContentsId,
    })
    if (handled) {
      debugNewtabCommand('contentview message handled', { channel, payload })
    }
  }
  const handleWillNavigate = (event: Event) => {
    const startedAtMs = performanceNow()
    const typedEvent = event as Event & {
      url?: string
      detail?: { url?: string }
      preventDefault?: () => void
      stopPropagation?: () => void
    }
    const rawUrl = typedEvent.url ?? typedEvent.detail?.url ?? ''
    const handled = commands.observeStateUrl(rawUrl, { source: 'navigation' })
    recordBenchmarkDuration('newtabCommand.contentviewWillNavigate', startedAtMs, {
      handled,
      url: rawUrl,
      webContentsId,
    })
    if (!handled) return
    debugNewtabCommand('command navigation intercepted', { url: rawUrl })
    typedEvent.preventDefault?.()
    typedEvent.stopPropagation?.()
  }

  recordBenchmarkEvent('newtabCommand.activeContentView.bindListeners', {
    webContentsId,
  })
  activeContentView.addEventListener('internal-page-message', handleInternalPageMessage)
  activeContentView.addEventListener('will-navigate', handleWillNavigate)
  return () => {
    recordBenchmarkEvent('newtabCommand.activeContentView.cleanupListeners', {
      webContentsId,
    })
    activeContentView.removeEventListener('internal-page-message', handleInternalPageMessage)
    activeContentView.removeEventListener('will-navigate', handleWillNavigate)
  }
}

/**
 * Window-lifetime owner of command listeners on the active `<contentview>`.
 *
 * The registry owns active surface identity. This service resolves that
 * surface against Electron's authoritative active tab before installing any
 * page-command listener, and tears the listeners down before owner handoff.
 */
export class RendererActiveContentViewCommandService {
  private owner: object | null = null
  private binding: RendererActiveContentViewCommandRuntimeBinding | null = null
  private registry: ActiveContentViewRegistry | null = null
  private registryCleanup: (() => void) | null = null
  private commandCleanup: (() => void) | null = null
  private boundElement: ContentViewElement | null = null
  private boundWebContents: WebContentsHandle | null = null
  private boundHandlerBuilder:
    | RendererActiveContentViewCommandRuntimeBinding['buildHandlers']
    | null = null

  constructor(
    private readonly contentViews: Pick<RendererContentViewRegistryService, 'forOwner'>,
  ) {}

  bind(owner: object, binding: RendererActiveContentViewCommandRuntimeBinding): () => boolean {
    if (this.owner !== owner) {
      this.clearRegistrySubscription()
      this.owner = owner
      this.registry = this.contentViews.forOwner(owner)
      this.registryCleanup = this.registry.subscribeActiveChange((element) => {
        this.refresh(owner, element)
      })
    }
    this.binding = binding
    this.refresh(owner, this.registry?.getActive() ?? null)
    return () => this.release(owner)
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.clearRegistrySubscription()
    this.owner = null
    this.binding = null
    this.registry = null
    return true
  }

  private refresh(owner: object, element: ContentViewElement | null): void {
    if (this.owner !== owner) return
    const binding = this.binding
    const activeTabId = binding?.getActiveTabId() ?? null
    const boundWebContentsId = element ? contentViewBoundWebContentsId(element) : null
    const identityMatches = boundWebContentsId === null || boundWebContentsId === activeTabId
    const webContents = binding && activeTabId !== null && identityMatches
      ? binding.getWebContentsById(activeTabId)
      : null
    const usableWebContents = webContents && !webContents.isDestroyed ? webContents : null
    const handlerBuilder = binding?.buildHandlers ?? null

    if (
      element === this.boundElement &&
      usableWebContents === this.boundWebContents &&
      handlerBuilder === this.boundHandlerBuilder
    ) {
      return
    }

    this.clearCommandListeners()
    if (!element || !usableWebContents || !handlerBuilder) return

    try {
      this.commandCleanup = bindActiveContentViewCommandListeners(
        element,
        handlerBuilder(usableWebContents),
      )
      this.boundElement = element
      this.boundWebContents = usableWebContents
      this.boundHandlerBuilder = handlerBuilder
    } catch (error) {
      console.error('[active-contentview-command-service] failed to bind listeners', error)
      this.clearCommandListeners()
    }
  }

  private clearCommandListeners(): void {
    const cleanup = this.commandCleanup
    this.commandCleanup = null
    this.boundElement = null
    this.boundWebContents = null
    this.boundHandlerBuilder = null
    try {
      cleanup?.()
    } catch (error) {
      console.error('[active-contentview-command-service] failed to clean up listeners', error)
    }
  }

  private clearRegistrySubscription(): void {
    const cleanup = this.registryCleanup
    this.registryCleanup = null
    this.clearCommandListeners()
    try {
      cleanup?.()
    } catch (error) {
      console.error('[active-contentview-command-service] failed to unsubscribe registry', error)
    }
  }
}
