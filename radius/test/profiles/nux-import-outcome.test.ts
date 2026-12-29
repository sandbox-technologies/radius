import assert from 'node:assert/strict'
import test from 'node:test'

import type { BrowserImportProfileResult, BrowserImportRunResult } from '../../src/shared/profiles/contracts'
import { browserImportOutcomeFromRun, browserImportTelemetryOutcome, canAdvanceNuxImport, countBrowserImportWarnings, nuxImportResultMessage, type BrowserImportOutcome } from '../../src/main/features/nux/nux-import-outcome'
import { runNuxImportAttempt } from '../../src/main/features/nux/nux-import-coordinator'

function entry(id: string, success = true): BrowserImportProfileResult {
  return {
    sourceBrowser: 'chrome', sourceProfilePath: '/synthetic/private-source',
    profile: success ? { id, name: 'Private name', avatar: '', partition: `persist:${id}`, createdAtMs: 1 } : null,
    summary: { success, imported: success ? ['tabs'] : [], warnings: [], counts: { tabs: 3 }, stores: { tabs: true, cookies: true } },
  }
}

function run(...profiles: BrowserImportProfileResult[]): BrowserImportRunResult {
  return { profiles, warnings: profiles.flatMap((profile) => profile.summary.warnings), warningDetails: profiles.flatMap((profile) => profile.summary.warningDetails ?? []) }
}

test('only successful reported profiles complete; missing counts remain unknown', () => {
  const outcome = browserImportOutcomeFromRun(run(entry('one')), 1)
  assert.equal(outcome.status, 'completed')
  if (outcome.status !== 'completed') return assert.fail('expected completed')
  assert.deepEqual(outcome.importedProfileIds, ['one'])
  assert.equal(outcome.failedProfileCount, 0)
  assert.deepEqual(outcome.categories, [
    { profileId: 'one', surface: 'tabs', importedCount: 3, warningCount: 0 },
    { profileId: 'one', surface: 'cookies', warningCount: 0 },
  ])
  const serialized = JSON.stringify(outcome)
  assert.doesNotMatch(serialized, /Private name|private-source|persist:/)
})

test('warnings and counted affected items make an otherwise successful profile partial', () => {
  const profile = entry('one')
  profile.summary.warnings = ['Private warning text']
  profile.summary.warningDetails = [{ surface: 'cookies', count: 2, reason: 'private detail' }]
  profile.summary.counts = { ...profile.summary.counts, cookies: 0 }
  const outcome = browserImportOutcomeFromRun(run(profile), 1)
  assert.equal(outcome.status, 'partial')
  if (outcome.status !== 'partial') return assert.fail('expected partial')
  assert.equal(outcome.warningCount, 1, 'top-level mirrored warnings must not be counted twice')
  assert.deepEqual(outcome.categories[1], { profileId: 'one', surface: 'cookies', importedCount: 0, affectedCount: 2, warningCount: 1 })
  assert.doesNotMatch(JSON.stringify(outcome), /Private warning|private detail/)
  assert.match(nuxImportResultMessage(outcome).message, /partially/)
})

test('mixed failure, missing result, summary failure, and all-failed runs are not completed', () => {
  assert.equal(browserImportOutcomeFromRun(run(entry('one'), entry('two', false)), 2).status, 'partial')
  assert.equal(browserImportOutcomeFromRun(run(entry('one')), 2).status, 'partial')
  assert.equal(browserImportOutcomeFromRun(run(entry('one', false)), 1).status, 'failed')
  assert.equal(browserImportOutcomeFromRun(run(), 1).status, 'failed')
  const inconsistent = entry('one')
  inconsistent.summary.success = false
  const failed = browserImportOutcomeFromRun(run(inconsistent), 1)
  assert.equal(failed.status, 'failed')
  if (failed.status !== 'failed') return assert.fail('expected failure')
  assert.equal(failed.categories?.[0].importedCount, undefined, 'uncommitted counts are not presented as imported')
})

test('warning details without warning strings and pre-import warnings still make partial', () => {
  const profile = entry('one')
  profile.summary.warningDetails = [{ surface: 'passwords', reason: 'unavailable' }]
  assert.equal(browserImportOutcomeFromRun(run(profile), 1).status, 'partial')
  assert.equal(browserImportOutcomeFromRun(run(entry('one')), 1, 1).status, 'partial')
})

