import type { RendererTabSplitMenuService } from '@renderer/features/tabs/runtime/renderer-tab-split-menu-service'
import type { NativeBrowserShellIntent } from '@shared/native-shell/contracts'
import type {
  SplitWithTabMenuHideRequest,
  SplitWithTabMenuShowRequest,
  SplitWithTabMenuShowResponse,
} from '@shared/split-with-tab/contracts'
import type { TabSearchHoverPreviewEvent } from '@shared/tab-search/contracts'
import { executeMainWindowSplit, isMainOwnedWindow } from '@renderer/browser-runtime/window-session'

type OpenSplitMenuIntent = Extract<
  NativeBrowserShellIntent,
  { action: 'open-split-menu' }
>

export interface NativeBrowserShellTabPreviewController {
  set: (tabId: number | null) => unknown
}

export interface NativeBrowserShellSplitMenuHost {
  hide: (request: SplitWithTabMenuHideRequest) => Promise<boolean>
  show: (request: SplitWithTabMenuShowRequest) => Promise<SplitWithTabMenuShowResponse>
  subscribePreview: (
    listener: (event: TabSearchHoverPreviewEvent) => void,
  ) => () => void
  reportError: (error: unknown) => void
}

export interface NativeBrowserShellSplitMenuOpenRequest {
  anchorRect: SplitWithTabMenuShowRequest['anchorRect']
  coordinateSpace: NonNullable<SplitWithTabMenuShowRequest['coordinateSpace']>
  includeCommands: boolean
  placement: NonNullable<SplitWithTabMenuShowRequest['placement']>
  cellId?: string | null
  tabId: number
}

function createPromptId(): string {
  const suffix = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}:${Math.random().toString(36).slice(2)}`
  return `native-split-with-tab:${suffix}`
}

export function createWindowNativeBrowserShellSplitMenuHost(): NativeBrowserShellSplitMenuHost {
  return {
    hide: (request) => window.browserShell.hideSplitWithTabMenu(request),
    show: (request) => window.browserShell.showSplitWithTabMenu(request),
    subscribePreview: (listener) => window.browserShell.onTabSearchHoverPreview(listener),
    reportError: (error) => console.error('[native-browser-shell] split-with-tab menu failed', error),
  }
}

/**
 * Non-React presentation coordinator for the native shell's split menu. It
 * owns one prompt at a time while the tab application service owns candidate
 * projection, identity validation, and semantic split commands.
 */
export class NativeBrowserShellSplitMenuService {
  private generation = 0
  private promptId: string | null = null

  constructor(
    private readonly application: Pick<RendererTabSplitMenuService, 'apply' | 'prepare'>,
    private readonly host: NativeBrowserShellSplitMenuHost,
    private readonly preview: NativeBrowserShellTabPreviewController,
  ) {}

  async open(intent: OpenSplitMenuIntent): Promise<void> {
    await this.openAt({
      anchorRect: intent.anchorRect,
      coordinateSpace: 'view',
      includeCommands: true,
      placement: 'below',
      cellId: intent.cellId,
      tabId: intent.tabId,
    })
  }

  async openAt(request: NativeBrowserShellSplitMenuOpenRequest): Promise<void> {
    if (isMainOwnedWindow()) {
      await executeMainWindowSplit('show', { tabId: request.tabId, cellId: request.cellId,
        anchorRect: request.anchorRect, coordinateSpace: request.coordinateSpace, placement: request.placement })
      return
    }
    if (this.promptId) return
    const promptId = createPromptId()
    const generation = ++this.generation
    this.promptId = promptId
    let unsubscribePreview: (() => void) | null = null
    const isCurrent = () => this.promptId === promptId && this.generation === generation

    try {
      const presentation = await this.application.prepare({
        includeCommands: request.includeCommands,
        sourceTabId: request.tabId,
      })
      if (!isCurrent() || !presentation) return
      unsubscribePreview = this.host.subscribePreview((payload) => {
        if (isCurrent() && payload.promptId === promptId) {
          this.preview.set(payload.tabId)
        }
      })
      const response = await this.host.show({
        promptId,
        anchorRect: request.anchorRect,
        coordinateSpace: request.coordinateSpace,
        placement: request.placement,
        sourceCellId: request.cellId,
        sourceTabId: request.tabId,
        tabs: presentation.tabs,
        ...(presentation.commands ? { commands: presentation.commands } : {}),
      })
      if (!isCurrent()) return
      await this.application.apply(response, {
        sourceNativeLayoutRevision: presentation.sourceNativeLayoutRevision,
        sourceNativeRevision: presentation.sourceNativeRevision,
        sourceCellId: request.cellId ?? null,
        sourceTabId: request.tabId,
      })
    } catch (error) {
      if (isCurrent()) this.host.reportError(error)
    } finally {
      unsubscribePreview?.()
      if (isCurrent()) {
        this.promptId = null
        this.preview.set(null)
      }
    }
  }

  dispose(): void {
    const promptId = this.promptId
    this.generation += 1
    this.promptId = null
    this.preview.set(null)
    if (promptId) void this.host.hide({ promptId })
  }
}
