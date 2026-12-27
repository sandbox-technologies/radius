import assert from 'node:assert/strict'
import test from 'node:test'

import {
  WarmNewtabSurfaceKeeper,
  type WarmNewtabSurfaceHandle,
} from '../../src/renderer/features/tabs/runtime/warm-newtab-surface.ts'
import {
  WARM_NEWTAB_PAGE_ADOPT_ACK_CHANNEL,
  WARM_NEWTAB_PAGE_ADOPT_CHANNEL,
  WARM_NEWTAB_PAGE_ADOPT_COMMIT_CHANNEL,
  WARM_NEWTAB_SURFACE_DISABLE_ENV,
  WARM_NEWTAB_SURFACE_ENABLE_ENV,
  isWarmNewtabSurfaceDisabled,
  managedChatPrewarmEnabled,
} from '../../src/shared/tabs/warm-newtab-surface.ts'

type Listener = (payload: unknown) => void
const PRESENTATION_GENERATION = 'presentation:test'

test('managed windows prewarm by default and respect both opt-outs', () => {
  assert.equal(managedChatPrewarmEnabled({}), true)
  assert.equal(managedChatPrewarmEnabled({ [WARM_NEWTAB_SURFACE_ENABLE_ENV]: '0' }), false)
  assert.equal(managedChatPrewarmEnabled({
    [WARM_NEWTAB_SURFACE_ENABLE_ENV]: '1', [WARM_NEWTAB_SURFACE_DISABLE_ENV]: '1',
  }), false)
})

test('legacy warm newtab surface is opt-in and force-disable wins', () => {
  assert.equal(isWarmNewtabSurfaceDisabled({}), true)
  assert.equal(isWarmNewtabSurfaceDisabled({
    [WARM_NEWTAB_SURFACE_ENABLE_ENV]: '1',
  }), false)
  assert.equal(isWarmNewtabSurfaceDisabled({
    [WARM_NEWTAB_SURFACE_ENABLE_ENV]: '1',
    [WARM_NEWTAB_SURFACE_DISABLE_ENV]: '1',
  }), true)
})

class FakeSurfaceHandle implements WarmNewtabSurfaceHandle {
  readonly id: number
  isDestroyed = false
  readonly url = 'chrome-extension://ipfpagldkkhnhogkiickbhfhealnoimd/pages/chat/index.html'
  readonly posted: Array<{ channel: string; payload: unknown }> = []
  private readonly listeners = new Map<string, Set<Listener>>()
  private readonly domListeners = new Map<string, Set<() => void>>()
  /** When set, an incoming 'newtab:adopt' post is immediately acked. */
  autoAckAdopt = false

  constructor(id: number) {
    this.id = id
  }

  destroy(): void {
    this.isDestroyed = true
  }

  addEventListener(type: string, listener: () => void): void {
    let bucket = this.domListeners.get(type)
    if (!bucket) {
      bucket = new Set()
      this.domListeners.set(type, bucket)
    }
    bucket.add(listener)
  }

  removeEventListener(type: string, listener: () => void): void {
    this.domListeners.get(type)?.delete(listener)
  }

  crashRenderer(): void {
    this.isDestroyed = true
    for (const listener of [...(this.domListeners.get('render-process-gone') ?? [])]) {
      listener()
    }
  }

  emit(channel: string, payload: unknown): void {
    for (const listener of this.listeners.get(channel) ?? []) {
      listener(payload)
    }
  }

  readonly internalPages = {
    onMessage: (channel: string, listener: Listener): (() => void) => {
      let listeners = this.listeners.get(channel)
      if (!listeners) {
        listeners = new Set()
        this.listeners.set(channel, listeners)
      }
      listeners.add(listener)
      return () => {
        listeners?.delete(listener)
      }
    },
    postMessage: (channel: string, payload?: unknown): void => {
      this.posted.push({ channel, payload })
      if (channel === WARM_NEWTAB_PAGE_ADOPT_CHANNEL && this.autoAckAdopt) {
        const adoptId = (payload as { adoptId?: string })?.adoptId
        this.emit(WARM_NEWTAB_PAGE_ADOPT_ACK_CHANNEL, { adoptId })
      }
    },
  }
}

interface Harness {
  keeper: WarmNewtabSurfaceKeeper<FakeSurfaceHandle>
  handles: FakeSurfaceHandle[]
  adopted: FakeSurfaceHandle[]
  availability: boolean[]
  availableIds: Array<number | null>
  hostBridgeInstalls: FakeSurfaceHandle[]
  hostBridgeCleanups: FakeSurfaceHandle[]
  pendingIdle: Array<() => void>
  runIdle: () => void
  adoptSurfaceError?: Error
}

