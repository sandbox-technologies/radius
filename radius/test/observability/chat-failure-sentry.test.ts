import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { captureChatFailure } from '../../src/shared/observability/chat-failure-sentry.ts'
import { withSentryDiagnosticFilter } from '../../src/shared/observability/sentry-diagnostics.ts'
import { RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER } from '../../src/shared/observability/sentry-config.ts'
import { shouldFilterRendererExtensionError } from '../../src/shared/observability/chat-failure-sentry-filter.ts'

type Capture = Parameters<Parameters<typeof captureChatFailure>[0]['captureException']>

function capture(stage: 'stream' | 'run', payload: Record<string, unknown>): Capture {
  const calls: Capture[] = []
  captureChatFailure({ captureException: (...args) => calls.push(args) }, stage, payload)
  assert.equal(calls.length, 1)
  return calls[0]
}

test('Sentry receives the underlying provider error as an exception with a cause fingerprint', () => {
  const message = 'Exceeded maximum number of images (50) allowed in the request.'
  const payload = { errorMessage: JSON.stringify({ error: { message, type: 'invalid_request_error', code: null } }),
    sessionId: 'chat-1', errorType: 'Error', provider: 'codex-bridge', model: 'gpt-6-astra' }
  const [error, context] = capture('stream', payload)
  assert.ok(error instanceof Error)
  assert.equal(error.message, message)
  assert.equal(error.name, 'invalid_request_error')
  assert.deepEqual(context, {
    level: 'error',
    fingerprint: ['chat-agent-error', 'invalid_request_error', '', message],
    tags: { component: 'chat', failureStage: 'stream', errorType: 'invalid_request_error',
      provider: 'codex-bridge', model: 'gpt-6-astra' },
    extra: payload,
  })
})

test('stream and run reports group together, but different causes do not', () => {
  const body = (message: string) => JSON.stringify({ error: { message, type: 'invalid_request_error' } })
  const [, stream] = capture('stream', { errorMessage: body('Too many images') })
  const [, run] = capture('run', { message: body('Too many images') })
  const [, different] = capture('stream', { errorMessage: body('Model not found') })
  assert.deepEqual(stream.fingerprint, run.fingerprint)
  assert.notDeepEqual(stream.fingerprint, different.fingerprint)
})

test('request IDs, URLs, and local home paths do not create an issue per occurrence', () => {
  const [, first] = capture('run', { message: 'spawn /Users/alice/codex ENOENT req_123456789 at https://a.example/responses?id=1' })
  const [, second] = capture('run', { message: 'spawn /Users/bob/codex ENOENT req_987654321 at https://b.example/responses?id=2' })
  assert.deepEqual(first.fingerprint, second.fingerprint)
})

test('plain agent failures retain their actual message and type', () => {
  const [error, context] = capture('stream', { errorMessage: 'Cursor Agent exited with code 1', errorType: 'Error' })
  assert.equal(error.message, 'Cursor Agent exited with code 1')
  assert.equal(context.tags.errorType, 'Error')
  assert.notEqual(error.message, 'Radius Browser chat streaming failed')
})

test('expected remote-Mac Codex configuration refusals are not captured as Sentry errors', () => {
  const calls: Capture[] = []
  const client = { captureException: (...args: Capture) => calls.push(args) }
  captureChatFailure(client, 'stream', {
    errorMessage: 'This Codex chat uses the model provider "Azure OpenAI (Foundry East US 2)" from the person\'s own Codex configuration, which Radius cannot take to another Mac yet. Tell the person that a Codex chat on OpenAI\'s own models can work on other Macs.',
    errorType: 'Error',
    provider: 'codex-bridge',
    model: 'codex-bridge/gpt-6-astra',
  })
  captureChatFailure(client, 'stream', {
    errorMessage: 'This Codex chat uses an API key saved in Radius, which Radius does not take to another Mac. Tell the person that a Codex chat on their Codex sign-in can work on other Macs.',
    errorType: 'Error',
    provider: 'codex-bridge',
  })
  assert.equal(calls.length, 0)
})

