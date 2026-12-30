import test from 'node:test'
import assert from 'node:assert/strict'

import { getBrowserRunSession } from '../../src/main/features/browser-harness/user-runtime/sandbox/session.ts'
import { makeHarnessContext } from './helpers/session-fakes.ts'

test('turn-scoped state persists across browser_run cells of one session', () => {
  const context = makeHarnessContext({ scopeId: 'guard-scope', conversationId: 'guard-conv' })
  const first = getBrowserRunSession(context)
  assert.deepEqual(first.taskConstraints, [])
  assert.equal(first.guardTurnId, null)

  // A constraint declared in one cell must be visible to the next cell — the
  // session object is the same instance.
  first.taskConstraints.push({ text: 'size M', met: false })
  const second = getBrowserRunSession(context)
  assert.equal(second, first)
  assert.deepEqual(second.taskConstraints, [{ text: 'size M', met: false }])
})

test('sessions do not share turn-scoped state across workspace identities', () => {
  const a = getBrowserRunSession(makeHarnessContext({ profileId: 'guard-profile-a' }))
  const b = getBrowserRunSession(makeHarnessContext({ profileId: 'guard-profile-b' }))
  a.taskConstraints.push({ text: 'size M', met: false })
  assert.deepEqual(b.taskConstraints, [])
})
