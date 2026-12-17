import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

test('reset clears local tab context and resets idle sessions in radiusd without importing providers', () => {
  const effects: string[] = []
  const source = readFileSync(new URL('../../src/main/lib/pi/pi-runtime-lifecycle.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText
  const exports: { resetIdlePiSessions?: () => void } = {}
  vm.runInNewContext(code, { exports, require: (name: string) => {
    if (name.endsWith('provided-tab-context')) return { forgetProvidedTabContext: () => effects.push('forget-context') }
    if (name.endsWith('radiusd/desktop')) return { call: async (method: string) => effects.push(method) }
    throw Error('Unexpected dependency ' + name)
  } })
  assert.deepEqual(effects, [])
  exports.resetIdlePiSessions?.()
  assert.deepEqual(effects, ['forget-context', 'resetIdlePiSessions'])
})
