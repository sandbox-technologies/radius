import assert from 'node:assert/strict'
import test from 'node:test'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { claudeMessageDiagnostic } from '../../src/main/lib/claude-code/turn-diagnostics'
import { createTurnStallState, noteTurnDiagnostic } from '../../src/main/lib/observability/agent-turn-stall-monitor'
import { diagnosticErrorCategory, diagnosticExitCode } from '../../src/main/lib/observability/agent-turn-diagnostics'

test('short Claude failure retains structured assistant category across a success subtype error result', () => {
  const state = createTurnStallState(0)
  noteTurnDiagnostic(state, claudeMessageDiagnostic({ type: 'assistant', error: 'rate_limit' } as SDKMessage))
  noteTurnDiagnostic(state, claudeMessageDiagnostic({ type: 'result', subtype: 'success', is_error: true } as SDKMessage))
  noteTurnDiagnostic(state, { kind: 'sdk.error', errorCategory: 'unknown' })
  assert.equal(state.sdk.errorCategory, 'rate-limit')
  assert.equal(state.sdk.messageSubtype, 'success')
  assert.equal(state.sdk.resultIsError, true)
})

test('process errors retain bounded exit codes, and connection errors remain distinct', () => {
  const state = createTurnStallState()
  const error = Object.assign(new Error('process exited with code 12'), { exitCode: 12 })
  noteTurnDiagnostic(state, { kind: 'sdk.error', errorCategory: diagnosticErrorCategory(error), exitCode: diagnosticExitCode(error) })
  assert.equal(state.sdk.errorCategory, 'process-exit')
  assert.equal(state.sdk.exitCode, 12)
  assert.equal(diagnosticErrorCategory('received 429 tokens'), 'unknown')
  assert.equal(diagnosticErrorCategory('ECONNREFUSED'), 'network')
  assert.equal(diagnosticErrorCategory('HTTP 401'), 'authentication')
  assert.equal(diagnosticErrorCategory('HTTP 429'), 'rate-limit')
  assert.equal(diagnosticExitCode('exited with code 9'), 9)
})
