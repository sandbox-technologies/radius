import {
  WARM_NEWTAB_ADOPT_ACK_TIMEOUT_MS,
  WARM_NEWTAB_PAGE_ADOPT_ACK_CHANNEL,
  WARM_NEWTAB_PAGE_ADOPT_CHANNEL,
  WARM_NEWTAB_PAGE_ADOPT_COMMIT_CHANNEL,
} from '../tabs/warm-newtab-surface.ts'

/**
 * Warm newtab surface keeper — the SINGLETON adoption source for Cmd+T.
 *
 * One reset-on-adopt warm surface per window (not a pool): the chat page is
 * a stateful app, so "reset one known surface via an explicit handshake"
 * beats pool lifecycle management. The keeper owns exactly one hidden,
 * detached, already-navigated chat surface at a time:
 *
 *   spawn (idle) → page hydrates → reset while hidden → reset ACK → READY
 *   adopt(): promote/attach/activate (adoptSurface seam) →
 *   'newtab:adopt-commit' → refill on idle.
 *
 * Every failure mode (no surface, not prepared yet, prepare timeout, promote
 * throw) resolves adopt() to false so the caller can run the unchanged
 * immediate-load + boot-shell cold path. The consumed/failed surface is
 * never reused; refill happens off the interaction path via idle callback.
 */

export interface WarmNewtabSurfaceHandle {
  readonly id: number
  readonly isDestroyed: boolean
  readonly url: string
  destroy(): void
  addEventListener?: (type: string, listener: () => void) => void
  removeEventListener?: (type: string, listener: () => void) => void
  internalPages?: {
    onMessage?: (channel: string, listener: (payload: unknown) => void) => (() => void) | undefined
    postMessage?: (channel: string, payload?: unknown) => void
  }
}

export interface WarmNewtabSurfaceKeeperOptions<H extends WarmNewtabSurfaceHandle> {
  /** Create the hidden detached navigated surface (tab-manager seam). */
  createSurface: () => H
  /**
   * Promote + attach + activate + focus the acked surface as the window's
   * new active tab. Runs synchronously on the interaction path; throws on
   * failure (the keeper destroys the surface and reports false).
   */
  adoptSurface: (handle: H) => void
  /**
   * Host-side bridge for the hidden page's corona API during its hidden
   * boot (installRadiusCoreSurfaceHostApiBridge). Cleaned up right before
   * adoptSurface — tab-manager attach installs the tab-lifetime bridge.
   */
  installHostBridge?: (handle: H) => () => void
  /** Presentation generation the hidden page must prove before adoption. */
  presentationGeneration: string
  /** Reports the exact prepared identity so main can promote it directly. */
  onAvailabilityChanged?: (ready: boolean, webContentsId: number | null) => void
  /**
   * Defer work off the interaction path. Returns a cancel function.
   * Used for replacement surfaces and never forced through an idle timeout.
   */
  scheduleIdle?: (callback: () => void) => () => void
  /** Startup-only scheduler; may use a bounded idle deadline before input. */
  scheduleInitialIdle?: (callback: () => void) => () => void
  ackTimeoutMs?: number
  log?: Pick<Console, 'info' | 'warn'>
}

interface WarmSurfaceRecord<H extends WarmNewtabSurfaceHandle> {
  handle: H
  hydrated: boolean
  prepared: boolean
  preparing: boolean
  adoptId: string | null
  cleanups: Array<() => void>
}

export interface ClaimedWarmNewtabSurface<H extends WarmNewtabSurfaceHandle> {
  handle: H
  commit: () => void
}

const IDLE_REFILL_QUIET_MS = 2_000
const INITIAL_PREWARM_DELAY_MS = 250
const INITIAL_PREWARM_IDLE_TIMEOUT_MS = 1_500

function defaultScheduleInitialIdle(callback: () => void): () => void {
  let cancelled = false
  let idleId: number | null = null
  const startupTimer = setTimeout(() => {
    if (cancelled) return
    if (typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function') {
      idleId = requestIdleCallback(() => {
        idleId = null
        if (!cancelled) callback()
      }, { timeout: INITIAL_PREWARM_IDLE_TIMEOUT_MS })
      return
    }
    callback()
  }, INITIAL_PREWARM_DELAY_MS)
  return () => {
    cancelled = true
    clearTimeout(startupTimer)
    if (idleId !== null && typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(idleId)
    }
  }
}