function createHarness(options: { ackTimeoutMs?: number; adoptSurfaceError?: Error } = {}): Harness {
  const harness: Partial<Harness> & {
    handles: FakeSurfaceHandle[]
    adopted: FakeSurfaceHandle[]
    availability: boolean[]
    availableIds: Array<number | null>
    hostBridgeInstalls: FakeSurfaceHandle[]
    hostBridgeCleanups: FakeSurfaceHandle[]
    pendingIdle: Array<() => void>
  } = {
    handles: [],
    adopted: [],
    availability: [],
    availableIds: [],
    hostBridgeInstalls: [],
    hostBridgeCleanups: [],
    pendingIdle: [],
  }
  const keeper = new WarmNewtabSurfaceKeeper<FakeSurfaceHandle>({
    createSurface: () => {
      const handle = new FakeSurfaceHandle(100 + harness.handles.length)
      harness.handles.push(handle)
      return handle
    },
    adoptSurface: (handle) => {
      if (options.adoptSurfaceError) throw options.adoptSurfaceError
      harness.adopted.push(handle)
    },
    installHostBridge: (handle) => {
      harness.hostBridgeInstalls.push(handle)
      return () => {
        harness.hostBridgeCleanups.push(handle)
      }
    },
    presentationGeneration: PRESENTATION_GENERATION,
    onAvailabilityChanged: (ready, webContentsId) => {
      harness.availability.push(ready)
      harness.availableIds.push(webContentsId)
    },
    scheduleIdle: (callback) => {
      harness.pendingIdle.push(callback)
      return () => {
        harness.pendingIdle = harness.pendingIdle.filter((pending) => pending !== callback)
      }
    },
    ackTimeoutMs: options.ackTimeoutMs ?? 25,
    log: { info: () => {}, warn: () => {} },
  })
  harness.keeper = keeper
  harness.runIdle = () => {
    const pending = harness.pendingIdle.splice(0)
    for (const callback of pending) callback()
  }
  return harness as Harness
}

function hydrate(handle: FakeSurfaceHandle): void {
  handle.emit('chat:command', {
    type: 'ready', capabilities: { warmNewtabReset: 1 },
    chatId: null,
    presentationGeneration: PRESENTATION_GENERATION,
  })
}

function prepare(handle: FakeSurfaceHandle): void {
  handle.autoAckAdopt = true
  hydrate(handle)
}

test('bootstrap ready is not proof that the editor reset handler is mounted', () => {
  const h = createHarness()
  h.keeper.ensureWarmSurface(); h.runIdle()
  h.handles[0].autoAckAdopt = true
  h.handles[0].emit('chat:command', { type: 'ready', presentationGeneration: PRESENTATION_GENERATION })
  assert.equal(h.keeper.isReady(), false)
  assert.equal(h.handles[0].posted.length, 0)
  hydrate(h.handles[0])
  assert.equal(h.keeper.isReady(), true)
  h.keeper.dispose()
})

test('spawns off path and reports the exact identity only after hidden reset ACK', () => {
  const harness = createHarness()
  harness.keeper.ensureWarmSurface()
  // Creation is idle-deferred: nothing happens synchronously.
  assert.equal(harness.handles.length, 0)
  harness.runIdle()
  assert.equal(harness.handles.length, 1)
  assert.deepEqual(harness.hostBridgeInstalls, [harness.handles[0]])
  // Not hydrated yet: not ready, no availability report.
  assert.equal(harness.keeper.isReady(), false)
  assert.deepEqual(harness.availability, [])

  prepare(harness.handles[0])
  assert.equal(harness.keeper.isReady(), true)
  assert.deepEqual(harness.availability, [true])
  assert.deepEqual(harness.availableIds, [harness.handles[0].id])
})

test('does not expose a hydrated surface carrying a stale presentation generation', () => {
  const harness = createHarness()
  harness.keeper.ensureWarmSurface()
  harness.runIdle()
  const surface = harness.handles[0]

  surface.emit('chat:command', {
    type: 'ready', capabilities: { warmNewtabReset: 1 },
    chatId: null,
    presentationGeneration: 'presentation:stale',
  })

  assert.equal(harness.keeper.isReady(), false)
  assert.deepEqual(harness.availability, [])

  prepare(surface)
  assert.equal(harness.keeper.isReady(), true)
  assert.deepEqual(harness.availability, [true])
})

