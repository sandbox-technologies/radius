import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildRadiusBrowserSentryRelease,
  buildRadiusBrowserSentryTags,
  getRadiusBrowserSentryEnvironment,
  readRadiusBrowserSentryDsn,
  shouldEnableRadiusBrowserSentry,
  RADIUS_BROWSER_SENTRY_DSN,
  RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_MAIN,
  RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_MAIN_ONLY,
  RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER,
  RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER_ONLY,
  RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_SHARED,
  RADIUS_BROWSER_SENTRY_PROJECT,
} from '../../src/shared/observability/sentry-config.ts'

test('buildRadiusBrowserSentryRelease uses the Radius Browser release namespace', () => {
  assert.equal(buildRadiusBrowserSentryRelease('1.2.3'), 'radiusbrowser@1.2.3')
  assert.equal(buildRadiusBrowserSentryRelease(' 1.2.3-beta.4 '), 'radiusbrowser@1.2.3-beta.4')
  assert.equal(buildRadiusBrowserSentryRelease(''), 'radiusbrowser@0.0.0')
})

test('getRadiusBrowserSentryEnvironment prefers build metadata and falls back by package mode', () => {
  assert.equal(getRadiusBrowserSentryEnvironment({ releaseChannel: 'nightly' }, true), 'nightly')
  assert.equal(getRadiusBrowserSentryEnvironment({ releaseChannel: ' stable ' }, true), 'stable')
  assert.equal(getRadiusBrowserSentryEnvironment({}, true), 'stable')
  assert.equal(getRadiusBrowserSentryEnvironment({}, false), 'local')
  assert.equal(getRadiusBrowserSentryEnvironment({ releaseChannel: 'stable' }, false), 'local')
  assert.equal(getRadiusBrowserSentryEnvironment({ releaseChannel: 'stable', version: '0.1.100-nightly.3' }, true), 'nightly')
})

test('wrecking-ball builds report their own environment, never stable or nightly', () => {
  assert.equal(getRadiusBrowserSentryEnvironment({ releaseLane: 'wrecking-ball', releaseChannel: 'wrecking-ball', version: '0.1.106-wrecking-ball.3' }, true), 'wrecking-ball')
  // A builder that predates the lane stamps the default channel.
  assert.equal(getRadiusBrowserSentryEnvironment({ releaseLane: 'wrecking-ball', releaseChannel: 'stable', version: '0.1.106-wrecking-ball.3' }, true), 'wrecking-ball')
  assert.equal(getRadiusBrowserSentryEnvironment({ releaseLane: 'development', releaseChannel: 'stable', version: '0.1.106-wrecking-ball.3' }, true), 'local')
  assert.equal(getRadiusBrowserSentryEnvironment({ releaseChannel: 'wrecking-ball', version: '0.1.106-wrecking-ball.3' }, false), 'local')
})

test('a build packaged without release metadata reports as local, whatever its version says', () => {
  // The development lane is the default when no release pipeline stamped the build.
  const local = { releaseLane: 'development', releaseChannel: 'stable', version: '0.1.101-nightly.11' }
  assert.equal(getRadiusBrowserSentryEnvironment(local, true), 'local')
  assert.equal(getRadiusBrowserSentryEnvironment({ ...local, version: '0.1.100' }, true), 'local')
  for (const releaseLane of ['nightly', 'production', 'preview']) {
    assert.equal(getRadiusBrowserSentryEnvironment({ ...local, releaseLane }, true), 'nightly')
  }
  assert.equal(getRadiusBrowserSentryEnvironment({ releaseLane: 'preview', releaseChannel: 'internal', version: '0.1.61-preview.1' }, true), 'internal')
})

test('buildRadiusBrowserSentryTags emits stable string tags', () => {
  assert.deepEqual(
    buildRadiusBrowserSentryTags({
      releaseLane: 'production',
      releaseChannel: 'stable',
      updateChecksEnabled: true,
    }),
    {
      appId: 'radiusbrowser',
      releaseLane: 'production',
      releaseChannel: 'stable',
      updateChecksEnabled: 'true',
    },
  )
})

test('shouldEnableRadiusBrowserSentry requires a dsn and keeps local dev disabled by default', () => {
  assert.equal(shouldEnableRadiusBrowserSentry({ dsn: '', isPackaged: true }), false)
  assert.equal(shouldEnableRadiusBrowserSentry({ dsn: 'https://public@sentry.example/1', isPackaged: true }), true)
  assert.equal(shouldEnableRadiusBrowserSentry({ dsn: 'https://public@sentry.example/1', isPackaged: false }), false)
  assert.equal(
    shouldEnableRadiusBrowserSentry({
      dsn: 'https://public@sentry.example/1',
      forceEnableInDev: true,
      isPackaged: false,
    }),
    true,
  )
})

test('readRadiusBrowserSentryDsn prefers the Radius-specific dsn over the generic fallback', () => {
  assert.equal(readRadiusBrowserSentryDsn(' https://radius@sentry.example/1 ', 'https://generic@sentry.example/2'), 'https://radius@sentry.example/1')
  assert.equal(readRadiusBrowserSentryDsn('', ' https://generic@sentry.example/2 '), 'https://generic@sentry.example/2')
  assert.equal(readRadiusBrowserSentryDsn(undefined, undefined), '')
})

test('Radius Browser Sentry constants target the provisioned Sentry project', () => {
  assert.equal(RADIUS_BROWSER_SENTRY_PROJECT, 'radius')
  assert.equal(
    RADIUS_BROWSER_SENTRY_DSN,
    '',
  )
})

test('ignore-error lists are split by process and disjoint between the process-only halves', () => {
  assert.ok(RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_SHARED.length > 0, 'shared list must not be empty')
  assert.ok(RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_MAIN_ONLY.length > 0, 'main-only list must not be empty')
  assert.ok(RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER_ONLY.length > 0, 'renderer-only list must not be empty')

  const mainOnly = new Set(RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_MAIN_ONLY.map(String))
  for (const pattern of RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER_ONLY) {
    assert.ok(
      !mainOnly.has(String(pattern)),
      `pattern ${String(pattern)} appears in both MAIN_ONLY and RENDERER_ONLY; move it to SHARED instead`,
    )
  }

  assert.equal(
    RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_MAIN.length,
    RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_SHARED.length + RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_MAIN_ONLY.length,
    'MAIN must concatenate SHARED + MAIN_ONLY',
  )
  assert.equal(
    RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER.length,
    RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_SHARED.length + RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER_ONLY.length,
    'RENDERER must concatenate SHARED + RENDERER_ONLY',
  )
})