test('invalid and absent source counts are not invented as zero', () => {
  const profile = entry('one')
  profile.summary.counts = { tabs: -1, passwords: Number.NaN, cookies: 0 }
  const outcome = browserImportOutcomeFromRun(run(profile), 1)
  if (outcome.status !== 'completed') return assert.fail('expected completed')
  assert.equal(outcome.categories.find((category) => category.surface === 'tabs')?.importedCount, undefined)
  assert.equal(outcome.categories.find((category) => category.surface === 'passwords')?.importedCount, undefined)
  assert.equal(outcome.categories.find((category) => category.surface === 'cookies')?.importedCount, 0)
})

test('result messages aggregate thousands of profile rows into bounded surface totals', () => {
  const result = run(...Array.from({ length: 2000 }, (_, index) => entry(`profile-${index}`)))
  const outcome = browserImportOutcomeFromRun(result, 2001)
  const message = nuxImportResultMessage(outcome)
  assert.match(message.detail, /Tabs: 6000 imported\./)
  assert.match(message.detail, /Cookies: imported count unavailable\./)
  assert.equal(message.detail.split('\n').filter((line) => line.startsWith('Tabs:')).length, 1)
  assert.ok(message.detail.split('\n').length <= 18)
  assert.ok(message.detail.length < 2500)
})

test('mixed known and unknown counts preserve reported sums without claiming a complete total', () => {
  const first = entry('one')
  first.summary.warningDetails = [{ surface: 'cookies', count: 2, reason: 'fixture' }, { surface: 'cookies', reason: 'unknown count' }]
  const second = entry('two')
  second.summary.counts = { cookies: 0 }
  const message = nuxImportResultMessage(browserImportOutcomeFromRun(run(first, second), 2))
  assert.match(message.detail, /Tabs: 3 reported imported; total unavailable\./)
  assert.match(message.detail, /Cookies: 0 reported imported; total unavailable; 2 reported affected by warnings; affected total unavailable\./)
})

const outcomes: BrowserImportOutcome[] = [
  { status: 'cancelled' },
  { status: 'skipped', reason: 'no-selection' },
  browserImportOutcomeFromRun(run(entry('one')), 1),
  browserImportOutcomeFromRun(run(entry('one')), 2),
  browserImportOutcomeFromRun(run(entry('one', false)), 1),
]
for (const outcome of outcomes) {
  test(`${outcome.status}: navigation and telemetry use the typed outcome`, async () => {
    // The NUX-only presentation policy does not change the shared outcome rule.
    assert.equal(canAdvanceNuxImport(outcome), outcome.status === 'skipped' || outcome.status === 'completed')
    assert.equal(canAdvanceNuxImport(outcome, 'continue'), true)
    const events: unknown[][] = []
    const result = await runNuxImportAttempt({
      runWizard: async () => ({ profiles: [], outcome }),
      prepareProfiles: async () => assert.fail('No committed profile records were supplied'),
      analytics: {
        interaction: (...args) => events.push(['interaction', ...args]),
        stepFailed: (...args) => events.push(['stepFailed', ...args]),
      },
      acknowledge: async () => assert.fail('NUX must not acknowledge any result'),
    })
    assert.equal(result.advance, outcome.status !== 'failed')
    assert.equal(result.abandoned, false)
    assert.deepEqual(result.outcome, outcome)
    assert.deepEqual(events, [outcome.status === 'partial' || outcome.status === 'failed'
      ? ['stepFailed', 'import_started', `import_${outcome.status}`]
      : ['interaction', `import_${outcome.status}`]])
  })
}

for (const outcome of outcomes.filter(outcome => outcome.status === 'failed' || outcome.status === 'cancelled')) {
  test(`${outcome.status}: failed imports return to selection; cancellation can skip without a result decision`, async () => {
    const result = await runNuxImportAttempt({
      runWizard: async () => ({ profiles: [], outcome }),
      prepareProfiles: async () => assert.fail('No committed profile records were supplied'),
      analytics: { interaction: () => {}, stepFailed: () => {} },
      acknowledge: async () => assert.fail('No result decision required'),
    })
    assert.equal(result.advance, outcome.status !== 'failed')
    assert.equal(result.abandoned, false)
    assert.deepEqual(result.outcome, outcome)
  })
}

