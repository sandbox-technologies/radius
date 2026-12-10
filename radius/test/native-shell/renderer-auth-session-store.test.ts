import assert from 'node:assert/strict'
import test from 'node:test'

import type { BrowserShellWorkOSAuthSession } from '../../src/shared/workos-auth/contracts.ts'
import {
  RendererAuthSessionStore,
  type RendererAuthSessionApi,
} from '../../src/renderer/features/auth/renderer-auth-session-store.ts'

function session(authenticated: boolean, sessionId: string | null): BrowserShellWorkOSAuthSession {
  return {
    authenticated,
    user: null,
    expiresAt: null,
    sessionId,
    pendingEmailVerification: null,
  }
}

test('auth session ownership is window-scoped and stale bootstrap cannot overwrite an event', async () => {
  let resolveInitial: ((value: BrowserShellWorkOSAuthSession) => void) | null = null
  let eventListener: ((value: BrowserShellWorkOSAuthSession) => void) | null = null
  let timeoutCallback: (() => void) | null = null
  let loginCompletedCount = 0
  let unsubscribeCount = 0
  const api: RendererAuthSessionApi = {
    clearTimeout: () => { timeoutCallback = null },
    getSession: () => new Promise((resolve) => { resolveInitial = resolve }),
    markLoginCompleted: () => { loginCompletedCount += 1 },
    onChanged: (listener) => {
      eventListener = listener
      return () => { unsubscribeCount += 1 }
    },
    report: () => {},
    setTimeout: (callback) => {
      timeoutCallback = callback
      return 1
    },
  }
  const store = new RendererAuthSessionStore(api)
  let changes = 0
  store.subscribe(() => { changes += 1 })

  assert.equal(store.start(), true)
  assert.equal(store.start(), false)
  await Promise.resolve()
  eventListener?.(session(true, 'event-session'))
  resolveInitial?.(session(false, null))
  await Promise.resolve()
  await Promise.resolve()
  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(store.getSnapshot().session.sessionId, 'event-session')
  assert.equal(store.getSnapshot().checking, false)
  assert.equal(loginCompletedCount, 1)
  assert.ok(changes >= 1)
  assert.equal(timeoutCallback, null)

  store.acceptSession(session(true, 'replacement-session'))
  assert.equal(loginCompletedCount, 1)
  assert.equal(store.getSnapshot().session.sessionId, 'replacement-session')
  assert.equal(store.dispose(), true)
  assert.equal(unsubscribeCount, 1)
})

test('auth bootstrap timeout releases the loading gate without inventing a session', () => {
  let timeoutCallback: (() => void) | null = null
  const api: RendererAuthSessionApi = {
    clearTimeout: () => { timeoutCallback = null },
    getSession: () => new Promise(() => {}),
    markLoginCompleted: () => {},
    onChanged: () => () => {},
    report: () => {},
    setTimeout: (callback) => {
      timeoutCallback = callback
      return 1
    },
  }
  const store = new RendererAuthSessionStore(api)
  store.start()
  timeoutCallback?.()

  assert.equal(store.getSnapshot().checking, false)
  assert.equal(store.getSnapshot().session.authenticated, false)
  assert.equal(store.getSnapshot().error, null)
  store.dispose()
})

test('browser sign-in errors clear on retry and cannot replace an authenticated session', () => {
  const store = new RendererAuthSessionStore({
    clearTimeout: () => {},
    getSession: async () => session(false, null),
    markLoginCompleted: () => {},
    onChanged: () => () => {},
    report: () => {},
    setTimeout: () => 1,
  })
  const failedSignIn = { ...session(false, null), signInError: 'The sign-in request expired.' }

  store.acceptSession(failedSignIn)
  assert.equal(store.getSnapshot().error, failedSignIn.signInError)
  store.clearError()
  assert.equal(store.getSnapshot().error, null)

  store.acceptSession(session(true, 'authenticated-session'))
  store.acceptSession(failedSignIn)
  assert.equal(store.getSnapshot().session.sessionId, 'authenticated-session')
  assert.equal(store.getSnapshot().error, null)
})
