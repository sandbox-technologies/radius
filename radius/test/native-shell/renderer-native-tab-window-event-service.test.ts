import assert from 'node:assert/strict'
import test from 'node:test'

import {
  RendererNativeTabWindowEventService,
} from '../../src/renderer/features/tabs/runtime/renderer-native-tab-window-event-service.ts'
import type { WebContentsObservedState } from '../../src/renderer/features/tabs/runtime/tab-manager.ts'

function snapshot(revision: number): BrowserShellElectronWebContentsCurrentWindowSnapshot {
  return {
    activeTabId: revision,
    cause: null,
    groups: [],
    handles: [],
    ids: [revision],
    layout: { activeSlotId: null, focusedCellId: null, slots: [] },
    layoutRevision: revision,
    membershipComplete: true,
    revision,
    states: [],
    validation: { issues: [], valid: true },
  }
}

test('native window event service coalesces reconciliation to the newest snapshot', () => {
  let changedListener: ((ids: number[], details: BrowserShellElectronWebContentsCurrentWindowChangedDetails) => void) | null = null
  let snapshotListener: ((value: BrowserShellElectronWebContentsCurrentWindowSnapshot) => void) | null = null
  const microtasks: Array<() => void> = []
  const frames: Array<() => void> = []
  const events: string[] = []
  const service = new RendererNativeTabWindowEventService({
    now: () => 10,
    queueMicrotask: (callback) => microtasks.push(callback),
    requestAnimationFrame: (callback) => frames.push(callback),
    subscribeSnapshot: (listener) => {
      snapshotListener = listener
      return () => { snapshotListener = null }
    },
    subscribeWindowChanged: (listener) => {
      changedListener = listener
      return () => { changedListener = null }
    },
  })
  const owner = {}

  service.bind(owner, {
    enabled: true,
    onSnapshotAfterReconcile: (value) => events.push(`frame:${value.revision}`),
    onSnapshotReconcile: (value) => events.push(`reconcile:${value.revision}`),
    onWindowChanged: (ids) => events.push(`changed:${ids.join(',')}`),
    prepareSnapshotReconcile: (value, context) => {
      events.push(`prepare:${value.revision}:${context.coalesced}`)
      return true
    },
    revalidateSnapshot: () => false,
  })

  changedListener?.([1, 2], {} as BrowserShellElectronWebContentsCurrentWindowChangedDetails)
  snapshotListener?.(snapshot(1))
  snapshotListener?.(snapshot(2))
  assert.deepEqual(events, ['changed:1,2', 'prepare:1:false', 'prepare:2:true'])
  assert.equal(microtasks.length, 1)

  microtasks.shift()?.()
  assert.deepEqual(events, [
    'changed:1,2',
    'prepare:1:false',
    'prepare:2:true',
    'reconcile:2',
  ])
  frames.shift()?.()
  assert.equal(events.at(-1), 'frame:2')
})

test('native window event service skips handled snapshots and fences obsolete owners', () => {
  const snapshotListeners: Array<(
    value: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  ) => void> = []
  const reconciled: number[] = []
  const service = new RendererNativeTabWindowEventService({
    queueMicrotask: (callback) => callback(),
    requestAnimationFrame: (callback) => callback(),
    subscribeSnapshot: (listener) => {
      snapshotListeners.push(listener)
      return () => {}
    },
    subscribeWindowChanged: () => () => {},
  })
  const firstOwner = {}
  const secondOwner = {}
  const binding = (marker: number) => ({
    enabled: true,
    onSnapshotReconcile: () => reconciled.push(marker),
    onWindowChanged: () => {},
    prepareSnapshotReconcile: (value: BrowserShellElectronWebContentsCurrentWindowSnapshot) => (
      value.revision > 1
    ),
    revalidateSnapshot: () => false,
  })

  service.bind(firstOwner, binding(1))
  snapshotListeners[0]?.(snapshot(1))
  service.bind(secondOwner, binding(2))
  snapshotListeners[0]?.(snapshot(2))
  snapshotListeners[1]?.(snapshot(2))

  assert.deepEqual(reconciled, [2])
  assert.equal(service.release(firstOwner), false)
  assert.equal(service.release(secondOwner), true)
})

