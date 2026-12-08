import type { NativeBrowserShellIntent } from '@shared/native-shell/contracts'
import type { BeginTearOutPreviewRequest, BeginTearOutPreviewResponse, ScreenPoint, ScreenRect, UpdateTearOutPreviewRequest } from './tab-tearout'

type TabTearOutIntent = Extract<NativeBrowserShellIntent, { action: 'tab-tear-out' }>

export interface NativeBrowserShellTabTearOutActions {
  beginTabTearOutPreview(tabId: number, pointer: ScreenPoint, tabRect: ScreenRect,
    options: Pick<BeginTearOutPreviewRequest, 'initialPhase' | 'orientation' | 'nativeDragOperationId'>): Promise<BeginTearOutPreviewResponse | null>
  cancelTabTearOutPreview(id: string, options: { mode: 'cancel' | 'discard' }): Promise<void>
  commitTabTearOut(id: string, tabId: number): Promise<void>
  updateTabTearOutPreview(id: string, pointer: ScreenPoint,
    options: Pick<UpdateTearOutPreviewRequest, 'phase' | 'tabRect'>): Promise<void>
}

export type NativeBrowserShellTabTearOutOutcome =
  | { status: 'accepted'; message: null }
  | { status: 'rejected'; message: string }

interface PendingPreviewUpdate {
  pointer: TabTearOutIntent['pointer']
  tabRect: TabTearOutIntent['tabRect']
}

interface NativeTabTearOutSession {
  actions: NativeBrowserShellTabTearOutActions
  latestSequence: number
  latestUpdate: PendingPreviewUpdate | null
  operationId: string
  phase: 'active' | 'committing' | 'cancelling'
  previewPromise: ReturnType<NativeBrowserShellTabTearOutActions['beginTabTearOutPreview']>
  updateDrain: Promise<void> | null
  tabId: number
}

function accepted(): NativeBrowserShellTabTearOutOutcome {
  return { status: 'accepted', message: null }
}

function rejected(message: string): NativeBrowserShellTabTearOutOutcome {
  return { status: 'rejected', message }
}

/**
 * Translates AppKit's synchronous drag stream into the asynchronous preview
 * session used by the Electron host. Swift owns pointer tracking, placement,
 * and the visible in-sidebar ghost; this service only buffers transport events
 * until main has allocated a preview session and then performs the semantic
 * commit/cancel operation.
 */
export class NativeBrowserShellTabTearOutService {
  private readonly sessions = new Map<string, NativeTabTearOutSession>()
  // Bounded terminal receipts absorb in-flight transport samples after native
  // commit/cancel, without reopening a preview or hiding genuine identity errors.
  private readonly retired = new Map<string, number>()

  private retire(session: NativeTabTearOutSession): void {
    if (this.sessions.get(session.operationId) === session) this.sessions.delete(session.operationId)
    this.retired.set(session.operationId, session.tabId)
    const oldest = this.retired.keys().next().value
    if (this.retired.size > 64 && oldest !== undefined) this.retired.delete(oldest)
  }

  private terminalReceipt(intent: TabTearOutIntent): NativeBrowserShellTabTearOutOutcome {
    return this.retired.get(intent.operationId) === intent.tabId
      ? accepted() : rejected('The native tear-out operation is no longer active.')
  }

  async handle(
    intent: TabTearOutIntent,
    actions: NativeBrowserShellTabTearOutActions,
  ): Promise<NativeBrowserShellTabTearOutOutcome> {
    switch (intent.phase) {
      case 'begin':
        return this.begin(intent, actions)
      case 'update':
        return this.update(intent)
      case 'commit':
        return this.commit(intent)
      case 'cancel':
        return this.cancel(intent)
    }
  }

  dispose(): void {
    const sessions = [...this.sessions.values()]
    this.sessions.clear()
    for (const session of sessions) {
      session.phase = 'cancelling'
      void session.previewPromise
        .then((preview) => preview
          ? session.actions.cancelTabTearOutPreview(preview.previewSessionId, { mode: 'discard' })
          : undefined)
        .catch(() => {})
    }
  }

