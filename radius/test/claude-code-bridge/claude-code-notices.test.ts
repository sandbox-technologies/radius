import assert from 'node:assert/strict'
import test from 'node:test'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { ClaudeCodeCanonicalEventNormalizer } from '../../src/main/lib/claude-code/claude-code-canonical-events.ts'

const frame = (value: Record<string, unknown>) => value as unknown as SDKMessage

test('retries and fallback notices explain delays without ending the turn or changing models', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('notice-test')
  const retry = normalizer.normalize(frame({ type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 5, retry_delay_ms: 1250, error_status: 529 }))
  assert.deepEqual(retry.map((event) => [event.kind, event.payload.message, event.payload.display]), [
    ['system.notice', 'Claude is retrying (2/5) in 2s after HTTP 529.', 'status'],
  ])
  for (const subtype of ['model_refusal_fallback', 'model_refusal_no_fallback']) {
    const [notice] = normalizer.normalize(frame({ type: 'system', subtype, scope: 'local', content: 'Using a fallback for this subagent.' }))
    assert.equal(notice.kind, 'system.notice')
    assert.equal(notice.payload.message, 'Using a fallback for this subagent.')
    assert.equal(notice.payload.modelId, undefined)
  }
  assert.deepEqual(normalizer.normalize(frame({ type: 'system', subtype: 'control_request_progress', status: 'started' })), [])
})

test('rate-limit warnings deduplicate, clear on recovery and distinguish shared budgets and extra usage', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('rate-test')
  assert.deepEqual(normalizer.normalize(frame({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', overageStatus: 'rejected' } })), [])
  const limited = frame({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', limitScope: 'group_pool', resetsAt: 1790791200 } })
  const [notice] = normalizer.normalize(limited)
  const localReset = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(1790791200 * 1000))
  assert.equal(notice.payload.message, `Claude team pool limit reached. Resets ${localReset}.`)
  assert.doesNotMatch(String(notice.payload.message), /\d{4}-\d{2}-\d{2}T/, 'no raw UTC ISO timestamp')
  assert.deepEqual(normalizer.normalize(limited), [])
  assert.deepEqual(normalizer.normalize(frame({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } })), [])
  assert.equal(normalizer.normalize(limited).length, 1)
  const [overage] = normalizer.normalize(frame({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', isUsingOverage: true, overageStatus: 'allowed' } }))
  assert.equal(overage.payload.level, 'info')
  assert.match(String(overage.payload.message), /using extra usage/)
})

test('the same rate-limit warning is visible again when a new turn attaches', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('first-run')
  const limited = frame({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', limitScope: 'group_pool' } })
  assert.equal(normalizer.normalize(limited).length, 1)
  assert.deepEqual(normalizer.normalize(limited), [])
  normalizer.setRunId('second-run')
  const [notice] = normalizer.normalize(limited)
  assert.equal(notice.kind, 'system.notice')
  assert.match(String(notice.payload.message), /team pool limit reached/)
  assert.deepEqual(normalizer.normalize(limited), [])
})

test('plugin load errors, local command output, authentication errors and structured result errors are visible', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('errors-test')
  const [plugin] = normalizer.normalize(frame({ type: 'system', subtype: 'init', plugin_errors: [{ plugin: 'inline[0]', type: 'new-category', message: 'Missing dependency' }] }))
  assert.equal(plugin.payload.message, 'Claude plugin inline[0]: Missing dependency')
  assert.equal(normalizer.normalize(frame({ type: 'system', subtype: 'local_command_output', content: 'Command finished.' }))[0].payload.message, 'Command finished.')
  assert.equal(normalizer.normalize(frame({ type: 'auth_status', error: 'Sign in again.' }))[0].payload.message, 'Sign in again.')
  const [failure] = normalizer.normalize(frame({ type: 'result', is_error: true, subtype: 'error_during_execution', errors: ['Workspace unavailable', 'Choose another folder.'] }))
  assert.equal(failure.kind, 'turn.error')
  assert.match(JSON.stringify(failure.payload), /Workspace unavailable\\nChoose another folder/)
})