test('the installed Sentry SDK serializes cause, code, and grouping into its envelope', async () => {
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
    captureChatFailure(Sentry, 'stream', { errorMessage: 'Image count exceeded',
      errorType: 'invalid_request_error', errorCode: 'image_limit' })
    await Sentry.flush(5_000)
    assert.equal(events.length, 1)
    assert.equal(events[0].exception?.values?.[0].value, 'Image count exceeded')
    assert.equal(events[0].exception?.values?.[0].type, 'invalid_request_error')
    assert.equal(events[0].tags?.errorCode, 'image_limit')
    assert.deepEqual(events[0].fingerprint, ['chat-agent-error', 'invalid_request_error', 'image_limit', 'Image count exceeded'])
    Sentry.captureException(new Error('Failed to fetch'))
    captureChatFailure(Sentry, 'run', { message: 'Failed to fetch', errorType: 'TypeError' })
    await Sentry.flush(5_000)
    assert.equal(events.length, 2, 'ordinary network noise is dropped, but a terminal agent error is delivered')
    assert.equal(events[1].exception?.values?.[0].value, 'Failed to fetch')
    const exception = { values: [{ type: 'Error', value: 'Extension agent failed',
      stacktrace: { frames: [{ filename: 'chrome-extension://radius/chat.js', lineno: 1 }] } }] }
    Sentry.captureEvent({ exception })
    Sentry.captureEvent({ exception, tags: { component: 'chat', failureStage: 'run' },
      fingerprint: ['chat-agent-error', 'Error', '', 'Extension agent failed'] })
    await Sentry.flush(5_000)
    assert.equal(events.length, 3, 'extension noise is dropped, but explicit chat exceptions survive')
    assert.equal(events[2].exception?.values?.[0].value, 'Extension agent failed')
  } finally {
    await Sentry.close(5_000)
  }
})

test('provider content-filter stops are not captured, but other stream disconnects still are', () => {
  const calls: Capture[] = []
  const client = { captureException: (...args: Capture) => calls.push(args) }
  captureChatFailure(client, 'stream', {
    errorMessage: 'stream disconnected before completion: Incomplete response returned, reason: content_filter',
  })
  captureChatFailure(client, 'run', {
    message: JSON.stringify({ error: { message: 'stream disconnected before completion: Incomplete response returned, reason: content_filter' } }),
  })
  assert.equal(calls.length, 0)

  const [error] = capture('stream', { errorMessage: 'stream disconnected before completion: connection reset by peer' })
  assert.equal(error.message, 'stream disconnected before completion: connection reset by peer')
  const [other] = capture('stream', { errorMessage: 'stream disconnected before completion: Incomplete response returned, reason: max_output_tokens' })
  assert.match(other.message, /max_output_tokens/)
})

test('expected failures are counted by reason instead of disappearing', () => {
  const captured: Capture[] = []
  const counted: unknown[][] = []
  const client = {
    captureException: (...args: Capture) => captured.push(args),
    metrics: { count: (...args: unknown[]) => counted.push(args) },
  }
  captureChatFailure(client, 'stream', {
    errorMessage: 'stream disconnected before completion: Incomplete response returned, reason: content_filter',
    provider: 'codex-bridge', model: 'gpt-6-astra',
  })
  captureChatFailure(client, 'run', {
    message: 'This Codex chat uses an API key saved in Radius, which Radius does not take to another Mac.',
  })
  captureChatFailure(client, 'stream', { errorMessage: 'stream disconnected before completion: connection reset by peer' })
  assert.equal(captured.length, 1)
  assert.deepEqual(counted, [
    ['chat.expected_failure', 1, { attributes: { reason: 'content_filter', failureStage: 'stream', provider: 'codex-bridge', model: 'gpt-6-astra' } }],
    ['chat.expected_failure', 1, { attributes: { reason: 'codex_remote_config', failureStage: 'run' } }],
  ])
})
