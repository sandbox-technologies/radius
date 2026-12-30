import test from 'node:test'
import assert from 'node:assert/strict'

import { createCellGuard, guardTabLifecycleMethods } from '../../src/main/features/browser-harness/user-runtime/cell-guard.ts'
import { createConstraintStore } from '../../src/main/features/browser-harness/user-runtime/constraint-store.ts'
import { ExtendableCellDeadline } from '../../src/main/features/browser-harness/user-runtime/cell-deadline.ts'
import type { BrowserRunSession } from '../../src/main/features/browser-harness/user-runtime/sandbox/session.ts'

function fakeSession(): BrowserRunSession {
  return {
    sandbox: {},
    vmContext: {} as never,
    lastUsedAt: 0,
    cellCount: 0,
    guardTurnId: null,
    taskConstraints: [],
    cellEpoch: 0,
    staleCellNotices: [],
  } as BrowserRunSession
}

function makeGuard(session: BrowserRunSession) {
  const abort = new AbortController()
  const deadline = new ExtendableCellDeadline(5_000, 20_000, 0)
  return { guard: createCellGuard(session, deadline, abort.signal), abort }
}

// --- #2: a cell goes stale the instant its own run is aborted, not only when
// the next cell starts (closes the timeout→next-cell window). ---

test('cell guard becomes stale as soon as its signal aborts, before any next cell', () => {
  const session = fakeSession()
  const { guard, abort } = makeGuard(session)
  assert.equal(guard.isCurrent(), true)
  abort.abort(new Error('cell timed out'))
  assert.equal(guard.isCurrent(), false, 'aborted cell must not still see itself as current')
})

test('aborted cell is fenced out of tabs.release/claim/open in the pre-next-cell window', async () => {
  const session = fakeSession()
  const { guard, abort } = makeGuard(session)
  const calls: string[] = []
  const tabs: Record<string, unknown> = {
    claim: async () => { calls.push('claim'); return { ok: true } },
    open: async () => { calls.push('open'); return { ok: true } },
    release: async () => { calls.push('release'); return { ok: true, released: true } },
  }
  guardTabLifecycleMethods(tabs, guard)

  abort.abort(new Error('cell timed out'))
  const claimResult = await (tabs.claim as (i?: unknown) => Promise<Record<string, unknown>>)()
  const openResult = await (tabs.open as (i?: unknown) => Promise<Record<string, unknown>>)()
  const releaseResult = await (tabs.release as (i?: unknown) => Promise<Record<string, unknown>>)()

  assert.equal(claimResult.ignoredStaleCell, true)
  assert.equal(openResult.ignoredStaleCell, true)
  assert.equal(releaseResult.ignoredStaleCell, true)
  assert.match(String(releaseResult.reason), /^browser\.tabs\.release came from a browser_run cell that already timed out/)
  assert.deepEqual(calls, [], 'no real tab-lifecycle call should run from an aborted cell')
  assert.deepEqual(session.staleCellNotices, [
    'Blocked browser.tabs.claim from timed-out cell #1.',
    'Blocked browser.tabs.open from timed-out cell #1.',
    'Blocked browser.tabs.release from timed-out cell #1.',
  ])
})

test('a newer cell also marks the earlier one stale (epoch path still holds)', () => {
  const session = fakeSession()
  const { guard: first } = makeGuard(session)
  assert.equal(first.isCurrent(), true)
  makeGuard(session) // second cell bumps the epoch
  assert.equal(first.isCurrent(), false)
})

// --- #3: constraint coverage matches whole tokens, not raw substrings. ---

test('cover marks a constraint met only on whole-token match', () => {
  const session = fakeSession()
  const { guard } = makeGuard(session)
  const store = createConstraintStore(session, guard)
  store.declare(['color: black', 'size M', 'sorted by price'])

  store.cover(['size M'])
  assert.deepEqual(store.snapshot()?.unmet, ['color: black', 'sorted by price'])
})

test('cover does not clear an unrelated constraint via incidental substring', () => {
  const session = fakeSession()
  const { guard } = makeGuard(session)
  const store = createConstraintStore(session, guard)
  // "hundred" contains the substring "red"; raw includes() would falsely cover it.
  store.declare(['find red shoes', 'hundred dollar budget'])

  store.cover(['red'])
  const unmet = store.snapshot()?.unmet ?? []
  assert.ok(unmet.includes('hundred dollar budget'), '"red" must not mark "hundred dollar budget" met')
  assert.ok(!unmet.includes('find red shoes'), '"red" should still cover "find red shoes"')
})

test('constraint declaration and coverage are refused from a stale cell', () => {
  const session = fakeSession()
  const { guard, abort } = makeGuard(session)
  const store = createConstraintStore(session, guard)
  store.declare(['size M'])
  abort.abort(new Error('cell timed out'))

  store.cover(['size M'])
  assert.deepEqual(store.snapshot()?.unmet, ['size M'], 'a timed-out cell must not cover constraints')
  assert.equal(session.staleCellNotices.length >= 1, true)
})
