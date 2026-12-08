import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

const source = ts.createSourceFile('main.ts', readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
let harness: ts.FunctionDeclaration | undefined, wizard: ts.ArrowFunction | undefined
const visit = (node: ts.Node) => {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'runHarnessChromeCookieSeedIfRequested') harness = node
  if (ts.isPropertyAssignment(node) && node.name.getText(source) === 'runWizard'
    && ts.isArrowFunction(node.initializer) && node.initializer.getText(source).includes('appQuitRequested')) wizard = node.initializer
  ts.forEachChild(node, visit)
}
visit(source)
assert(harness && wizard)
const executable = (source: string) => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const harnessCode = executable(harness.getText(source))
const wizardCode = executable('const run = ' + wizard.getText(source)) + '\nrun'

test('speculative import discovery belongs to explicit onboarding/replay, not ordinary app readiness', () => {
  const owners: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'nativeNuxBrowserImportDiscovery.prewarm') {
      let owner: ts.Node | undefined = node.parent
      while (owner && !ts.isFunctionDeclaration(owner)) owner = owner.parent
      owners.push(owner && ts.isFunctionDeclaration(owner) ? owner.name?.text ?? '' : '')
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.deepEqual(owners.sort(), ['playStartupNativeNux', 'replayNuxFromDevMenu'])
})

test('ordinary startup cannot load credential import helpers or seed a profile', async () => {
  for (const env of [{}, { INSPECTOR_AGENT_HARNESS: '1' }, { INSPECTOR_HARNESS_IMPORT_CHROME_PROFILE: '/isolated' },
    { INSPECTOR_AGENT_HARNESS: '0', INSPECTOR_HARNESS_IMPORT_CHROME_PROFILE: '/isolated' }]) {
    const forbidden = () => assert.fail('normal boot evaluated cookie import')
    const context = vm.createContext({ process: { env }, require: forbidden, ensureDefaultProfile: forbidden,
      app: { getPath: forbidden }, writeFileSync: forbidden })
    vm.runInContext(harnessCode, context)
    assert.equal(await vm.runInContext('runHarnessChromeCookieSeedIfRequested()', context), false)
  }
})

test('explicit harness seed still uses its exact requested source and retains its result sentinel', async () => {
  const imports: unknown[] = [], writes: Array<{ path: string; result: unknown }> = [], loaded: string[] = []
  const profile = { id: 'isolated', partition: 'persist:isolated' }
  const context = vm.createContext({ join, process: { env: { INSPECTOR_AGENT_HARNESS: '1', INSPECTOR_HARNESS_IMPORT_CHROME_PROFILE: '/isolated/source' } },
    app: { getPath: () => '/isolated/destination' }, profileRegistry: {}, ensureDefaultProfile: () => profile, startupDebug() {},
    writeFileSync: (path: string, value: string) => writes.push({ path, result: JSON.parse(value) }),
    require: (path: string) => {
      loaded.push(path)
      if (path.endsWith('/browser-secret-import')) return { importCookiesToProfile: async (input: unknown) => {
        imports.push(input); return { importedCount: 3, skippedCount: 1, warnings: [] }
      } }
      if (path.endsWith('/browser-import-discovery')) return { getChromiumCookiePathForProfile: (path: string) => path + '/Cookies' }
      throw Error('Unexpected import')
    },
  })
  vm.runInContext(harnessCode, context)
  assert.equal(await vm.runInContext('runHarnessChromeCookieSeedIfRequested()', context), true)
  assert.equal(loaded.length, 2)
  assert.deepEqual(JSON.parse(JSON.stringify(imports)), [{ sourceBrowser: 'chrome', sourceProfilePath: '/isolated/source', cookieDbPath: '/isolated/source/Cookies', profile }])
  assert.deepEqual(writes, [{ path: '/isolated/destination/.harness-chrome-import.json', result: { ok: true,
    profileId: 'isolated', partition: 'persist:isolated', importedCount: 3, skippedCount: 1, warnings: [] } }])
})

for (const cancel of ['none', 'closed', 'quit'] as const) test(`settings import demand preserves its coordinator lifetime: ${cancel}`, async () => {
  let calls = 0, current = true
  const options = { presentationMode: 'nux', isCurrent: () => current }
  const context = vm.createContext({ appQuitRequested: false, devForceChromeImportAccess: true, require: () => ({
    runBrowserImportWizardWithOutcome: (value: { forceChromeAccess: boolean; isCurrent: () => boolean }) => {
      calls++; assert.equal(value.forceChromeAccess, true); assert.equal(value.isCurrent, options.isCurrent); return 'result'
    },
  }) })
  const run = vm.runInContext(wizardCode, context) as (options: unknown) => Promise<unknown>
  const request = run(options)
  if (cancel === 'closed') current = false
  if (cancel === 'quit') context.appQuitRequested = true
  if (cancel === 'none') assert.equal(await request, 'result')
  else await assert.rejects(request, /no longer active/)
  assert.equal(calls, cancel === 'none' ? 1 : 0)
})