function defaultScheduleIdle(callback: () => void): () => void {
  let cancelled = false
  let idleId: number | null = null
  // Surface creation is intentionally expensive and synchronous today. Give
  // the completed mutation a real quiet window first, then require a genuine
  // renderer idle slot. A requestIdleCallback timeout would force this work
  // back into the interaction window under load—the exact opposite of
  // prewarming.
  const quietTimer = setTimeout(() => {
    if (cancelled) return
    if (typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function') {
      idleId = requestIdleCallback(() => {
        idleId = null
        if (!cancelled) callback()
      })
      return
    }
    callback()
  }, IDLE_REFILL_QUIET_MS)
  return () => {
    cancelled = true
    clearTimeout(quietTimer)
    if (idleId !== null && typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(idleId)
    }
  }
}

function payloadAdoptId(payload: unknown): string | null {
  if (payload === null || typeof payload !== 'object') return null
  const adoptId = (payload as { adoptId?: unknown }).adoptId
  return typeof adoptId === 'string' && adoptId ? adoptId : null
}

function isReadyChatCommand(payload: unknown, expectedGeneration: string): boolean {
  return (
    payload !== null &&
    typeof payload === 'object' &&
    (payload as { type?: unknown }).type === 'ready' &&
    (payload as { capabilities?: { warmNewtabReset?: unknown } }).capabilities?.warmNewtabReset === 1 &&
    (payload as { presentationGeneration?: unknown }).presentationGeneration === expectedGeneration
  )
}

export class WarmNewtabSurfaceKeeper<H extends WarmNewtabSurfaceHandle> {
  private record: WarmSurfaceRecord<H> | null = null
  private cancelScheduledSpawn: (() => void) | null = null
  private readonly refillHoldIds = new Set<string>()
  private lastReportedAvailability = false
  private adoptSequence = 0
  private initialSpawnScheduled = false
  private disposed = false

  constructor(private readonly options: WarmNewtabSurfaceKeeperOptions<H>) {}

  /** True when a hydrated and reset warm surface is waiting to be adopted. */
  isReady(): boolean {
    return this.record !== null && this.record.prepared && !this.record.handle.isDestroyed
  }

  /** Schedule the (re)creation of the singleton surface off the hot path. */
  ensureWarmSurface(): void {
    if (this.disposed || this.cancelScheduledSpawn || this.refillHoldIds.size > 0) return
    if (this.record && !this.record.handle.isDestroyed) return
    const isInitialSpawn = !this.initialSpawnScheduled
    this.initialSpawnScheduled = true
    const scheduleIdle = isInitialSpawn
      ? this.options.scheduleInitialIdle ?? this.options.scheduleIdle ?? defaultScheduleInitialIdle
      : this.options.scheduleIdle ?? defaultScheduleIdle
    this.cancelScheduledSpawn = scheduleIdle(() => {
      this.cancelScheduledSpawn = null
      this.spawn()
    })
  }

  /** Prevent replacement prewarm from competing with a native Cmd+T burst. */
  holdRefill(requestId: string): void {
    if (this.disposed || !requestId) return
    this.refillHoldIds.add(requestId)
    this.cancelScheduledSpawn?.()
    this.cancelScheduledSpawn = null
  }

  /** Resume replacement prewarm after main reports the native burst settled. */
  releaseRefill(requestId: string): void {
    if (!requestId) return
    this.refillHoldIds.delete(requestId)
    if (this.refillHoldIds.size === 0) this.ensureWarmSurface()
  }