test('thrown import returns to source selection with failure-only telemetry', async () => {
  const result = await runNuxImportAttempt({
    runWizard: async () => { throw new Error('private path or provider payload') },
    prepareProfiles: async () => assert.fail('must not prepare on a thrown import'),
    analytics: { interaction: () => assert.fail('must not report completion/skip'), stepFailed: (_action, reason) => assert.equal(reason, 'import_failed') },
    acknowledge: async () => assert.fail('Thrown import has no result page'),
  })
  assert.equal(result.advance, false)
  assert.deepEqual(result.outcome, { status: 'failed', reason: 'unexpected-error' })
})

test('partial profiles are prepared once and proceed without acknowledgement, preserving outcome facts', async () => {
  const profile = entry('one').profile
  assert.ok(profile)
  const events: string[] = []
  const outcome = browserImportOutcomeFromRun(run(entry('one')), 2)
  const result = await runNuxImportAttempt({
    runWizard: async () => { events.push('wizard'); return { profiles: [profile], outcome } },
    prepareProfiles: async (profiles) => { assert.deepEqual(profiles, [profile]); events.push('prepare') },
    analytics: { interaction: (action) => events.push(action), stepFailed: (_action, reason) => events.push(reason) },
    acknowledge: async () => assert.fail('Partial imports have no acknowledgement page'),
  })
  assert.equal(result.advance, true)
  assert.deepEqual(result.outcome, outcome)
  assert.equal(result.outcome.status, 'partial')
  assert.deepEqual(events, ['wizard', 'prepare', 'import_partial'])
})

test('profile preparation failure retains known import counts without acknowledgement', async () => {
  const profile = entry('one').profile
  assert.ok(profile)
  const result = await runNuxImportAttempt({
    runWizard: async () => ({ profiles: [profile], outcome: browserImportOutcomeFromRun(run(entry('one')), 1) }),
    prepareProfiles: async () => { throw new Error('private failure') },
    analytics: { interaction: () => assert.fail('must not record completed'), stepFailed: (_action, reason) => assert.equal(reason, 'import_failed') },
    acknowledge: async () => assert.fail('Preparation failure has no result page'),
  })
  assert.equal(result.advance, false)
  const outcome = result.outcome
  if (outcome.status !== 'failed') return assert.fail('expected failed')
  assert.equal(outcome.reason, 'setup-failed')
  assert.equal(outcome.importedProfileCount, 1)
  assert.equal(outcome.categories?.[0].importedCount, 3)
})

for (const selectedCount of [1, 2]) {
  test(`automatic import routing cannot advance after close/replay during preparation (${selectedCount})`, async () => {
    const profile = entry('one').profile!
    const outcome = browserImportOutcomeFromRun(run(entry('one')), selectedCount)
    let current = true
    let release!: () => void
    const prepared = new Promise<void>(resolve => { release = resolve })
    const events: string[] = []
    const task = runNuxImportAttempt({
      isCurrent: () => current,
      runWizard: async () => ({ profiles: [profile], outcome }),
      prepareProfiles: async () => { events.push('prepare'); await prepared },
      analytics: { interaction: action => events.push(action), stepFailed: (_action, reason) => events.push(reason) },
      acknowledge: async () => assert.fail('Abandoned attempt must not show a result'),
    })
    await new Promise(setImmediate)
    current = false
    release()
    const result = await task
    assert.equal(result.advance, false)
    assert.equal(result.abandoned, true)
    assert.deepEqual(result.outcome, outcome)
    assert.deepEqual(events, ['prepare'])
  })
}

test('unconfirmed profile records never get promoted by NUX', async () => {
  const unconfirmed = entry('one')
  unconfirmed.summary.success = false
  const profile = unconfirmed.profile
  assert.ok(profile)
  const result = await runNuxImportAttempt({
    runWizard: async () => ({ profiles: [profile], outcome: browserImportOutcomeFromRun(run(unconfirmed), 1) }),
    prepareProfiles: async () => assert.fail('unconfirmed profile was promoted'),
    analytics: { interaction: () => assert.fail('must not record success'), stepFailed: () => {} },
    acknowledge: async () => 'continue',
  })
  assert.equal(result.advance, false)
})

for (const outcome of outcomes) {
  test(`${outcome.status}: window close during the wizard is abandonment, never completion`, async () => {
    let current = true
    const result = await runNuxImportAttempt({
      isCurrent: () => current,
      runWizard: async () => { current = false; return { profiles: [], outcome } },
      prepareProfiles: async () => assert.fail('Closed host must not prepare profiles'),
      analytics: { interaction: () => assert.fail('No completion event after close'), stepFailed: () => assert.fail('No result event after close') },
      acknowledge: async () => assert.fail('Closed host must not show a result'),
    })
    assert.deepEqual(result, { outcome, advance: false, abandoned: true })
  })
}

