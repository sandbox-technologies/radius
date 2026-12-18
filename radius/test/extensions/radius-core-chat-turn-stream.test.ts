import test from 'node:test'
import assert from 'node:assert/strict'

import {
  isRadiusCoreHostApiPathAllowedForSurface,
  getRadiusCoreSurfaceAllowedSubscriptionPaths,
  getRadiusCoreSurfaceAllowedRequestPaths,
} from '../../src/shared/radius-core-surfaces/capabilities.ts'

test('only chat surfaces can observe transcripts, with no second turn discovery or replay lane', () => {
  assert.equal(isRadiusCoreHostApiPathAllowedForSurface('chat', 'agent.conversation', 'subscription'), true)
  assert.equal(isRadiusCoreHostApiPathAllowedForSurface('terminal', 'agent.conversation', 'subscription'), false)
  const subs = getRadiusCoreSurfaceAllowedSubscriptionPaths('chat')
  const reqs = getRadiusCoreSurfaceAllowedRequestPaths('chat')
  for (const namespace of ['agent', 'chat']) {
    for (const path of ['turnEvents', 'turnEnd', 'turnStarted']) assert.ok(!subs.includes(namespace + '.' + path))
    for (const path of ['hydrateConversation', 'resumeTurn', 'activeTurnForConversation']) {
      assert.ok(!reqs.includes(namespace + '.' + path))
    }
  }
})