  /**
   * Adopt the warm surface for a Cmd+T press. Resolves true when the REAL
   * page was presented; false means the caller must run the cold path. The
   * reset ACK happened while hidden, so this path contains no timer or page
   * round trip.
   */
  async adopt(options: {
    onReserved?: () => void
    /** Override presentation for this adoption (for example, group placement). */
    adoptSurface?: (handle: H) => void
  } = {}): Promise<boolean> {
    const record = this.record
    if (this.disposed || !record || !record.prepared || !record.adoptId || record.handle.isDestroyed) {
      // Correct any stale readiness (e.g. the hidden renderer died between
      // the last report and this press) and start rebuilding.
      if (record && record.handle.isDestroyed) {
        this.teardownRecord(record)
        this.record = null
      }
      this.reportAvailability(false)
      this.ensureWarmSurface()
      return false
    }
    // Consume the singleton up front: a burst's second press must never
    // race the same surface.
    this.record = null
    this.reportAvailability(false)
    try {
      options.onReserved?.()
    } catch (error) {
      ;(this.options.log ?? console).warn('[warm-newtab] reservation callback failed', error)
    }

    this.cleanupRecord(record)
    let adopted = false
    try {
      ;(options.adoptSurface ?? this.options.adoptSurface)(record.handle)
      this.commitRecord(record)
      adopted = true
    } catch (error) {
      ;(this.options.log ?? console).warn('[warm-newtab] promote/attach failed; falling back to cold path', error)
      this.teardownRecord(record)
    }
    this.ensureWarmSurface()
    return adopted
  }

  /** Return the exact prepared handle without transferring keeper ownership. */
  preparedSurfaceHandle(webContentsId: number): H | null {
    const record = this.record
    if (
      this.disposed ||
      !record ||
      !record.prepared ||
      record.handle.isDestroyed ||
      record.handle.id !== webContentsId
    ) return null
    return record.handle
  }

  /**
   * Consume a prepared record after main promoted its exact native identity.
   * The caller attaches/projects the returned handle, then calls commit once
   * its tab-lifetime bridge is installed.
   */
  claimPromotedSurface(webContentsId: number): ClaimedWarmNewtabSurface<H> | null {
    const record = this.record
    if (
      this.disposed ||
      !record ||
      !record.prepared ||
      !record.adoptId ||
      record.handle.isDestroyed ||
      record.handle.id !== webContentsId
    ) return null

    this.record = null
    this.cleanupRecord(record)
    this.reportAvailability(false)
    this.ensureWarmSurface()
    let committed = false
    return {
      handle: record.handle,
      commit: () => {
        if (committed) return
        committed = true
        this.commitRecord(record)
      },
    }
  }

  /** Discard a record whose main-process native promotion was rejected. */
  rejectPromotedSurface(webContentsId: number): boolean {
    const record = this.record
    if (!record || record.handle.id !== webContentsId) return false
    this.record = null
    this.teardownRecord(record)
    this.reportAvailability(false)
    this.ensureWarmSurface()
    return true
  }

  dispose(): void {
    this.disposed = true
    this.cancelScheduledSpawn?.()
    this.cancelScheduledSpawn = null
    this.refillHoldIds.clear()
    if (this.record) {
      this.teardownRecord(this.record)
      this.record = null
    }
    this.reportAvailability(false)
  }

  private spawn(): void {
    if (this.disposed || (this.record && !this.record.handle.isDestroyed)) return
    const log = this.options.log ?? console
    let handle: H
    try {
      handle = this.options.createSurface()
    } catch (error) {
      log.warn('[warm-newtab] failed to create warm surface', error)
      return
    }
    const record: WarmSurfaceRecord<H> = {
      handle,
      hydrated: false,
      prepared: false,
      preparing: false,
      adoptId: null,
      cleanups: [],
    }
    this.record = record
    try {
      const cleanupHostBridge = this.options.installHostBridge?.(handle)
      if (cleanupHostBridge) record.cleanups.push(cleanupHostBridge)
    } catch (error) {
      log.warn('[warm-newtab] failed to install host bridge on warm surface', error)
    }
    // The page announces hydration via chat:command {type:'ready'} once the
    // app chunk mounted the real editor and consumed this surface's complete
    // presentation seed — that is the "warm" condition.
    const unsubscribeReady = handle.internalPages?.onMessage?.('chat:command', (payload) => {
      if (!isReadyChatCommand(payload, this.options.presentationGeneration)) return
      if (this.record !== record || record.handle.isDestroyed) return
      record.hydrated = true
      this.prepareRecord(record)
    })
    if (unsubscribeReady) record.cleanups.push(unsubscribeReady)
    // A dead hidden renderer must drop readiness immediately so main never
    // attempts to promote a stale native identity.
    if (typeof handle.addEventListener === 'function') {
      const onGone = (): void => {
        if (this.record !== record) return
        this.record = null
        this.teardownRecord(record)
        this.reportAvailability(false)
        if (!this.disposed) this.ensureWarmSurface()
      }
      handle.addEventListener('render-process-gone', onGone)
      record.cleanups.push(() => handle.removeEventListener?.('render-process-gone', onGone))
    }
  }

