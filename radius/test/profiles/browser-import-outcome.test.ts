import assert from 'node:assert/strict'
import test from 'node:test'

import type { BrowserImportProfileResult, BrowserImportRunResult } from '../../src/shared/profiles/contracts'
import { browserImportOutcomeFromRun, browserImportTelemetryOutcome, countBrowserImportWarnings, settingsImportResultMessage, categorySummaryLines } from '../../src/main/features/settings/import-data/browser-import-outcome'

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
  assert.match(settingsImportResultMessage(outcome).message, /items to review/)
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
  const message = { detail: categorySummaryLines(outcome.categories).join('\n') }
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
  const message = { detail: categorySummaryLines(browserImportOutcomeFromRun(run(first, second), 2).categories).join('\n') }
  assert.match(message.detail, /Tabs: 3 reported imported; total unavailable\./)
  assert.match(message.detail, /Cookies: 0 reported imported; total unavailable; 2 reported affected by warnings; affected total unavailable\./)
})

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
  assert.match(settingsImportResultMessage(outcome).message, /items to review/)
})

test('one real loss among expected notes stays a partial import for Sentry and for the user', () => {
  const account = [...NOTES, LOSS]
  const result = classifiedRun(space('one', account, NOTES), space('two', account, NOTES))
  const outcome = browserImportOutcomeFromRun(result, 2)
  const counts = countBrowserImportWarnings(result)
  assert.deepEqual(counts, { total: 6, expected: 4, loss: 2, unique: 3, uniqueLoss: 1 }, 'one loss repeated by two Spaces')
  assert.equal(browserImportTelemetryOutcome(outcome, counts), 'partial')
  assert.equal(outcome.status, 'partial')
  assert.match(settingsImportResultMessage(outcome).message, /items to review/)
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
