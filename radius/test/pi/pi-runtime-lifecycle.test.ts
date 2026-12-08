import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { activePiRuns, hasActivePiRuns } from '../../src/main/lib/pi/pi-run-state'

test('Pi lifecycle observations and reset are cold; only explicit prewarm imports the runner', async () => {
  const effects: string[] = []
  const source = readFileSync(new URL('../../src/main/lib/pi/pi-runtime-lifecycle.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText
  const exports: { hasActivePiRuns?: () => boolean; resetIdlePiSessions?: () => void;
    stopPiPrewarming?: () => void; prewarmPi?: (value: string) => Promise<string> } = {}
  vm.runInNewContext(code, { exports, require: (name: string) => {
    if (name.endsWith('provided-tab-context')) return { forgetProvidedTabContext: () => effects.push('forget-context') }
    if (name.endsWith('agent-host-manager')) return { radiusAgentHostManager: { resetIdlePiSessions: () => effects.push('reset-host') } }
    if (name === './pi-run-state') return { hasActivePiRuns }
    if (name === './pi-runner') { effects.push('load-runner'); return { prewarmPi: async (value: string) => value } }
    throw Error('Unexpected dependency ' + name)
  } })
  assert.equal(exports.hasActivePiRuns?.(), false)
  activePiRuns.set('test', { run: { requestId: 'test', aborted: false } })
  try { assert.equal(exports.hasActivePiRuns?.(), true) } finally { activePiRuns.delete('test') }
  assert.deepEqual(effects, [])
  exports.resetIdlePiSessions?.()
  assert.deepEqual(effects, ['reset-host', 'forget-context'])
  assert.equal(await exports.prewarmPi?.('test-request'), 'test-request')
  assert.deepEqual(effects, ['reset-host', 'forget-context', 'load-runner'])
  const obsolete = exports.prewarmPi?.('obsolete-request')
  exports.resetIdlePiSessions?.()
  assert.ok(obsolete)
  await assert.rejects(obsolete, /context changed/)
  assert.equal(await exports.prewarmPi?.('current-request'), 'current-request')
  const quitting = exports.prewarmPi?.('quitting-request')
  exports.stopPiPrewarming?.()
  assert.ok(quitting)
  await assert.rejects(quitting, /context changed/)
  const stopped = exports.prewarmPi?.('stopped-request')
  assert.ok(stopped)
  await assert.rejects(stopped, /stopped/)
})
