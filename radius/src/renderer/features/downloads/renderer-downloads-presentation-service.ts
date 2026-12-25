import type {
  DownloadActionResponse,
  DownloadsClearResponse,
} from '@shared/downloads/contracts'
import type { DownloadEvent, DownloadRecord } from '@shared/downloads/types'
import {
  getActiveTrayDownload,
  getSortedDownloads,
  getVisibleTrayDownloads,
  shouldShowDownloadsButton,
} from '@shared/downloads/visibility'

import {
  DOWNLOADS_COMPLETION_SHIMMER_MS,
  updateMinimumDownloadProgress,
  type MinimumDownloadProgress,
} from './minimum-download-progress'

export interface RendererDownloadsApi {
  clear: () => Promise<DownloadsClearResponse>
  list: () => Promise<DownloadRecord[]>
  onDownloadEvent?: (listener: (event: DownloadEvent) => void) => () => void
  onDownloadRemoved: (listener: (payload: { id: string }) => void) => () => void
  onDownloadUpdated: (listener: (download: DownloadRecord) => void) => () => void
  remove: (id: string) => Promise<DownloadActionResponse>
}

export interface RendererDownloadsPresentationSnapshot {
  activeDownloadProgress: number
  downloadProgress: number
  downloadProgressCompletionMs: number
  downloads: readonly DownloadRecord[]
  hasActiveDownload: boolean
  isDownloadIconShimmering: boolean
  isDownloadProgressCompleting: boolean
  recentDownloads: readonly DownloadRecord[]
  shouldShowDownloadsButton: boolean
  showDownloadProgress: boolean
}

export interface RendererDownloadsPresentationScheduler {
  clearInterval: (handle: ReturnType<typeof setInterval>) => void
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => void
  now: () => number
  setInterval: (
    callback: () => void,
    delayMilliseconds: number,
  ) => ReturnType<typeof setInterval>
  setTimeout: (
    callback: () => void,
    delayMilliseconds: number,
  ) => ReturnType<typeof setTimeout>
}

const EMPTY_SNAPSHOT: RendererDownloadsPresentationSnapshot = {
  activeDownloadProgress: 0,
  downloadProgress: 0,
  downloadProgressCompletionMs: 0,
  downloads: [],
  hasActiveDownload: false,
  isDownloadIconShimmering: false,
  isDownloadProgressCompleting: false,
  recentDownloads: [],
  shouldShowDownloadsButton: false,
  showDownloadProgress: false,
}

const defaultScheduler: RendererDownloadsPresentationScheduler = {
  clearInterval: (handle) => globalThis.clearInterval(handle),
  clearTimeout: (handle) => globalThis.clearTimeout(handle),
  now: () => Date.now(),
  setInterval: (callback, delayMilliseconds) =>
    globalThis.setInterval(callback, delayMilliseconds),
  setTimeout: (callback, delayMilliseconds) =>
    globalThis.setTimeout(callback, delayMilliseconds),
}

function toDownloadsMap(items: readonly DownloadRecord[]): Map<string, DownloadRecord> {
  return new Map(items.map((item) => [item.id, item]))
}

export function resolveRendererDownloadsPresentation(
  downloadsById: ReadonlyMap<string, DownloadRecord>,
  minimumProgress: MinimumDownloadProgress | null,
  now: number,
): RendererDownloadsPresentationSnapshot {
  const downloads = getSortedDownloads([...downloadsById.values()])
  const recentDownloads = getVisibleTrayDownloads(downloads, now)
  const activeDownload = getActiveTrayDownload(recentDownloads)
  const activeDownloadProgress = activeDownload
    ? activeDownload.progress.fraction === null
      ? 0.18
      : Math.max(0.1, Math.min(1, activeDownload.progress.fraction))
    : 0
  const isDownloadProgressCompleting = activeDownload === null
    && minimumProgress !== null
    && minimumProgress.completionStartedAt !== null
    && minimumProgress.completionDeadline !== null
    && minimumProgress.completionDeadline > now
  const showDownloadProgress = activeDownload !== null || isDownloadProgressCompleting
  const downloadProgress = activeDownload
    ? activeDownloadProgress
    : minimumProgress?.completionStartProgress ?? 0
  const downloadProgressCompletionMs = isDownloadProgressCompleting
    ? Math.max(0, (minimumProgress?.completionDeadline ?? now) - now)
    : 0
  const downloadIconShimmerStartedAt = minimumProgress?.completionDeadline ?? null
  const isDownloadIconShimmering = activeDownload === null
    && downloadIconShimmerStartedAt !== null
    && downloadIconShimmerStartedAt <= now
    && downloadIconShimmerStartedAt + DOWNLOADS_COMPLETION_SHIMMER_MS > now

  return {
    activeDownloadProgress,
    downloadProgress,
    downloadProgressCompletionMs,
    downloads,
    hasActiveDownload: activeDownload !== null,
    isDownloadIconShimmering,
    isDownloadProgressCompleting,
    recentDownloads,
    shouldShowDownloadsButton: shouldShowDownloadsButton(downloads, now),
    showDownloadProgress,
  }
}

export class RendererDownloadsPresentationService {
  private readonly listeners = new Set<() => void>()
  private readonly owners = new Set<object>()
  private downloadsById = new Map<string, DownloadRecord>()
  private minimumProgress: MinimumDownloadProgress | null = null
  private snapshot: RendererDownloadsPresentationSnapshot = EMPTY_SNAPSHOT
  private generation = 0
  private mutationCount = 0
  private pollingHandle: ReturnType<typeof setInterval> | null = null
  private recencyHandle: ReturnType<typeof setInterval> | null = null
  private progressHandle: ReturnType<typeof setTimeout> | null = null
  private unsubscribers: Array<() => void> = []

