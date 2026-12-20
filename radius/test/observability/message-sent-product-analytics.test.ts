import assert from 'node:assert/strict'
import test from 'node:test'

import {
  normalizeProductAnalyticsProperties,
  PRODUCT_ANALYTICS_DIMENSION_MAX_LENGTH,
  shouldLoadProductAnalyticsAuthentication,
} from '../../src/shared/product-analytics/contracts.ts'

test('allowlists and bounds message analytics dimensions at the IPC boundary', () => {
  assert.deepEqual(normalizeProductAnalyticsProperties('radius_message_sent', {
    model: ` ${'m'.repeat(PRODUCT_ANALYTICS_DIMENSION_MAX_LENGTH + 10)} `,
    harness: ' codex ',
    messageContent: 'must not cross the analytics boundary',
  }), {
    model: 'm'.repeat(PRODUCT_ANALYTICS_DIMENSION_MAX_LENGTH),
    harness: 'codex',
  })
  assert.equal(normalizeProductAnalyticsProperties('radius_omnibox_search', {
    model: 'codex-bridge/gpt-5.5',
    harness: 'codex',
  }), undefined)
  assert.equal(normalizeProductAnalyticsProperties('radius_active_interval', {
    model: 'codex-bridge/gpt-5.5',
    harness: 'codex',
  }), undefined)
})

test('allowlists NUX funnel dimensions without forwarding credentials or user-entered text', () => {
  assert.deepEqual(normalizeProductAnalyticsProperties('radius_nux_interaction', {
    nux_run_id: 'run-123',
    nux_version: 1,
    entrypoint: 'startup',
    step: 'auth',
    step_index: 999,
    action: 'auth_submitted',
    auth_mode: 'signup',
    auth_method: 'password',
    source: 'chrome',
    elapsed_ms: 1250.4,
    email: 'must-not-cross@example.com',
    password: 'must-not-cross',
    code: '123456',
  }), {
    nux_run_id: 'run-123',
    nux_version: 1,
    entrypoint: 'startup',
    step: 'auth',
    step_index: 2,
    action: 'auth_submitted',
    auth_mode: 'signup',
    auth_method: 'password',
    source: 'chrome',
    elapsed_ms: 1250,
  })

  assert.equal(normalizeProductAnalyticsProperties('radius_nux_interaction', {
    nux_run_id: 'run-123',
    nux_version: 1,
    entrypoint: 'startup',
    step: 'subscription',
    action: 'made_up_button',
  }), undefined)
})

test('does not read encrypted authentication state for pre-auth NUX events', () => {
  assert.equal(shouldLoadProductAnalyticsAuthentication('radius_nux_started'), false)
  assert.equal(shouldLoadProductAnalyticsAuthentication('radius_nux_step_viewed'), false)
  assert.equal(shouldLoadProductAnalyticsAuthentication('radius_nux_interaction', true), true)
  assert.equal(shouldLoadProductAnalyticsAuthentication('radius_message_sent'), true)
})