  private prepareRecord(record: WarmSurfaceRecord<H>): void {
    if (
      this.disposed ||
      this.record !== record ||
      !record.hydrated ||
      record.prepared ||
      record.preparing ||
      record.handle.isDestroyed
    ) return
    const log = this.options.log ?? console
    const ackTimeoutMs = this.options.ackTimeoutMs ?? WARM_NEWTAB_ADOPT_ACK_TIMEOUT_MS
    this.adoptSequence += 1
    const adoptId = `warm-newtab-adopt:${this.adoptSequence}:${Date.now()}`
    record.preparing = true
    let settled = false
    let unsubscribeAck: (() => void) | undefined
    let timeoutId: ReturnType<typeof setTimeout> | null = null
    const settle = (prepared: boolean): void => {
      if (settled) return
      settled = true
      if (timeoutId !== null) clearTimeout(timeoutId)
      try {
        unsubscribeAck?.()
      } catch {
        // Handle teardown raced the unsubscribe.
      }
      record.preparing = false
      if (prepared && this.record === record && !record.handle.isDestroyed) {
        record.prepared = true
        record.adoptId = adoptId
        this.reportAvailability(true, record.handle.id)
        return
      }
      if (this.record === record) {
        this.record = null
        this.teardownRecord(record)
        this.reportAvailability(false)
        if (!this.disposed) this.ensureWarmSurface()
      }
    }

    unsubscribeAck = record.handle.internalPages?.onMessage?.(
      WARM_NEWTAB_PAGE_ADOPT_ACK_CHANNEL,
      (payload) => {
        if (settled || payloadAdoptId(payload) !== adoptId) return
        settle(!record.handle.isDestroyed)
      },
    )
    if (!unsubscribeAck) {
      settle(false)
      return
    }

    timeoutId = setTimeout(() => {
      log.warn('[warm-newtab] hidden prepare ack timed out; rebuilding warm surface', {
        adoptId,
        ackTimeoutMs,
        webContentsId: record.handle.isDestroyed ? null : record.handle.id,
      })
      settle(false)
    }, ackTimeoutMs)

    record.handle.internalPages?.postMessage?.(WARM_NEWTAB_PAGE_ADOPT_CHANNEL, { adoptId })
  }

  private commitRecord(record: WarmSurfaceRecord<H>): void {
    if (!record.adoptId || record.handle.isDestroyed) return
    record.handle.internalPages?.postMessage?.(WARM_NEWTAB_PAGE_ADOPT_COMMIT_CHANNEL, {
      adoptId: record.adoptId,
      browserTabId: record.handle.id,
    })
  }

  private cleanupRecord(record: WarmSurfaceRecord<H>): void {
    for (const cleanup of record.cleanups.splice(0)) {
      try {
        cleanup()
      } catch {
        // Already gone.
      }
    }
  }

  private teardownRecord(record: WarmSurfaceRecord<H>): void {
    this.cleanupRecord(record)
    if (!record.handle.isDestroyed) {
      try {
        record.handle.destroy()
      } catch {
        // Renderer teardown raced the destroy.
      }
    }
  }

  private reportAvailability(ready: boolean, webContentsId: number | null = null): void {
    if (this.lastReportedAvailability === ready) return
    this.lastReportedAvailability = ready
    try {
      this.options.onAvailabilityChanged?.(ready, ready ? webContentsId : null)
    } catch {
      // Availability reporting must never break the tab path.
    }
  }
}
