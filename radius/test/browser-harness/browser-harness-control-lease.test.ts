import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { withBrowserCursorActivity } from '../../src/main/features/browser-harness/cursor/activity-scope'
import { ensureBrowserRunCommandAllowed } from '../../src/main/features/browser-harness/user-runtime/security/command-guard'

import {
  assertBrowserHarnessControlLeaseActive,
  createBrowserHarnessControlLease,
  deactivateBrowserHarnessControlLease,
  forgetBrowserHarnessControlLeaseForTest,
  isBrowserHarnessControlLeaseActive,
  reactivateBrowserHarnessControlLease,
  refreshBrowserHarnessControlLease,
  releaseBrowserHarnessControlLease,
  takeOverBrowserHarnessControlLease,
} from '../../src/main/features/browser-harness/rpc/browser-harness-control-lease.ts'

test('browser harness control leases expire unless the renderer keeps resuming the turn', () => {
  const lease = createBrowserHarnessControlLease({
    requestId: 'request-1',
    turnId: 'turn-1',
    now: 1_000,
  })

  try {
    assert.equal(isBrowserHarnessControlLeaseActive(lease, 5_000), true)

    assert.equal(refreshBrowserHarnessControlLease(lease, 21_000), true)
    assert.equal(isBrowserHarnessControlLeaseActive(lease, 40_000), true)
    assert.equal(isBrowserHarnessControlLeaseActive(lease, 41_001), false)
    assert.equal(refreshBrowserHarnessControlLease(lease, 41_001), false)
  } finally {
    forgetBrowserHarnessControlLeaseForTest(lease)
  }
})

test('an expired lease can be reactivated only by a trusted chat reconnection', () => {
  const lease = createBrowserHarnessControlLease({
    requestId: 'request-reconnect',
    turnId: 'turn-reconnect',
    now: 1_000,
  })

  try {
    assert.doesNotThrow(() => assertBrowserHarnessControlLeaseActive(lease, 'browser_run', 1_000))
    assert.equal(isBrowserHarnessControlLeaseActive(lease, 21_001), false)
    assert.throws(
      () => assertBrowserHarnessControlLeaseActive(lease, 'browser_run', 21_001),
      /requires an active visible chat connection/,
    )
    assert.equal(refreshBrowserHarnessControlLease(lease, 21_001), false)
    assert.equal(reactivateBrowserHarnessControlLease({ ...lease, token: 'wrong' }, 21_001), false)

    assert.equal(reactivateBrowserHarnessControlLease(lease, 21_001), true)
    assert.doesNotThrow(() => assertBrowserHarnessControlLeaseActive(lease, 'browser_run', 21_001))

    releaseBrowserHarnessControlLease(lease, 22_000)
    assert.equal(reactivateBrowserHarnessControlLease(lease, 22_000), false)
    assert.throws(
      () => assertBrowserHarnessControlLeaseActive(lease, 'browser_run', 22_000),
      /requires an active visible chat connection/,
    )
  } finally {
    forgetBrowserHarnessControlLeaseForTest(lease)
  }
})

test('an explicitly stale lease rejects heartbeats until a trusted chat attachment returns', () => {
  const lease = createBrowserHarnessControlLease({
    requestId: 'request-detached',
    turnId: 'turn-detached',
    now: 1_000,
  })

  try {
    assert.equal(deactivateBrowserHarnessControlLease(lease), true)
    assert.equal(isBrowserHarnessControlLeaseActive(lease, 1_001), false)
    assert.equal(refreshBrowserHarnessControlLease(lease, 1_001), false)
    assert.equal(reactivateBrowserHarnessControlLease(lease, 1_001), true)
    assert.equal(refreshBrowserHarnessControlLease(lease, 1_002), true)
    assert.equal(isBrowserHarnessControlLeaseActive(lease, 1_002), true)
  } finally {
    forgetBrowserHarnessControlLeaseForTest(lease)
  }
})

test('browser harness side-effect guards fail closed after release or token mismatch', () => {
  const lease = createBrowserHarnessControlLease({
    requestId: 'request-2',
    turnId: 'turn-2',
  })

  try {
    assert.doesNotThrow(() => assertBrowserHarnessControlLeaseActive(lease, 'browser_click'))
    releaseBrowserHarnessControlLease(lease, 2_000)
    assert.throws(
      () => assertBrowserHarnessControlLeaseActive(lease, 'browser_click'),
      /requires an active visible chat connection/,
    )
    assert.throws(
      () => assertBrowserHarnessControlLeaseActive({ ...lease, token: 'wrong' }, 'browser_click'),
      /requires an active visible chat connection/,
    )
  } finally {
    forgetBrowserHarnessControlLeaseForTest(lease)
  }
})

test('user takeover fences input and cannot be undone by heartbeat or chat reconnection', () => {
  const lease = createBrowserHarnessControlLease({ requestId: 'takeover', turnId: 'takeover-turn' })
  const other = createBrowserHarnessControlLease({ requestId: 'other', turnId: 'other-turn' })
  try {
    assert.equal(takeOverBrowserHarnessControlLease({ ...lease, token: 'wrong' }), false)
    assert.equal(takeOverBrowserHarnessControlLease(lease), true)
    assert.equal(refreshBrowserHarnessControlLease(lease), false)
    assert.equal(reactivateBrowserHarnessControlLease(lease), false)
    assert.equal(deactivateBrowserHarnessControlLease(lease), false)
    assert.throws(() => assertBrowserHarnessControlLeaseActive(lease, 'browser_run'), /user took control/)
    assert.doesNotThrow(() => assertBrowserHarnessControlLeaseActive(other, 'browser_run'))
  } finally {
    releaseBrowserHarnessControlLease(lease)
    releaseBrowserHarnessControlLease(other)
  }
})


test('takeover rejects navigation and DOM effects within an already running browser cell', async () => {
  const lease = createBrowserHarnessControlLease({ requestId: 'cell', turnId: 'cell-turn' })
  try {
    await withBrowserCursorActivity(() => {}, async () => {
      await ensureBrowserRunCommandAllowed({ kind: 'targetUrl', action: 'navigate', url: 'https://example.test' })
      takeOverBrowserHarnessControlLease(lease)
      await assert.rejects(ensureBrowserRunCommandAllowed({ kind: 'currentTab', action: 'click', currentUrl: 'https://example.test' }), /user took control/)
      await assert.rejects(ensureBrowserRunCommandAllowed({ kind: 'targetUrl', action: 'navigate', url: 'https://example.test/other' }), /user took control/)
    }, () => assertBrowserHarnessControlLeaseActive(lease, 'browser_run'))
  } finally { releaseBrowserHarnessControlLease(lease) }
})
