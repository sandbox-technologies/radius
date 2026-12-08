import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../../src/renderer/features/tabs/hooks/use-contentview-runtime.ts', import.meta.url), 'utf8')
const ast = ts.createSourceFile('runtime.ts', source, ts.ScriptTarget.Latest, true)
let body = ''
function visit(node: ts.Node): void {
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'loadAddress'
    && node.initializer && ts.isCallExpression(node.initializer)) body = node.initializer.arguments[0].getText(ast)
  ts.forEachChild(node, visit)
}
visit(ast)
assert(body)

function fixture({ result = 42 as number | null, reject = false } = {}) {
  const commands: unknown[] = []
  const forbidden = () => { throw Error('Managed navigation reached renderer mutation/focus') }
  const dependencies = {
    isMainOwnedWindow: () => true,
    resolveTargetUrl: (raw: string, fallback: string) => raw.trim() || fallback,
    initialUrl: 'radius://newtab',
    resolveInternalPageAlias: (url: string) => url,
    withCurrentNewtabPresentation: (url: string) => url,
    currentNewtabPresentationSeedRef: { current: null },
    toUserFacingInternalPageUrl: (url: string) => url,
    loadMainWindowAddress: async (...args: unknown[]) => { commands.push(args); if (reject) throw Error('Native rejected'); return result },
    getTargetWebContents: forbidden, requestBrowserFocus: forbidden, clearAutoLastTabReplacement: forbidden,
    browserPresentation: { publish: forbidden }, scheduleActiveContentViewFocus: forbidden,
  }
  const code = ts.transpileModule('const load = ' + body, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const load = new Function(...Object.keys(dependencies), code + '; return load')(...Object.values(dependencies)) as
    (url: string, options?: unknown) => Promise<string | null>
  return { commands, load }
}

test('the actual managed load callback dispatches before any guest lookup or renderer prediction', async () => {
  const f = fixture()
  const options = { tabId: 42, navigationMode: 'replace', focus: 'preserve' }
  assert.equal(await f.load('https://example.test/', options), 'https://example.test/')
  assert.deepEqual(f.commands, [['https://example.test/', options]])
  assert.equal(await f.load(''), 'radius://newtab')
})

test('an empty native window and a rejected replacement cause no local repair or push retry', async () => {
  assert.equal(await fixture({ result: null }).load('https://example.test/'), null)
  const f = fixture({ reject: true })
  await assert.rejects(f.load('https://example.test/', { navigationMode: 'replace' }), /Native rejected/)
  assert.equal(f.commands.length, 1)
})
