type SyncLifecycleService = {
  start(): void
  stop(): void
  accountChanged(): void
  subscribe(listener: () => void): () => void
}

/** Startup owns only this descriptor. Sync's import/crypto/profile graph starts
 * after a usable native window, and a quit during import cannot revive it. */
export class SyncLifecycle {
  private desired = false
  private loading: Promise<void> | undefined
  private service: SyncLifecycleService | undefined
  private readonly listeners = new Map<() => void, (() => void) | undefined>()

  constructor(private readonly load: () => Promise<SyncLifecycleService>,
    private readonly report: (error: unknown) => void) {}

  start(): void {
    if (this.desired) return
    this.desired = true
    if (this.service) { this.service.start(); return }
    this.loading ??= this.load().then(service => {
      this.service = service
      for (const listener of this.listeners.keys()) this.listeners.set(listener, service.subscribe(listener))
      if (this.desired) service.start()
    }).catch(error => { this.desired = false; this.report(error) }).finally(() => { this.loading = undefined })
  }

  accountChanged(): void { if (this.desired) this.service?.accountChanged() }

  stop(): void { this.desired = false; this.service?.stop() }

  subscribe(listener: () => void): () => void {
    // Each subscription owns its registration, even for the same callback.
    const callback = () => listener()
    this.listeners.set(callback, this.service?.subscribe(callback))
    return () => { this.listeners.get(callback)?.(); this.listeners.delete(callback) }
  }
}

export const browserSyncLifecycle = new SyncLifecycle(
  () => import('./sync-service').then(module => module.browserSync),
  error => console.error('[sync] Deferred startup failed', error),
)