test('native window event service owns accepted and folded revision high-water marks', () => {
  const service = new RendererNativeTabWindowEventService({
    subscribeSnapshot: () => () => {},
    subscribeWindowChanged: () => () => {},
  })
  const firstOwner = {}
  const secondOwner = {}
  const binding = {
    enabled: true,
    onSnapshotReconcile: () => {},
    onWindowChanged: () => {},
    prepareSnapshotReconcile: () => false,
    revalidateSnapshot: () => false,
  }

  service.bind(firstOwner, binding)
  const firstPort = service.forOwner(firstOwner)
  assert.equal(firstPort.noteAcceptedRevision(4, 2, undefined), 4)
  assert.equal(firstPort.noteAcceptedRevision(3), 4)
  assert.equal(firstPort.getAcceptedRevision(), 4)
  assert.equal(firstPort.hasFoldedSnapshot(), false)
  assert.equal(firstPort.noteFoldedSnapshotRevision(3), 3)
  assert.equal(firstPort.noteFoldedSnapshotRevision(2), 3)
  assert.equal(firstPort.hasFoldedSnapshot(), true)

  service.bind(secondOwner, binding)
  const secondPort = service.forOwner(secondOwner)
  assert.equal(firstPort.noteAcceptedRevision(9), 0)
  assert.equal(firstPort.getAcceptedRevision(), 0)
  assert.equal(secondPort.getAcceptedRevision(), 0)
  assert.equal(secondPort.getFoldedSnapshotRevision(), 0)
  assert.equal(secondPort.hasFoldedSnapshot(), false)
})

test('native window event service owns the accepted native tab projection', () => {
  const service = new RendererNativeTabWindowEventService({
    subscribeSnapshot: () => () => {},
    subscribeWindowChanged: () => () => {},
  })
  const owner = {}
  service.bind(owner, {
    enabled: true,
    onSnapshotReconcile: () => {},
    onWindowChanged: () => {},
    prepareSnapshotReconcile: () => false,
    revalidateSnapshot: () => false,
  })
  const port = service.forOwner(owner)

  const fallbackState = { id: 1, title: 'fallback' } as WebContentsObservedState
  const fallback = {
    ids: [1],
    known: true,
    revision: 2,
    statesById: new Map([[1, fallbackState]]),
  }
  assert.deepEqual(port.readAcceptedProjection(fallback), fallback)

  const complete = snapshot(4)
  complete.ids = [1, 2]
  complete.states = [
    { id: 1, title: 'one' },
    { id: 2, title: 'two' },
  ] as ElectronWebContentsObservedState[] & Array<{ id: number }>
  const accepted = port.acceptCompleteSnapshot(complete)
  assert.ok(accepted)
  assert.deepEqual(accepted.ids, [1, 2])
  assert.equal(accepted.revision, 4)
  assert.equal(accepted.statesById.get(2)?.title, 'two')

  const createdState = { id: 3, title: 'three' } as WebContentsObservedState & { id: number }
  const created = port.acceptCreateProjection([1, 2, 3], [createdState], 5)
  assert.ok(created)
  assert.deepEqual(created.ids, [1, 2, 3])
  assert.equal(created.revision, 5)
  assert.equal(created.statesById.get(1)?.title, 'one')
  assert.equal(created.statesById.get(3)?.title, 'three')

  assert.equal(port.acceptPromotedOrder([3, 1, 2], 6, 3), true)
  assert.deepEqual(port.readAcceptedProjection(fallback).ids, [3, 1, 2])
  assert.equal(port.readAcceptedProjection(fallback).revision, 6)
  assert.equal(port.readAcceptedProjection(fallback).statesById.get(3)?.highlighted, true)

  const closed = port.acceptCloseProjection({
    closedTabIds: [1],
    ids: [3, 2],
    revision: 7,
  })
  assert.ok(closed)
  assert.deepEqual(closed.ids, [3, 2])
  assert.equal(closed.revision, 7)
  assert.equal(closed.statesById.has(1), false)
  assert.equal(closed.statesById.get(2)?.title, 'two')

  assert.equal(service.release(owner), true)
  assert.deepEqual(port.readAcceptedProjection(fallback), fallback)
  assert.equal(port.acceptCompleteSnapshot(complete), null)
})

