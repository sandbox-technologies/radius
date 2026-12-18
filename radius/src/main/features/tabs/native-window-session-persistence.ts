import type { NativeSessionCapture } from './native-session-snapshot'

export interface WindowSessionPersistencePolicy {
  /** Main-owned application-policy fence, never an unversioned UI projection. */
  revision: number
  excludedBrowserTabIds: ReadonlySet<number>
}

export interface NativeWindowSessionPersistencePorts {
  capture(): Promise<NativeSessionCapture>
  policy(): WindowSessionPersistencePolicy
  /** Prepare off-thread, then recheck current immediately before committing. */
  persist(capture: NativeSessionCapture, excluded: ReadonlySet<number>, current: () => boolean): Promise<'written' | 'skipped' | 'stale'>
  observe(changed: () => void, closed: () => void): () => void
  report(error: unknown): void
  schedule(callback: () => void): unknown
  cancel(timer: unknown): void
  /** Yield the main loop for a bounded retry, not a synchronous spin. */
  yield(): Promise<void>
}

/** A window-owned native persistence drain. UI subscriptions do not own it.
 * The application must supply a versioned, main-owned exclusion policy before
 * wiring this into production. It never solicits a renderer flush or saves a
 * stale capture as a fallback when that policy is unavailable.
 */
export class NativeWindowSessionPersistence {
  private live = false
  private disposed = false
  private generation = 0
  private revision = 0
  private pending: Promise<boolean> | null = null
  private timer: unknown = null
  private unsubscribe: (() => void) | null = null

  constructor(private readonly ports: NativeWindowSessionPersistencePorts) {}

  start(): void {
    if (this.disposed) throw new Error('Native persistence window is closed')
    if (this.live) return
    this.live = true
    this.generation++
    try { this.unsubscribe = this.ports.observe(this.changed, this.dispose) }
    catch (error) { this.live = false; throw error }
    this.changed()
  }

  private readonly changed = (): void => {
    if (!this.live) return
    this.revision++
    this.clearTimer()
    this.timer = this.ports.schedule(() => {
      this.timer = null
      void this.flush().catch(this.ports.report)
    })
  }

  flush(): Promise<boolean> {
    this.clearTimer()
    if (!this.live) return Promise.reject(new Error('Native persistence window is closed'))
    // There is at most one encoder/write drain per window. A second requester
    // shares its result; native and policy fences cover changes while waiting.
    if (this.pending) return this.pending
    const generation = this.generation
    const pending = this.captureAndWrite(generation)
    this.pending = pending
    void pending.finally(() => { if (this.pending === pending) this.pending = null }).catch(() => {})
    return pending
  }

  private async captureAndWrite(generation: number): Promise<boolean> {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (!this.live || this.generation !== generation) throw new Error('Native persistence window is closed')
      const revision = this.revision
      const policy = this.ports.policy()
      if (!Number.isSafeInteger(policy.revision) || policy.revision < 0) throw new Error('Invalid session policy revision')
      // Copy before crossing the native async boundary. An in-place policy
      // mutation must not change what this capture is joined to.
      const excluded = new Set(policy.excludedBrowserTabIds)
      for (const id of excluded) {
        if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid session policy tab identity')
      }
      let capture: NativeSessionCapture
      try {
        capture = await this.ports.capture()
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('changed during capture') || attempt === 4) throw error
        await this.ports.yield()
        continue
      }
      if (!this.live || this.generation !== generation) throw new Error('Native persistence window is closed')
      if (this.ports.policy().revision !== policy.revision) {
        if (attempt === 4) throw new Error('Session policy changed during capture')
        await this.ports.yield()
        continue
      }
      const result = await this.ports.persist(capture, excluded, () => {
        if (!this.live || this.generation !== generation) throw new Error('Native persistence window is closed')
        return this.ports.policy().revision === policy.revision
      })
      // A close can land after the atomic rename but before the worker has
      // acknowledged it. A concurrent quit shares this drain and cancels its
      // debounce, so do not acknowledge a capture older than that close.
      if (result !== 'stale' && revision === this.revision) return true
      if (attempt === 4) throw new Error('Native session changed during preparation')
      await this.ports.yield()
    }
    throw new Error('Native session capture did not settle')
  }

  private clearTimer(): void {
    if (this.timer === null) return
    this.ports.cancel(this.timer)
    this.timer = null
  }

  readonly dispose = (): void => {
    if (this.disposed) return
    this.disposed = true
    this.live = false
    this.generation++
    this.clearTimer()
    this.unsubscribe?.()
    this.unsubscribe = null
  }
}