test('singleton: a second ensureWarmSurface never creates a second surface', () => {
  const harness = createHarness()
  harness.keeper.ensureWarmSurface()
  harness.runIdle()
  harness.keeper.ensureWarmSurface()
  harness.runIdle()
  assert.equal(harness.handles.length, 1)
})

test('adopt fast-fails to the cold path when no hydrated surface exists', async () => {
  const harness = createHarness()
  assert.equal(await harness.keeper.adopt(), false)

  // Surface exists but the page has not hydrated: still the cold path.
  harness.runIdle()
  assert.equal(harness.handles.length, 1)
  assert.equal(await harness.keeper.adopt(), false)
  assert.equal(harness.adopted.length, 0)
})

test('adopt handshake: reset request -> ack -> promote -> commit, then idle refill', async () => {
  const harness = createHarness()
  harness.keeper.ensureWarmSurface()
  harness.runIdle()
  const surface = harness.handles[0]
  prepare(surface)
  assert.deepEqual(harness.availability, [true])

  const adopted = await harness.keeper.adopt()
  assert.equal(adopted, true)
  assert.deepEqual(harness.adopted, [surface])
  // Handshake wire order: adopt -> (ack) -> commit with the tab identity.
  const channels = surface.posted.map((entry) => entry.channel)
  assert.deepEqual(channels, [WARM_NEWTAB_PAGE_ADOPT_CHANNEL, WARM_NEWTAB_PAGE_ADOPT_COMMIT_CHANNEL])
  const commit = surface.posted[1].payload as { adoptId: string; browserTabId: number }
  assert.equal(commit.browserTabId, surface.id)
  assert.equal(typeof commit.adoptId, 'string')
  // The keeper's boot-time host bridge was dropped before presenting (the
  // tab-manager attach installs the tab-lifetime bridge).
  assert.deepEqual(harness.hostBridgeCleanups, [surface])
  // The adopted surface is consumed (never reused) and availability dropped.
  assert.equal(harness.keeper.isReady(), false)
  assert.deepEqual(harness.availability, [true, false])
  // Refill is queued off the interaction path.
  assert.equal(harness.pendingIdle.length, 1)
  harness.runIdle()
  assert.equal(harness.handles.length, 2)
  prepare(harness.handles[1])
  assert.deepEqual(harness.availability, [true, false, true])
})

test('adopt reserves and promotes synchronously without a press-time page round trip', async () => {
  const harness = createHarness()
  harness.keeper.ensureWarmSurface()
  harness.runIdle()
  const surface = harness.handles[0]
  prepare(surface)

  let reserved = false
  const adoption = harness.keeper.adopt({
    onReserved: () => {
      reserved = true
    },
  })
  assert.equal(reserved, true)
  assert.deepEqual(harness.adopted, [surface])
  assert.equal(await adoption, true)
  assert.deepEqual(
    surface.posted.map((entry) => entry.channel),
    [WARM_NEWTAB_PAGE_ADOPT_CHANNEL, WARM_NEWTAB_PAGE_ADOPT_COMMIT_CHANNEL],
  )
})

test('adopt can override presentation for one placement-aware request', async () => {
  const harness = createHarness()
  harness.keeper.ensureWarmSurface()
  harness.runIdle()
  const surface = harness.handles[0]
  prepare(surface)

  const placementAwareAdoptions: FakeSurfaceHandle[] = []
  assert.equal(await harness.keeper.adopt({
    adoptSurface: (handle) => placementAwareAdoptions.push(handle),
  }), true)
  assert.deepEqual(placementAwareAdoptions, [surface])
  assert.deepEqual(harness.adopted, [])
})

test('replacement prewarm waits until the owning native burst settles', async () => {
  const harness = createHarness()
  harness.keeper.ensureWarmSurface()
  harness.runIdle()
  const surface = harness.handles[0]
  prepare(surface)

  harness.keeper.holdRefill('burst:1')
  assert.equal(await harness.keeper.adopt(), true)
  assert.equal(harness.pendingIdle.length, 0)

  harness.keeper.releaseRefill('burst:1')
  assert.equal(harness.pendingIdle.length, 1)
  // A new burst cancels a queued refill before it can enter surface creation.
  harness.keeper.holdRefill('burst:2')
  assert.equal(harness.pendingIdle.length, 0)
  harness.keeper.releaseRefill('burst:2')
  assert.equal(harness.pendingIdle.length, 1)
  harness.runIdle()
  assert.equal(harness.handles.length, 2)
  prepare(harness.handles[1])
  assert.equal(await harness.keeper.adopt(), true)
  assert.deepEqual(harness.adopted, [surface, harness.handles[1]])
})

