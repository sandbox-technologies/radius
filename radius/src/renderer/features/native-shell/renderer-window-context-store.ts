import type { PwaWindowContext } from '@shared/pwa/contracts'

export interface RendererWindowContextSnapshot {
  context: PwaWindowContext
  ready: boolean
  revision: number
}

const INITIAL_SNAPSHOT: RendererWindowContextSnapshot = {
  context: { mode: 'browser' },
  ready: false,
  revision: 0,
}

/**
 * Renderer-window source of truth for the kind of native window hosting this
 * renderer. The value is resolved before React mounts so native-shell policy
 * and standalone-window behavior do not depend on AppShell lifecycle.
 */
export class RendererWindowContextStore {
  private snapshot = INITIAL_SNAPSHOT
  private loading?: Promise<PwaWindowContext>

  // The window session starts this IPC before loading the renderer UI.
  // Native shell initialization consumes the same document's result.
  load(read: () => Promise<PwaWindowContext>): Promise<PwaWindowContext> {
    if (this.snapshot.ready) return Promise.resolve(this.snapshot.context)
    return this.loading ??= read().catch(error => {
      this.loading = undefined
      throw error
    })
  }

  private readonly listeners = new Set<() => void>()

  readonly getSnapshot = (): RendererWindowContextSnapshot => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  resolve(context: PwaWindowContext): boolean {
    this.loading = undefined
    if (this.snapshot.ready && this.snapshot.context === context) return false
    this.snapshot = {
      context,
      ready: true,
      revision: this.snapshot.revision + 1,
    }
    for (const listener of this.listeners) listener()
    return true
  }
}

export const rendererWindowContextStore = new RendererWindowContextStore()