test('unrevisioned compact creates preserve the native tuple and reject inconsistent orders', () => {
  const service = new RendererNativeTabWindowEventService({
    subscribeSnapshot: () => () => {},
    subscribeWindowChanged: () => () => {},
  })
  const owner = {}
  service.bind(owner, {
    enabled: true,
    onSnapshotReconcile: () => {},
    onWindowChanged: () => {},
    prepareSnapshotReconcile: () => false,
    revalidateSnapshot: () => false,
  })
  const port = service.forOwner(owner)
  const before = snapshot(7)
  before.ids = [1, 2]
  before.states = [{ id: 1, title: 'one' }, { id: 2, title: 'two' }] as typeof before.states
  port.acceptCompleteSnapshot(before)
  const three = { id: 3, title: 'three' } as WebContentsObservedState & { id: number }
  const created = port.acceptCreateProjection([1, 3, 2], [three], null)
  assert.deepEqual(created?.ids, [1, 3, 2])
  assert.equal(created?.statesById.get(3), three)
  assert.equal(created?.statesById.get(2)?.title, 'two')
  assert.equal(created?.revision, 7)
  assert.deepEqual(port.acceptCompleteSnapshot(before)?.ids, [1, 3, 2])
  const four = { id: 4, title: 'four' } as WebContentsObservedState & { id: number }
  for (const ids of [[1, 2, 4], [1, 3, 2, 4, 4], [2, 3, 1, 4], [1, 3, 2, 5]]) {
    assert.equal(port.acceptCreateProjection(ids, [four], null), null)
  }
  assert.equal(port.acceptCreateProjection([1, 3, 2], [three], null), null)
  const burst = port.acceptCreateProjection([1, 3, 2, 4], [four], null)
  assert.equal(burst?.statesById.get(3), three)
  assert.equal(burst?.revision, 7)
  const canonical = { ...before, revision: 9, ids: [2, 1] }
  assert.deepEqual(port.acceptCompleteSnapshot(canonical)?.ids, [2, 1])
  assert.equal(port.acceptCompleteSnapshot(canonical)?.statesById.has(3), false)
  service.release(owner)
  assert.equal(port.acceptCreateProjection([2, 1, 3], [three], null), null)
})

test('native window event service cannot regress its accepted projection', () => {
  const service = new RendererNativeTabWindowEventService({
    subscribeSnapshot: () => () => {},
    subscribeWindowChanged: () => () => {},
  })
  const owner = {}
  service.bind(owner, {
    enabled: true,
    onSnapshotReconcile: () => {},
    onWindowChanged: () => {},
    prepareSnapshotReconcile: () => false,
    revalidateSnapshot: () => false,
  })
  const port = service.forOwner(owner)

  const newest = snapshot(8)
  newest.ids = [8, 9]
  newest.states = [
    { id: 8, title: 'eight' },
    { id: 9, title: 'nine' },
  ] as ElectronWebContentsObservedState[] & Array<{ id: number }>
  port.acceptCompleteSnapshot(newest)

  const stale = snapshot(7)
  stale.ids = [7]
  stale.states = [{ id: 7, title: 'stale' }] as ElectronWebContentsObservedState[] & Array<{ id: number }>
  assert.deepEqual(port.acceptCompleteSnapshot(stale)?.ids, [8, 9])
  assert.equal(port.acceptPromotedOrder([9, 8], 7), false)
  assert.deepEqual(port.acceptCloseProjection({
    closedTabIds: [9],
    ids: [8],
    revision: 7,
  })?.ids, [8, 9])

  const workspaceState = { id: 10, title: 'ten' } as WebContentsObservedState
  const workspaceProjection = port.readAcceptedProjection({
    ids: [8, 9, 10],
    known: true,
    revision: 10,
    statesById: new Map([[10, workspaceState]]),
  })
  assert.equal(workspaceProjection.revision, 10)
  assert.deepEqual(workspaceProjection.ids, [8, 9, 10])

  const createdState = { id: 11, title: 'eleven' } as WebContentsObservedState & { id: number }
  const created = port.acceptCreateProjection([8, 9, 10, 11], [createdState], 11)
  assert.ok(created)
  assert.equal(created.revision, 11)
  assert.equal(created.statesById.get(10), workspaceState)
  assert.equal(created.statesById.get(11), createdState)
})