test('hidden prepare timeout destroys the stale surface before it can be advertised', async () => {
  const harness = createHarness({ ackTimeoutMs: 10 })
  harness.keeper.ensureWarmSurface()
  harness.runIdle()
  const surface = harness.handles[0]
  hydrate(surface)

  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(harness.keeper.isReady(), false)
  assert.equal(harness.adopted.length, 0)
  assert.equal(surface.isDestroyed, true)
  assert.deepEqual(harness.availability, [])
  // A replacement is queued off the interaction path.
  assert.equal(harness.pendingIdle.length, 1)
})

test('promote failure resolves false and destroys the surface', async () => {
  const harness = createHarness({ adoptSurfaceError: new Error('promote failed') })
  harness.keeper.ensureWarmSurface()
  harness.runIdle()
  const surface = harness.handles[0]
  prepare(surface)

  const adopted = await harness.keeper.adopt()
  assert.equal(adopted, false)
  assert.equal(surface.isDestroyed, true)
})

test('a burst second press can never race the consumed singleton', async () => {
  const harness = createHarness()
  harness.keeper.ensureWarmSurface()
  harness.runIdle()
  const surface = harness.handles[0]
  prepare(surface)

  const [first, second] = await Promise.all([harness.keeper.adopt(), harness.keeper.adopt()])
  assert.equal(first, true)
  assert.equal(second, false)
  assert.equal(harness.adopted.length, 1)
})

test('a crashed hidden renderer drops readiness immediately and refills off-path', async () => {
  const harness = createHarness()
  harness.keeper.ensureWarmSurface()
  harness.runIdle()
  const surface = harness.handles[0]
  prepare(surface)
  assert.deepEqual(harness.availability, [true])

  surface.crashRenderer()
  assert.deepEqual(harness.availability, [true, false])
  assert.equal(harness.keeper.isReady(), false)
  // A stale press that raced the crash still resolves to the cold path.
  assert.equal(await harness.keeper.adopt(), false)
  // A replacement is queued off the interaction path.
  assert.ok(harness.pendingIdle.length >= 1)
  harness.runIdle()
  assert.equal(harness.handles.length, 2)
})

test('dispose destroys the warm surface and reports unavailability', () => {
  const harness = createHarness()
  harness.keeper.ensureWarmSurface()
  harness.runIdle()
  const surface = harness.handles[0]
  prepare(surface)
  assert.deepEqual(harness.availability, [true])

  harness.keeper.dispose()
  assert.equal(surface.isDestroyed, true)
  assert.deepEqual(harness.availability, [true, false])
  // Disposed keepers never respawn.
  harness.keeper.ensureWarmSurface()
  assert.equal(harness.pendingIdle.length, 0)
})

test('main-process promotion claims the exact prepared identity and commits after attach', () => {
  const harness = createHarness()
  harness.keeper.ensureWarmSurface()
  harness.runIdle()
  const surface = harness.handles[0]
  prepare(surface)

  assert.equal(harness.keeper.preparedSurfaceHandle(surface.id + 1), null)
  assert.equal(harness.keeper.preparedSurfaceHandle(surface.id), surface)
  assert.equal(harness.keeper.claimPromotedSurface(surface.id + 1), null)
  const claimed = harness.keeper.claimPromotedSurface(surface.id)
  assert.ok(claimed)
  assert.equal(claimed.handle, surface)
  assert.equal(surface.isDestroyed, false)
  assert.deepEqual(harness.hostBridgeCleanups, [surface])
  assert.deepEqual(harness.availability, [true, false])
  assert.deepEqual(
    surface.posted.map((entry) => entry.channel),
    [WARM_NEWTAB_PAGE_ADOPT_CHANNEL],
  )

  claimed.commit()
  claimed.commit()
  assert.deepEqual(
    surface.posted.map((entry) => entry.channel),
    [WARM_NEWTAB_PAGE_ADOPT_CHANNEL, WARM_NEWTAB_PAGE_ADOPT_COMMIT_CHANNEL],
  )
})

test('rejected native promotion discards only the matching prepared identity', () => {
  const harness = createHarness()
  harness.keeper.ensureWarmSurface()
  harness.runIdle()
  const surface = harness.handles[0]
  prepare(surface)

  assert.equal(harness.keeper.rejectPromotedSurface(surface.id + 1), false)
  assert.equal(surface.isDestroyed, false)
  assert.equal(harness.keeper.rejectPromotedSurface(surface.id), true)
  assert.equal(surface.isDestroyed, true)
  assert.deepEqual(harness.availability, [true, false])
  assert.equal(harness.pendingIdle.length, 1)
})
