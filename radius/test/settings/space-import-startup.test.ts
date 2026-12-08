import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { acknowledgeSpaceImportRecovery, spaceImportRecoveryMessage } from '../../src/main/features/settings/import-data/space-import-startup'

test('clean or conclusively recovered imports do not block startup', async () => {
  for (const results of [[], [{ operationId: 'one', state: 'committed' as const }], [{ operationId: 'one', state: 'rolled-back' as const }]]) {
    assert.equal(await acknowledgeSpaceImportRecovery({ recover: () => results, acknowledge: async () => { throw new Error('Unexpected prompt') } }), true)
  }
})

test('uncertain recovery requires a decision; continuing does not replay or finalize it', async () => {
  let calls = 0
  let decide!: (continueWithSavedData: boolean) => void
  let resolved = false
  const result = acknowledgeSpaceImportRecovery({
    recover() { calls++; return [{ operationId: 'opaque', state: 'needs-attention', reason: 'native-uncertain' }] },
    acknowledge: async issue => {
      assert.deepEqual(issue, { reason: 'recovery-needs-attention', pendingCount: 1 })
      return new Promise<boolean>(resolve => { decide = resolve })
    },
  }).then(value => { resolved = true; return value })
  await new Promise(setImmediate)
  assert.equal(resolved, false)
  decide(true)
  assert.equal(await result, true)
  assert.equal(calls, 1)
})

test('corrupt journals and refusal cannot silently restore; errors stay redacted', async () => {
  const canRestore = await acknowledgeSpaceImportRecovery({
    recover: () => { throw new Error('/private/source sensitive-user@example.test') },
    acknowledge: async issue => {
      assert.deepEqual(issue, { reason: 'journal-unreadable' })
      const copy = JSON.stringify(spaceImportRecoveryMessage(issue))
      assert.doesNotMatch(copy, /private\/source|sensitive-user/)
      assert.match(copy, /does not mark the import complete/)
      return false
    },
  })
  assert.equal(canRestore, false)
})

test('startup reconciles before restore, background imports, extension and menu publication routes', () => {
  const main = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8')
  const startup = main.slice(main.indexOf("app.whenReady().then(async () => {"))
  const recovery = startup.indexOf('await acknowledgeSpaceImportRecovery(')
  const restore = startup.indexOf('await restoreStartupNuxOrInitialBrowserWindows(')
  assert.ok(recovery >= 0 && restore > recovery)
  assert.match(startup.slice(recovery, restore), /if \(!continueAfterImportRecovery\)[\s\S]*app\.quit\(\)[\s\S]*return/)
  for (const route of ['registerExtensionWindowCreateHandlers()',
    'loadRadiusCoreExtensionForProfiles(', 'loadPersistedExtensionsForAllProfiles()',
    'loadStartupExtensionsForProfiles(', 'refreshApplicationMenu()']) {
    assert.ok(startup.indexOf(route) > recovery, `${route} must remain behind import recovery`)
  }
  // Imports now start from the usable native window callback, not directly
  // from the app-ready body. Function declaration order is not execution order.
  const runtime = main.slice(main.indexOf('function startBrowserWindowRuntime('), main.indexOf('function sendOpenUrlInTab('))
  assert.match(runtime, /ready: \(\) => \{[\s\S]*nativeReady\(\)[\s\S]*if \(!historyImportsStarted\)[\s\S]*setImmediate\([\s\S]*import\('\.\/features\/settings\/import-data\/history-runtime'\)[\s\S]*module\.startHistoryImports\(\)/)
  assert.equal(main.match(/module\.startHistoryImports\(\)/g)?.length, 1)
  const refusal = startup.slice(startup.indexOf('if (!continueAfterImportRecovery)'), startup.indexOf('initializeContentBlockingForSkippedOnboarding('))
  assert.doesNotMatch(refusal, /completeStartupTabRestore/,
    'Early refusal cannot invoke the not-yet-initialized later restore barrier')
})