test('native window event service drops an older queued snapshot after a newer synchronous fold', () => {
  let snapshotListener: ((value: BrowserShellElectronWebContentsCurrentWindowSnapshot) => void) | null = null
  const microtasks: Array<() => void> = []
  const reconciled: number[] = []
  const service = new RendererNativeTabWindowEventService({
    queueMicrotask: (callback) => microtasks.push(callback),
    subscribeSnapshot: (listener) => {
      snapshotListener = listener
      return () => { snapshotListener = null }
    },
    subscribeWindowChanged: () => () => {},
  })
  const owner = {}
  service.bind(owner, {
    enabled: true,
    onSnapshotReconcile: (value) => reconciled.push(value.revision),
    onWindowChanged: () => {},
    prepareSnapshotReconcile: (value) => {
      if (value.revision === 6) {
        const port = service.forOwner(owner)
        port.acceptCompleteSnapshot(value)
        port.noteAcceptedRevision(value.revision)
        port.noteFoldedSnapshotRevision(value.revision)
        return false
      }
      return true
    },
    revalidateSnapshot: () => false,
  })

  snapshotListener?.(snapshot(5))
  snapshotListener?.(snapshot(6))
  microtasks.shift()?.()

  assert.deepEqual(reconciled, [])
  assert.equal(service.forOwner(owner).readAcceptedProjection({
    ids: [],
    known: false,
    revision: 0,
    statesById: new Map(),
  }).revision, 6)
})

test('accepted group membership includes empty groups and fences stale snapshots and owners', () => {
  const service = new RendererNativeTabWindowEventService({
    subscribeSnapshot: () => () => {}, subscribeWindowChanged: () => () => {},
  })
  const owner = {}
  const binding = {
    enabled: true, prepareSnapshotReconcile: () => true,
    revalidateSnapshot: () => false, onSnapshotReconcile: () => {}, onWindowChanged: () => {},
  }
  service.bind(owner, binding)
  const port = service.forOwner(owner)
  assert.equal(port.getAcceptedNativeGroupIds(), null)
  let publications = 0
  port.subscribeAcceptedNativeGroups(() => { publications++ })
  const native = {
    ...snapshot(1), ids: [1],
    groups: [{ id: 9, title: 'Preserved empty group' }] as BrowserShellElectronWebContentsTabGroup[],
  }
  port.acceptCompleteSnapshot(native)
  const accepted = port.getAcceptedNativeGroupIds()
  assert.deepEqual(accepted, [9])
  port.acceptCompleteSnapshot(structuredClone(native))
  assert.equal(port.getAcceptedNativeGroupIds(), accepted)
  assert.equal(publications, 1)
  port.acceptCloseProjection({ closedTabIds: [1], ids: [], revision: 2 })
  assert.equal(port.getAcceptedNativeGroupIds(), null, 'compact replies do not know empty-group membership')
  port.acceptCompleteSnapshot(native)
  assert.equal(port.getAcceptedNativeGroupIds(), null, 'a stale snapshot cannot restore membership')
  port.acceptCompleteSnapshot({ ...native, revision: 2, ids: [] })
  assert.deepEqual(port.getAcceptedNativeGroupIds(), [9])
  port.acceptCompleteSnapshot({ ...native, revision: 3, ids: [], groups: [] })
  assert.deepEqual(port.getAcceptedNativeGroupIds(), [])
  service.release(owner)
  service.bind({}, binding)
  port.acceptCompleteSnapshot(native)
  assert.equal(port.getAcceptedNativeGroupIds(), null)
})
