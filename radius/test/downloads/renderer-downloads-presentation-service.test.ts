import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  DownloadActionResponse,
  DownloadsClearResponse,
} from '../../src/shared/downloads/contracts.ts'
import type {
  DownloadEvent,
  DownloadRecord,
} from '../../src/shared/downloads/types.ts'
import {
  RendererDownloadsPresentationService,
  resolveRendererDownloadsPresentation,
  type RendererDownloadsApi,
  type RendererDownloadsPresentationScheduler,
} from '../../src/renderer/features/downloads/renderer-downloads-presentation-service.ts'
import {
  DOWNLOADS_COMPLETION_SHIMMER_MS,
  DOWNLOADS_MINIMUM_PROGRESS_MS,
  updateMinimumDownloadProgress,
} from '../../src/renderer/features/downloads/minimum-download-progress.ts'

const STARTED_AT = 1_000

function download(
  state: DownloadRecord['state'],
  overrides: Partial<DownloadRecord> = {},
): DownloadRecord {
  return {
    id: 'download-1',
    url: 'https://example.test/file.zip',
    filename: 'file.zip',
    savePath: '/tmp/file.zip',
    state,
    progress: {
      receivedBytes: 25,
      totalBytes: 100,
      bytesPerSecond: 10,
      fraction: 0.25,
    },
    capabilities: {
      canPause: state === 'active',
      canResume: state === 'paused',
      canCancel: state === 'active' || state === 'paused',
      canOpen: state === 'completed',
      canShowInFolder: state === 'completed',
    },
    startedAt: STARTED_AT,
    lifecycleStage: state === 'active' ? 'downloading' : state,
    receivedBytes: 25,
    totalBytes: 100,
    bytesPerSecond: 10,
    status: state === 'active' ? 'progressing' : state,
    ...overrides,
  }
}

class FakeDownloadsApi implements RendererDownloadsApi {
  items: DownloadRecord[] = []
  updated = new Set<(download: DownloadRecord) => void>()
  removed = new Set<(payload: { id: string }) => void>()
  events = new Set<(event: DownloadEvent) => void>()

  list = async (): Promise<DownloadRecord[]> => [...this.items]
  clear = async (): Promise<DownloadsClearResponse> => {
    const count = this.items.length
    this.items = []
    return { count }
  }
  remove = async (id: string): Promise<DownloadActionResponse> => {
    this.items = this.items.filter((item) => item.id !== id)
    return { success: true }
  }
  onDownloadUpdated = (listener: (item: DownloadRecord) => void): (() => void) => {
    this.updated.add(listener)
    return () => this.updated.delete(listener)
  }
  onDownloadRemoved = (listener: (payload: { id: string }) => void): (() => void) => {
    this.removed.add(listener)
    return () => this.removed.delete(listener)
  }
  onDownloadEvent = (listener: (event: DownloadEvent) => void): (() => void) => {
    this.events.add(listener)
    return () => this.events.delete(listener)
  }

  emitUpdated(item: DownloadRecord): void {
    this.items = [item]
    for (const listener of this.updated) listener(item)
  }

  emitRemoved(id: string): void {
    this.items = this.items.filter((item) => item.id !== id)
    for (const listener of this.removed) listener({ id })
  }
}

function scheduler(now: () => number): RendererDownloadsPresentationScheduler {
  return {
    clearInterval: () => {},
    clearTimeout: () => {},
    now,
    setInterval: () => 1 as unknown as ReturnType<typeof setInterval>,
    setTimeout: () => 2 as unknown as ReturnType<typeof setTimeout>,
  }
}

test('download presentation derives progress completion and shimmer without React state', () => {
  const active = download('active')
  const started = updateMinimumDownloadProgress(null, active, STARTED_AT)
  assert.ok(started)

  const activeSnapshot = resolveRendererDownloadsPresentation(
    new Map([[active.id, active]]),
    started,
    STARTED_AT,
  )
  assert.equal(activeSnapshot.shouldShowDownloadsButton, true)
  assert.equal(activeSnapshot.showDownloadProgress, true)
  assert.equal(activeSnapshot.downloadProgress, 0.25)

  const completedAt = STARTED_AT + 100
  const completed = updateMinimumDownloadProgress(
    started,
    download('completed', { completedAt }),
    completedAt,
  )
  assert.ok(completed)
  const completingSnapshot = resolveRendererDownloadsPresentation(
    new Map([[active.id, download('completed', { completedAt })]]),
    completed,
    completedAt,
  )
  assert.equal(completingSnapshot.isDownloadProgressCompleting, true)
  assert.equal(
    completingSnapshot.downloadProgressCompletionMs,
    DOWNLOADS_MINIMUM_PROGRESS_MS - 100,
  )

  const shimmerSnapshot = resolveRendererDownloadsPresentation(
    new Map([[active.id, download('completed', { completedAt })]]),
    completed,
    STARTED_AT + DOWNLOADS_MINIMUM_PROGRESS_MS,
  )
  assert.equal(shimmerSnapshot.showDownloadProgress, false)
  assert.equal(shimmerSnapshot.isDownloadIconShimmering, true)
  const settledSnapshot = resolveRendererDownloadsPresentation(
    new Map([[active.id, download('completed', { completedAt })]]),
    completed,
    STARTED_AT + DOWNLOADS_MINIMUM_PROGRESS_MS + DOWNLOADS_COMPLETION_SHIMMER_MS,
  )
  assert.equal(settledSnapshot.isDownloadIconShimmering, false)
})