  constructor(
    private readonly downloadsApi: RendererDownloadsApi | null,
    private readonly scheduler: RendererDownloadsPresentationScheduler = defaultScheduler,
  ) {}

  readonly getSnapshot = (): RendererDownloadsPresentationSnapshot => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  retain(owner: object): void {
    if (this.owners.has(owner)) return
    this.owners.add(owner)
    if (this.owners.size === 1) this.start()
  }

  release(owner: object): void {
    if (!this.owners.delete(owner) || this.owners.size > 0) return
    this.stop()
  }

  readonly clearDownloads = async (): Promise<void> => {
    if (!this.downloadsApi) return
    await this.downloadsApi.clear()
    await this.syncDownloads()
  }

  readonly removeDownload = async (id: string): Promise<void> => {
    if (!this.downloadsApi) return
    const { success } = await this.downloadsApi.remove(id)
    if (!success) return
    this.mutationCount += 1
    this.downloadsById.delete(id)
    if (this.minimumProgress?.downloadId === id) this.minimumProgress = null
    this.refresh(this.scheduler.now())
  }

  private start(): void {
    const api = this.downloadsApi
    this.generation += 1
    const generation = this.generation
    if (!api) {
      this.refresh(this.scheduler.now())
      return
    }

    this.unsubscribers = [
      api.onDownloadUpdated((download) => this.observeDownload(download)),
      api.onDownloadRemoved(({ id }) => this.removeObservedDownload(id)),
      api.onDownloadEvent?.((event) => {
        if (event.snapshot?.id) {
          this.observeDownload(event.snapshot)
        } else {
          this.refresh(this.scheduler.now())
        }
      }) ?? (() => {}),
    ]
    this.recencyHandle = this.scheduler.setInterval(() => {
      this.refresh(this.scheduler.now())
    }, 60_000)
    void this.syncDownloads(generation)
  }

  private stop(): void {
    this.generation += 1
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe()
    if (this.pollingHandle !== null) {
      this.scheduler.clearInterval(this.pollingHandle)
      this.pollingHandle = null
    }
    if (this.recencyHandle !== null) {
      this.scheduler.clearInterval(this.recencyHandle)
      this.recencyHandle = null
    }
    if (this.progressHandle !== null) {
      this.scheduler.clearTimeout(this.progressHandle)
      this.progressHandle = null
    }
  }

  private readonly observeDownload = (download: DownloadRecord): void => {
    const observedAt = this.scheduler.now()
    this.mutationCount += 1
    this.downloadsById.set(download.id, download)
    this.minimumProgress = updateMinimumDownloadProgress(
      this.minimumProgress,
      download,
      observedAt,
    )
    this.refresh(observedAt)
  }

  private readonly removeObservedDownload = (id: string): void => {
    this.mutationCount += 1
    this.downloadsById.delete(id)
    if (this.minimumProgress?.downloadId === id) this.minimumProgress = null
    this.refresh(this.scheduler.now())
  }

  private async syncDownloads(expectedGeneration = this.generation): Promise<void> {
    if (!this.downloadsApi) return
    const expectedMutationCount = this.mutationCount
    try {
      const items = await this.downloadsApi.list()
      if (
        expectedGeneration !== this.generation
        || this.owners.size === 0
        || expectedMutationCount !== this.mutationCount
      ) return
      this.downloadsById = toDownloadsMap(items)
      this.refresh(this.scheduler.now())
    } catch {
      // The next browser event or active-download poll retries the projection.
    }
  }

  private refresh(now: number): void {
    this.expireMinimumProgress(now)
    this.snapshot = resolveRendererDownloadsPresentation(
      this.downloadsById,
      this.minimumProgress,
      now,
    )
    this.scheduleProgressMilestone(now)
    this.reconcilePolling()
    for (const listener of this.listeners) listener()
  }

  private expireMinimumProgress(now: number): void {
    const deadline = this.minimumProgress?.completionDeadline
    if (deadline === null || deadline === undefined) return
    if (now >= deadline + DOWNLOADS_COMPLETION_SHIMMER_MS) {
      this.minimumProgress = null
    }
  }

  private scheduleProgressMilestone(now: number): void {
    if (this.progressHandle !== null) {
      this.scheduler.clearTimeout(this.progressHandle)
      this.progressHandle = null
    }
    const deadline = this.minimumProgress?.completionDeadline
    if (deadline === null || deadline === undefined) return
    const shimmerDeadline = deadline + DOWNLOADS_COMPLETION_SHIMMER_MS
    const nextMilestone = deadline > now ? deadline : shimmerDeadline > now ? shimmerDeadline : null
    if (nextMilestone === null) return
    this.progressHandle = this.scheduler.setTimeout(() => {
      this.progressHandle = null
      this.refresh(this.scheduler.now())
    }, Math.max(0, nextMilestone - now))
  }

  private reconcilePolling(): void {
    if (this.snapshot.hasActiveDownload) {
      if (this.pollingHandle !== null) return
      this.pollingHandle = this.scheduler.setInterval(() => {
        void this.syncDownloads()
      }, 700)
      return
    }
    if (this.pollingHandle !== null) {
      this.scheduler.clearInterval(this.pollingHandle)
      this.pollingHandle = null
    }
  }
}

export function createWindowRendererDownloadsPresentationService(): RendererDownloadsPresentationService {
  return new RendererDownloadsPresentationService(
    typeof window === 'undefined' ? null : window.browserShell.downloads,
  )
}

export const rendererDownloadsPresentationService =
  createWindowRendererDownloadsPresentationService()