  private async begin(
    intent: TabTearOutIntent,
    actions: NativeBrowserShellTabTearOutActions,
  ): Promise<NativeBrowserShellTabTearOutOutcome> {
    if (this.retired.has(intent.operationId)) return this.terminalReceipt(intent)
    const existing = this.sessions.get(intent.operationId)
    if (existing) {
      return existing.tabId === intent.tabId
        ? accepted()
        : rejected('The native tear-out operation belongs to another tab.')
    }

    const session: NativeTabTearOutSession = {
      actions,
      latestSequence: intent.sequence,
      latestUpdate: null,
      operationId: intent.operationId,
      phase: 'active',
      previewPromise: actions.beginTabTearOutPreview(
        intent.tabId,
        intent.pointer,
        intent.tabRect,
        {
          initialPhase: 'reordering',
          orientation: 'vertical',
          nativeDragOperationId: intent.operationId,
        },
      ),
      updateDrain: null,
      tabId: intent.tabId,
    }
    this.sessions.set(intent.operationId, session)

    try {
      const preview = await session.previewPromise
      if (!preview) {
        this.retire(session)
        // Main returns no preview when the native gesture has already ended.
        // The cancel event can still be in transit; don't surface an error.
        return accepted()
      }
      return accepted()
    } catch (error) {
      this.sessions.delete(intent.operationId)
      // A quick in-sidebar drag can end before main captures the source row.
      // Its cancelled allocation is expected, not a failed tear-out command.
      if (session.phase === 'cancelling') return accepted()
      throw error
    }
  }

  private async update(
    intent: TabTearOutIntent,
  ): Promise<NativeBrowserShellTabTearOutOutcome> {
    const session = this.sessions.get(intent.operationId)
    if (!session) return this.terminalReceipt(intent)
    if (session.tabId !== intent.tabId) {
      return rejected('The native tear-out update targeted another tab.')
    }
    if (intent.sequence <= session.latestSequence) return accepted()
    if (session.phase !== 'active') return accepted()

    session.latestSequence = intent.sequence
    session.latestUpdate = { pointer: intent.pointer, tabRect: intent.tabRect }
    await this.drainUpdates(session)
    return accepted()
  }

  private async commit(
    intent: TabTearOutIntent,
  ): Promise<NativeBrowserShellTabTearOutOutcome> {
    const session = this.sessions.get(intent.operationId)
    if (!session) return this.terminalReceipt(intent)
    if (session.tabId !== intent.tabId) {
      return rejected('The native tear-out commit targeted another tab.')
    }
    if (intent.sequence <= session.latestSequence || session.phase !== 'active') return accepted()

    session.latestSequence = intent.sequence
    session.phase = 'committing'
    try {
      await session.updateDrain
      const preview = await session.previewPromise
      if (!preview) return rejected('The native tear-out preview could not be created.')
      await session.actions.updateTabTearOutPreview(
        preview.previewSessionId,
        intent.pointer,
        { phase: 'lifting', tabRect: intent.tabRect },
      )
      // Pane placements commit synchronously in the native source. Only an
      // explicit outside-window release reaches this transport adapter.
      if (this.sessions.get(intent.operationId) !== session || session.phase !== 'committing') {
        return rejected('The native tear-out operation is no longer active.')
      }
      await session.actions.commitTabTearOut(preview.previewSessionId, intent.tabId)
      return accepted()
    } catch (error) {
      const preview = await session.previewPromise.catch(() => null)
      if (preview) {
        await session.actions.cancelTabTearOutPreview(
          preview.previewSessionId,
          { mode: 'discard' },
        ).catch(() => {})
      }
      throw error
    } finally {
      this.retire(session)
    }
  }

  private async cancel(
    intent: TabTearOutIntent,
  ): Promise<NativeBrowserShellTabTearOutOutcome> {
    const session = this.sessions.get(intent.operationId)
    if (!session) return accepted()
    if (session.tabId !== intent.tabId) {
      return rejected('The native tear-out cancellation targeted another tab.')
    }
    if (intent.sequence <= session.latestSequence || session.phase !== 'active') return accepted()

    session.latestSequence = intent.sequence
    session.phase = 'cancelling'
    try {
      await session.updateDrain?.catch(() => {})
      const preview = await session.previewPromise.catch(() => null)
      if (preview) {
        await session.actions.cancelTabTearOutPreview(
          preview.previewSessionId,
          { mode: 'cancel' },
        )
      }
      return accepted()
    } finally {
      this.retire(session)
    }
  }

  private drainUpdates(session: NativeTabTearOutSession): Promise<void> {
    if (session.updateDrain) return session.updateDrain
    session.updateDrain = (async () => {
      const preview = await session.previewPromise
      if (!preview) return
      while (session.phase === 'active' && session.latestUpdate) {
        const update = session.latestUpdate
        session.latestUpdate = null
        await session.actions.updateTabTearOutPreview(
          preview.previewSessionId,
          update.pointer,
          { phase: 'lifting', tabRect: update.tabRect },
        )
      }
    })().finally(() => {
      session.updateDrain = null
      if (this.sessions.get(session.operationId) === session
        && session.phase === 'active' && session.latestUpdate) {
        void this.drainUpdates(session).catch(() => {})
      }
    })
    return session.updateDrain
  }
}