test('download presentation service shares one window-lifetime subscription across owners', async () => {
  let now = STARTED_AT
  const api = new FakeDownloadsApi()
  const service = new RendererDownloadsPresentationService(api, scheduler(() => now))
  const firstOwner = {}
  const secondOwner = {}
  let notifications = 0
  const unsubscribe = service.subscribe(() => { notifications += 1 })

  service.retain(firstOwner)
  service.retain(secondOwner)
  await Promise.resolve()
  assert.equal(api.updated.size, 1)

  now += 50
  api.emitUpdated(download('active'))
  assert.equal(service.getSnapshot().hasActiveDownload, true)
  assert.equal(service.getSnapshot().downloadProgress, 0.25)
  assert.ok(notifications > 0)

  service.release(firstOwner)
  assert.equal(api.updated.size, 1)
  service.release(secondOwner)
  assert.equal(api.updated.size, 0)
  assert.equal(api.removed.size, 0)
  assert.equal(api.events.size, 0)
  unsubscribe()
})

test('a pending list() result does not overwrite a newer push update', async () => {
  const now = STARTED_AT
  let poll: (() => void) | null = null
  const sched = {
    ...scheduler(() => now),
    setInterval: (cb: () => void, delayMs: number) => {
      if (delayMs === 700) poll = cb
      return 1 as unknown as ReturnType<typeof setInterval>
    },
  }
  const api = new FakeDownloadsApi()
  const service = new RendererDownloadsPresentationService(api, sched)
  service.retain({})
  await Promise.resolve()

  api.emitUpdated(download('active'))
  assert.ok(poll)

  let resolveList!: (items: DownloadRecord[]) => void
  api.list = () => new Promise((resolve) => { resolveList = resolve })
  poll()
  const stale = [download('active')]

  const newer = download('active', {
    progress: { receivedBytes: 60, totalBytes: 100, bytesPerSecond: 10, fraction: 0.6 },
  })
  api.emitUpdated(newer)
  assert.equal(service.getSnapshot().downloadProgress, 0.6)

  resolveList(stale)
  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.equal(service.getSnapshot().downloadProgress, 0.6)
})

test('a pending list() result does not restore a download removed while in flight', async () => {
  const now = STARTED_AT
  let poll: (() => void) | null = null
  const sched = {
    ...scheduler(() => now),
    setInterval: (cb: () => void, delayMs: number) => {
      if (delayMs === 700) poll = cb
      return 1 as unknown as ReturnType<typeof setInterval>
    },
  }
  const api = new FakeDownloadsApi()
  const service = new RendererDownloadsPresentationService(api, sched)
  service.retain({})
  await Promise.resolve()

  const active = download('active')
  api.emitUpdated(active)
  assert.ok(poll)

  let resolveList!: (items: DownloadRecord[]) => void
  api.list = () => new Promise((resolve) => { resolveList = resolve })
  poll()

  api.emitRemoved(active.id)
  assert.equal(service.getSnapshot().downloads.length, 0)

  resolveList([active])
  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.equal(service.getSnapshot().downloads.length, 0)
})

test('a pending list() result does not restore a download removed via removeDownload', async () => {
  const now = STARTED_AT
  let poll: (() => void) | null = null
  const sched = {
    ...scheduler(() => now),
    setInterval: (cb: () => void, delayMs: number) => {
      if (delayMs === 700) poll = cb
      return 1 as unknown as ReturnType<typeof setInterval>
    },
  }
  const api = new FakeDownloadsApi()
  const service = new RendererDownloadsPresentationService(api, sched)
  service.retain({})
  await Promise.resolve()

  const active = download('active')
  api.emitUpdated(active)
  assert.ok(poll)

  let resolveList!: (items: DownloadRecord[]) => void
  api.list = () => new Promise((resolve) => { resolveList = resolve })
  poll()

  await service.removeDownload(active.id)
  assert.equal(service.getSnapshot().downloads.length, 0)

  resolveList([active])
  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.equal(service.getSnapshot().downloads.length, 0)
})
