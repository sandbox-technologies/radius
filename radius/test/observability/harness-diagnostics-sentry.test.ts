import assert from 'node:assert/strict'
import test from 'node:test'
import { summarizeCodexDiagnostic } from '../../src/main/lib/agent-runtime/harness-diagnostic-summary.ts'

import {
  HARNESS_DIAGNOSTIC_PREFIX,
  classifyCodexAppServerLogLine,
  parseHarnessDiagnosticLine,
} from '../../src/main/lib/agent-runtime/harness-diagnostics.ts'
import { buildHarnessDiagnosticBreadcrumb } from '../../src/main/lib/agent-runtime/harness-diagnostics-sentry.ts'
import { buildTurnStallEvent } from '../../src/main/lib/observability/agent-turn-stall-event.ts'
import { selectHarnessFailureDetails } from '../../src/shared/chat/harness-failure.ts'
import { CliLoginDiagnostics } from '../../src/main/lib/agent-runtime/cli-login-diagnostics.ts'
import { buildClaudeLoginFailureReport } from '../../src/main/lib/observability/cli-login-failure-data.ts'
import {
  checkTurnStall,
  createTurnStallState,
  noteTurnActivity,
  type TurnStallReport,
} from '../../src/main/lib/observability/agent-turn-stall-monitor.ts'

// Regression model of Relay's default @password:filter rule, whose _meta
// annotations identified filtered payload loss. This is not a full Relay SDK.
// Source: getsentry/relay, relay-pii/src/regexes.rs (verified 2026-10-07).
// TOKEN_KEY_REGEX applies to keys; PASSWORD_KEY_REGEX applies to keys AND values.
// The real Relay check also confirms filtered numeric fields become null.
const TOKEN_KEY = /token/i
const PASSWORD_KEY = /password|secret|passwd|api[-_]key|apikey|auth|credentials|mysql_pwd|privatekey|private[-_]key|token[^\s]*[:=]|^otp$|^two[-_]factor$/i
function passwordFilter(value: unknown, key = ''): unknown {
  if (TOKEN_KEY.test(key) || PASSWORD_KEY.test(key)) return typeof value === 'string' ? '[Filtered]' : null
  if (typeof value === 'string') {
    if (PASSWORD_KEY.test(value)) return '[Filtered]'
    return value.replace(/\b(Bearer\s+)([^\s]+)/gi, '$1[Filtered]')
  }
  if (Array.isArray(value)) return value.map((entry) => passwordFilter(entry))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, passwordFilter(v, k)]))
  }
  return value
}

const context = { requestId: 'req-1', turnId: 'turn-1', runId: 'run-1', conversationId: 'conv-1', provider: 'codex-bridge', model: 'gpt-5.6-sol' }
const at = '2026-10-07T15:00:00.000Z'

test('Claude login reports retain phase and failure evidence through credential scrubbing', () => {
  for (const [output, failureKind] of [
    ['certificate verify failed', 'certificate'], ['ECONNREFUSED', 'connection'],
    ['invalid_grant', 'rejected'], ['posix_spawnp failed', 'launch'],
  ]) {
    const diagnostics = new CliLoginDiagnostics()
    diagnostics.started()
    diagnostics.observe('https://claude.com/cai/oauth/')
    diagnostics.observe(`authorize?state=private-state&code=private-code\n${output}`)
    // Once recognized, phase and classification survive the bounded tail rolling over.
    diagnostics.observe('x'.repeat(10_000))
    diagnostics.exited(1, 0)
    const report = buildClaudeLoginFailureReport(diagnostics.failure(new Error('private raw error')), {
      attemptId: 'attempt-1', phase: 'login-process', durationMs: 0,
    })
    assert.equal(report?.options.tags.failureKind, failureKind)
    assert.equal(report?.options.tags.phase, 'browser-sign-in')
    assert.equal(report?.options.extra.exitCode, 1)
    assert.equal(report?.options.extra.browserLinkSeen, true)
    assert.doesNotMatch(JSON.stringify(report), /private|https:|state=|code=/)
    assert.deepEqual(passwordFilter(report), report)
  }
})