for (const outcome of outcomes) {
  test(`${outcome.status}: close/replay during final telemetry cannot advance`, async () => {
    let current = true
    const events: unknown[][] = []
    const result = await runNuxImportAttempt({
      isCurrent: () => current,
      runWizard: async () => ({ profiles: [], outcome }),
      prepareProfiles: async () => assert.fail('No profiles'),
      analytics: {
        interaction: (...args) => { events.push(['interaction', ...args]); current = false },
        stepFailed: (...args) => { events.push(['stepFailed', ...args]); current = false },
      },
      acknowledge: async () => assert.fail('No result page after telemetry invalidation'),
    })
    assert.deepEqual(result, { outcome, advance: false, abandoned: true })
    assert.deepEqual(events, [outcome.status === 'partial' || outcome.status === 'failed'
      ? ['stepFailed', 'import_started', `import_${outcome.status}`]
      : ['interaction', `import_${outcome.status}`]])
  })
}

test('already stale attempts cannot execute, prepare, acknowledge or emit telemetry', async () => {
  const result = await runNuxImportAttempt({
    isCurrent: () => false,
    runWizard: async () => assert.fail('Stale attempt started a wizard'),
    prepareProfiles: async () => assert.fail('Stale attempt prepared profiles'),
    analytics: {
      interaction: () => assert.fail('Stale attempt emitted an interaction'),
      stepFailed: () => assert.fail('Stale attempt emitted a failure'),
    },
    acknowledge: async () => assert.fail('Stale attempt showed a result page'),
  })
  assert.equal(result.advance, false)
  assert.equal(result.abandoned, true)
})

// Mirrors the orchestrator: a run lists, once per occurrence, the warnings each summary declared expected.
function classifiedRun(...profiles: BrowserImportProfileResult[]): BrowserImportRunResult {
  return { ...run(...profiles), expectedWarnings: profiles.flatMap((profile) => {
    const expected = new Set(profile.summary.expectedWarnings ?? [])
    return profile.summary.warnings.filter(warning => expected.has(warning))
  }) }
}

function space(id: string, warnings: string[], expectedWarnings: string[], success = true): BrowserImportProfileResult {
  const profile = entry(id, success)
  profile.summary.warnings = warnings
  profile.summary.expectedWarnings = expectedWarnings
  return profile
}

const NOTES = ['Session command 14 is not supported; associated metadata may be absent.', '2 source windows will share one destination Space window.']
const LOSS = 'Some sign-ins were rejected by the browser.'

test('expected notes alone are a completion for Sentry and still partial for the user', () => {
  const result = classifiedRun(space('one', NOTES, NOTES), space('two', NOTES, NOTES), space('three', NOTES, NOTES))
  const outcome = browserImportOutcomeFromRun(result, 3)
  const counts = countBrowserImportWarnings(result)
  assert.deepEqual(counts, { total: 6, expected: 6, loss: 0, unique: 2, uniqueLoss: 0 })
  assert.equal(browserImportTelemetryOutcome(outcome, counts), 'completed')
  assert.equal(outcome.status, 'partial', 'the user-facing status does not use warning kinds')
  if (outcome.status !== 'partial') return assert.fail('expected partial')
  assert.equal(outcome.warningCount, 6)
  assert.equal(canAdvanceNuxImport(outcome), false, 'onboarding still asks before continuing')
  assert.match(nuxImportResultMessage(outcome).message, /partially/)
  assert.match(nuxImportResultMessage(outcome).detail, /6 import warnings reported/)
  assert.match(nuxImportResultMessage(outcome, 'settings').message, /items to review/)
})

test('one real loss among expected notes stays a partial import for Sentry and for the user', () => {
  const account = [...NOTES, LOSS]
  const result = classifiedRun(space('one', account, NOTES), space('two', account, NOTES))
  const outcome = browserImportOutcomeFromRun(result, 2)
  const counts = countBrowserImportWarnings(result)
  assert.deepEqual(counts, { total: 6, expected: 4, loss: 2, unique: 3, uniqueLoss: 1 }, 'one loss repeated by two Spaces')
  assert.equal(browserImportTelemetryOutcome(outcome, counts), 'partial')
  assert.equal(outcome.status, 'partial')
  assert.match(nuxImportResultMessage(outcome).message, /partially/)
})

