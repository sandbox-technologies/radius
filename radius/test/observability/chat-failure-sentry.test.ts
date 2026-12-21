import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { withSentryDiagnosticFilter } from '../../src/shared/observability/sentry-diagnostics.ts'
import { RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER } from '../../src/shared/observability/sentry-config.ts'
import { shouldFilterRendererExtensionError } from '../../src/shared/observability/chat-failure-sentry-filter.ts'

test('renderer Sentry filters keep explicit chat errors while dropping network and extension noise', async () => {
  const require = createRequire(import.meta.url)
  const sdkRequire = createRequire(require.resolve('@sentry/electron/main'))
  const Sentry = sdkRequire('@sentry/node') as typeof import('@sentry/electron/main')
  const events: Array<{ exception?: { values?: Array<{ type?: string; value?: string }> }; fingerprint?: string[]; tags?: Record<string, string> }> = []
  Sentry.init({
    dsn: 'https://public@sentry.invalid/1', defaultIntegrations: false,
    ignoreErrors: [...RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER],
    integrations: [withSentryDiagnosticFilter(Sentry.eventFiltersIntegration(), () => false)],
    beforeSend: (event) => shouldFilterRendererExtensionError(event) ? null : event,
    transport: () => ({
      send: async (envelope) => {
        for (const [header, payload] of envelope[1]) {
          if (header.type === 'event') events.push(payload as typeof events[number])
        }
        return { statusCode: 200 }
      },
      flush: async () => true,
    }),
  })
  try {
    Sentry.captureException(new Error('Failed to fetch'))
    Sentry.captureException(new TypeError('Failed to fetch'), {
      tags: { component: 'chat', failureStage: 'run' },
      fingerprint: ['chat-agent-error', 'TypeError', '', 'Failed to fetch'],
    })
    await Sentry.flush(5_000)
    assert.equal(events.length, 1, 'ordinary network noise is dropped, but a terminal agent error is delivered')
    assert.equal(events[0].exception?.values?.[0].value, 'Failed to fetch')
    const exception = { values: [{ type: 'Error', value: 'Extension agent failed',
      stacktrace: { frames: [{ filename: 'chrome-extension://radius/chat.js', lineno: 1 }] } }] }
    Sentry.captureEvent({ exception })
    Sentry.captureEvent({ exception, tags: { component: 'chat', failureStage: 'run' },
      fingerprint: ['chat-agent-error', 'Error', '', 'Extension agent failed'] })
    await Sentry.flush(5_000)
    assert.equal(events.length, 2, 'extension noise is dropped, but explicit chat exceptions survive')
    assert.equal(events[1].exception?.values?.[0].value, 'Extension agent failed')
  } finally {
    await Sentry.close(5_000)
  }
})