test('SQLite startup failures retain classification without exposing native paths', () => {
  const breadcrumb = breadcrumbFor('Error: failed to initialize sqlite state runtime under /Users/private-name/.codex: failed to initialize state runtime at /Users/private-name/.codex')
  assert.equal(breadcrumb.level, 'error')
  assert.equal(breadcrumb.data.diagnosticCategory, 'state.sqlite-init-failed')
  assert.doesNotMatch(JSON.stringify(breadcrumb), /private-name/)
  assert.deepEqual(passwordFilter(breadcrumb), breadcrumb)
  assert.equal(classifyCodexAppServerLogLine('model output: Error: failed to initialize sqlite state runtime under /tmp'), null)
})

test('terminal failure reports survive scrubbing and ignore worker content and correlation', () => {
  const failure = selectHarnessFailureDetails({
    failureCode: 'sqlite_state_init_failed', phase: 'startup', exitCode: 1, signal: null, processAgeMs: 5304,
    sqliteCause: 'locked', runId: 'wrong-run', requestId: 'wrong-request', path: '/Users/private-name/.codex', password: 'fake-secret',
  })
  assert.ok(failure)
  assert.equal(failure.sqliteCause, 'unknown')
  assert.deepEqual(passwordFilter(failure), failure)
  assert.doesNotMatch(JSON.stringify(failure), /private-name|fake-secret|wrong-|locked/)
  for (const invalid of [
    { signal: 'SIGSECRET' }, { exitCode: NaN }, { exitCode: '1' }, { processAgeMs: Infinity },
    { processAgeMs: -1 }, { phase: 'unknown' }, { failureCode: 'password=value' },
  ]) assert.equal(selectHarnessFailureDetails({ ...failure, ...invalid }), undefined)
})

test('automatic SQLite snapshots retain attribution and file metadata through the worker boundary', () => {
  const failure = selectHarnessFailureDetails({
    failureCode: 'sqlite_state_init_failed', phase: 'startup', exitCode: 1, signal: null, processAgeMs: 5310,
    sqliteDiagnostics: { childPid: 123, hostPid: 12, snapshots: [{
      stage: 'startup-wait', atMs: 2001, durationMs: 240, status: 'collected', rootSource: 'child-open-file',
      processScan: 'ok', matchingProcessCount: 2, freeBytes: 1000000,
      processes: [{ pid: 456, parentPid: 45, owner: 'codex-desktop', currentChild: false, files: ['state_5.sqlite', 'state_5.sqlite-wal'] }],
      files: [{ file: 'state_5.sqlite', kind: 'file', bytes: 4096, mode: 0o600 }],
    }] },
  })
  assert.ok(failure?.sqliteDiagnostics)
  assert.equal(failure.sqliteCause, 'unknown', 'open descriptors do not prove lock ownership')
  assert.equal(failure.sqliteDiagnostics.childPid, 123)
  const [snapshot] = failure.sqliteDiagnostics.snapshots
  assert.deepEqual(snapshot.processes, [{ pid: 456, parentPid: 45, owner: 'codex-desktop', currentChild: false, files: ['state_5.sqlite', 'state_5.sqlite-wal'] }])
  assert.deepEqual(snapshot.files, [{ file: 'state_5.sqlite', kind: 'file', bytes: 4096, mode: 0o600 }])
  assert.deepEqual(passwordFilter(failure), failure)
})

function breadcrumbFor(line: string) {
  const classified = classifyCodexAppServerLogLine(line)
  assert.ok(classified)
  const parsed = parseHarnessDiagnosticLine(HARNESS_DIAGNOSTIC_PREFIX + JSON.stringify({
    source: 'codex-app-server', requestId: context.requestId, at, ...classified,
  }))
  assert.ok(parsed)
  return buildHarnessDiagnosticBreadcrumb(parsed, 'codex')
}