test('a failed profile is a partial import for Sentry even when every warning is an expected note', () => {
  const result = classifiedRun(space('one', NOTES, NOTES), space('two', [], [], false))
  const outcome = browserImportOutcomeFromRun(result, 2)
  const counts = countBrowserImportWarnings(result)
  assert.equal(counts.loss, 0)
  assert.equal(browserImportTelemetryOutcome(outcome, counts), 'partial')
  assert.equal(outcome.status, 'partial')
  if (outcome.status !== 'partial') return assert.fail('expected partial')
  assert.equal(outcome.failedProfileCount, 1)
})

test('completed and failed outcomes reach Sentry unchanged, and unclassified warnings count as loss', () => {
  const clean = classifiedRun(space('one', [], []))
  assert.equal(browserImportTelemetryOutcome(browserImportOutcomeFromRun(clean, 1), countBrowserImportWarnings(clean)), 'completed')
  const failed = classifiedRun(space('one', NOTES, NOTES, false))
  assert.equal(browserImportTelemetryOutcome(browserImportOutcomeFromRun(failed, 1), countBrowserImportWarnings(failed)), 'failed')
  const legacy = run(space('one', NOTES, NOTES))
  assert.deepEqual(countBrowserImportWarnings(legacy), { total: 2, expected: 0, loss: 2, unique: 2, uniqueLoss: 2 },
    'a run that does not say which warnings are expected hides none')
  assert.equal(browserImportTelemetryOutcome(browserImportOutcomeFromRun(legacy, 1), countBrowserImportWarnings(legacy)), 'partial')
})

test('an expected entry accounts for one occurrence, and warnings raised outside the run are included', () => {
  const stale = { warnings: [LOSS, LOSS, NOTES[0]], expectedWarnings: [LOSS, 'not a warning of this run'] }
  assert.deepEqual(countBrowserImportWarnings(stale), { total: 3, expected: 1, loss: 2, unique: 2, uniqueLoss: 2 })
  const malformed = { warnings: [LOSS], expectedWarnings: LOSS as unknown as string[] }
  assert.equal(countBrowserImportWarnings(malformed).loss, 1)
  const result = classifiedRun(space('one', NOTES, NOTES))
  const panes = '3 Dia panes have no transferable webpage.'
  assert.deepEqual(countBrowserImportWarnings(result, { warnings: [panes], expectedWarnings: [panes] }),
    { total: 3, expected: 3, loss: 0, unique: 3, uniqueLoss: 0 })
  assert.deepEqual(countBrowserImportWarnings(result, { warnings: ['Dia tabs could not be decrypted.'] }),
    { total: 3, expected: 2, loss: 1, unique: 3, uniqueLoss: 1 })
})

test('import result counts use the singular for one, on onboarding and Settings', () => {
  const outcome = (count: number): BrowserImportOutcome => ({ status: 'failed', reason: 'import-failed',
    importedProfileCount: count, failedProfileCount: count, preservedProfileCount: count, warningCount: count })
  const onboarding = (count: number) => nuxImportResultMessage(outcome(count)).detail.split('\n')
  const settings = (count: number) => nuxImportResultMessage(outcome(count), 'settings').detail.split('\n')
  for (const line of ['1 profile imported.', '1 profile could not be imported.',
    '1 existing profile kept because replacement was incomplete.', '1 import warning reported.']) {
    assert.ok(onboarding(1).includes(line), `onboarding: ${line}`)
  }
  for (const line of ['2 profiles imported.', '2 profiles could not be imported.',
    '2 existing profiles kept because replacement was incomplete.', '2 import warnings reported.']) {
    assert.ok(onboarding(2).includes(line), `onboarding: ${line}`)
  }
  for (const line of ['1 profile imported.', '1 profile could not be imported.',
    '1 existing profile kept because replacement was incomplete.', '1 import warning requires review.']) {
    assert.ok(settings(1).includes(line), `settings: ${line}`)
  }
  for (const line of ['2 profiles imported.', '2 profiles could not be imported.',
    '2 existing profiles kept because replacement was incomplete.', '2 import warnings require review.']) {
    assert.ok(settings(2).includes(line), `settings: ${line}`)
  }
})