test('diagnostic classification and correlation survive when Relay filters the message', () => {
  const breadcrumb = breadcrumbFor(`${at} ERROR codex_core::auth: refresh failed: request timed out (ETIMEDOUT)`)
  assert.equal(passwordFilter(breadcrumb.message), '[Filtered]', 'reproduce the original message loss')
  assert.equal(breadcrumb.data.diagnosticCategory, 'log.error')
  assert.equal(breadcrumb.data.component, 'identity')
  assert.equal(breadcrumb.data.failureKind, 'timeout')
  assert.equal(breadcrumb.data.errorCode, 'ETIMEDOUT')
  assert.equal(breadcrumb.data.requestId, context.requestId)
  assert.equal(breadcrumb.data.at, at)
  assert.deepEqual(passwordFilter(breadcrumb), { ...breadcrumb, message: '[Filtered]' })
})

test('provider and retry diagnostics retain numeric evidence separately from redacted text', () => {
  const samples = [
    { message: 'codex_core::client: request failed with status 429 Too Many Requests; Authorization: Bearer fake-value', expected: { httpStatus: 429, failureKind: 'rate-limit' } },
    { message: 'codex_api::transport: unexpected HTTP/2 503 Service Unavailable', expected: { httpStatus: 503, failureKind: 'server' } },
    { message: 'codex_core::auth: request failed: status_code=401', expected: { httpStatus: 401, failureKind: 'identity' } },
    { message: 'codex_core::session: startup auth prewarm failed: Missing environment variable: `AZURE_OPENAI_API_KEY`.', expected: { failureKind: 'configuration' } },
    { message: 'codex_core::client: stream disconnected - retrying sampling request (2/5): ECONNRESET', expected: { retryAttempt: 2, retryLimit: 5, errorCode: 'ECONNRESET', failureKind: 'connection' } },
    { message: 'codex_core::models_manager::manager: model catalog request timed out', expected: { component: 'model-catalog', failureKind: 'timeout' } },
  ]
  for (const { message, expected } of samples) {
    const breadcrumb = breadcrumbFor(`${at} WARN ${message}`)
    for (const [key, value] of Object.entries(expected)) {
      assert.equal(breadcrumb.data[key as keyof typeof breadcrumb.data], value, message)
    }
    assert.deepEqual(passwordFilter(breadcrumb.data), breadcrumb.data, message)
    assert.doesNotMatch(JSON.stringify(breadcrumb), /fake-value/)
  }
})

test('span numbers do not become HTTP statuses or retry counts; summaries precede truncation', () => {
  const breadcrumb = breadcrumbFor(`${at} WARN turn{turn.id=503 usedTokens=429}: codex_core::client: request failed ${'x'.repeat(650)} status 502`)
  assert.equal(breadcrumb.data.httpStatus, 502)
  assert.equal(breadcrumb.data.retryAttempt, undefined)
  assert.equal(breadcrumb.data.failureKind, 'server')
  assert.doesNotMatch(breadcrumb.message, /status 502/, 'detail can be truncated without losing the structured status')
  const noStatus = breadcrumbFor(`${at} WARN turn{turn.id=503 usedTokens=429}: codex_core::client: model request failed`)
  assert.equal(noStatus.data.httpStatus, undefined)
})

test('worker extras cannot leak credentials or override diagnostic correlation', () => {
  const breadcrumb = buildHarnessDiagnosticBreadcrumb({
    source: 'codex-app-server', category: 'log.error', level: 'error',
    requestId: context.requestId, at,
    message: 'Authorization: Bearer fake-bearer OPENAI_API_KEY=sk-fake-assignment https://user:pass@example.test/path?key=fake-query',
    data: {
      requestId: 'wrong-request', at: 'wrong-time', extensionId: 'wrong-extension', diagnosticCategory: 'wrong-category',
      accessToken: 'fake-access', password: 'fake-password', nested: { arbitrary: 'fake-nested' },
      component: 'auth=unused-value', failureKind: 'fake-kind', errorCode: 'sk-fake-code',
      httpStatus: '401', retryAttempt: Infinity, retryLimit: -1,
    },
  }, 'codex')
  assert.doesNotMatch(JSON.stringify(breadcrumb), /fake-|wrong-|unused-value|user:pass|\?key=/)
  assert.equal(breadcrumb.data.requestId, context.requestId)
  assert.equal(breadcrumb.data.at, at)
  assert.equal(breadcrumb.data.extensionId, 'codex')
  assert.equal(breadcrumb.data.diagnosticCategory, 'log.error')
  assert.equal(breadcrumb.data.errorCode, undefined)
  assert.equal(breadcrumb.data.httpStatus, undefined)
  assert.equal(breadcrumb.data.retryAttempt, undefined)
  assert.deepEqual(passwordFilter(breadcrumb.data), breadcrumb.data)
  assert.deepEqual(passwordFilter({ accessToken: 'a', password: 'b' }), { accessToken: '[Filtered]', password: '[Filtered]' })
})

test('usage and timing survive all stall lifecycle payloads without changing canonical counts', () => {
  assert.deepEqual(passwordFilter({ usedTokens: 30_903 }), { usedTokens: null })
  assert.equal(passwordFilter(JSON.stringify({ usedTokens: 30_903 })), '[Filtered]')
  const state = createTurnStallState(0)
  const reports: ReturnType<typeof buildTurnStallEvent>['extra'][] = []
  let now = 0
  const report = (event: TurnStallReport) => reports.push(buildTurnStallEvent(event).extra)
  noteTurnActivity(state, { kind: 'context.updated', seq: 1, payload: { usedTokens: 30_903 } }, context, report, 1_000)
  now = 100_000
  checkTurnStall(state, context, report, now)
  now = 200_000
  noteTurnActivity(state, { kind: 'reasoning.started', seq: 2 }, context, report, now)
  now = 300_000
  checkTurnStall(state, context, report, now)
  now = 400_000
  noteTurnActivity(state, { kind: 'turn.completed', seq: 3 }, context, report, now)
  assert.equal(reports.length, 4, 'initial stall, recovery, next stall, ended-stalled')
  for (const data of reports) {
    assert.equal(data.contextUsageCount, 30_903)
    assert.equal('usedTokens' in data, false)
    assert.deepEqual(passwordFilter(data), data)
    assert.equal(passwordFilter(JSON.stringify(data)), JSON.stringify(data))
    assert.match(data.requestId, /^[a-f0-9]{24}$/, 'correlation remains hashed at the event boundary')
    assert.equal(data.requestId, reports[0].requestId)
  }
  assert.equal(reports[0].noProgressMs, 100_000, 'context metadata is not provider progress')
  assert.equal(reports[0].turnAgeMs, 100_000)
  assert.equal(reports[1].noProgressMs, 200_000)
  assert.equal(state.usedTokens, 30_903)
})

test('unknown usage remains distinct from zero and a tool started at time zero retains its age', () => {
  const state = createTurnStallState(0)
  const report: TurnStallReport = { kind: 'stalled', silentMs: 90_000, at: 90_000, state, context }
  assert.equal(buildTurnStallEvent(report).extra.contextUsageCount, null)
  state.usedTokens = 0
  noteTurnActivity(state, { kind: 'tool.started', payload: { toolId: 'tool-1', toolName: 'browser_run' } }, context, () => {}, 0)
  const data = buildTurnStallEvent(report).extra
  assert.equal(data.contextUsageCount, 0)
  assert.equal(data.pendingTools[0].ageMs, 90_000)
  assert.equal(data.phase, 'tool')
})

for (const message of ['idle timeout waiting for SSE', 'request timed out', 'request time out', 'ETIMEDOUT']) {
  test(`timeout classification preserves ${message}`, () => {
    assert.equal(summarizeCodexDiagnostic(`codex_core::client: ${message}`).failureKind, 'timeout')
  })
}
