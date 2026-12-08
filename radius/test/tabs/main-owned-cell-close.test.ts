import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../../src/renderer/browser-runtime/window-session.ts', import.meta.url), 'utf8')
const ast = ts.createSourceFile('session.ts', source, ts.ScriptTarget.Latest, true)
const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'closeMainWindowCell')
assert.ok(declaration)
const code = ts.transpileModule(declaration.getText(ast).replace('export ', ''), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText + '\nreturn closeMainWindowCell'

function fixture(result: unknown) {
  const commands: unknown[] = []
  const close = new Function('getMainWindowClient', code)(() => ({
    execute: async (command: unknown) => { commands.push(command); return result },
  })) as (tabId: number, cellId: string) => Promise<{ closed: boolean; reason?: string }>
  return { close, commands }
}

for (const closed of [false, true]) test(`managed cell close returns native acceptance only (closed=${closed})`, async () => {
  const f = fixture({ closedTabIds: closed ? [7] : [], blockedTabIds: closed ? [] : [7],
    results: { 7: { closed, reason: 'native-reason', history: 'must not cross' } } })
  assert.deepEqual(await f.close(7, 'pane'), { closed, reason: 'native-reason' })
  assert.deepEqual(f.commands, [{ type: 'close-cell', tabId: 7, cellId: 'pane' }])
})

test('managed cell close never invents success from a missing or contradictory receipt', async () => {
  for (const result of [null, {}, { results: { 7: { closed: true } } },
    { results: { 7: { closed: true } }, closedTabIds: [], blockedTabIds: [7] }]) {
    const f = fixture(result)
    await assert.rejects(f.close(7, 'pane'), /Invalid main split-cell/)
    assert.equal(f.commands.length, 1)
  }
})

test('the split service sends only the shown cell/tab identity to main, with no native reread or renderer close', async () => {
  const text = readFileSync(new URL('../../src/renderer/features/tabs/runtime/renderer-tab-split-service.ts', import.meta.url), 'utf8')
  const file = ts.createSourceFile('split.ts', text, ts.ScriptTarget.Latest, true)
  let body = ''
  function visit(node: ts.Node): void {
    if (ts.isPropertyDeclaration(node) && node.name.getText(file) === 'requestCloseSplitCell') body = node.initializer!.getText(file)
    ts.forEachChild(node, visit)
  }
  visit(file)
  assert.ok(body)
  const calls: unknown[] = []
  const execute = new Function('isMainOwnedWindow', 'closeMainWindowCell', 'findSlotContainingCell', 'findLeaf',
    ts.transpileModule('const close = ' + body, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText + '; return close'
  ).call({ binding: {
    workspaceModel: { getLatest: () => ({ splits: {} }) },
    readNativeSnapshot: () => { throw Error('Renderer native reread') },
    closeTab: () => { throw Error('Renderer close') },
  } }, () => true, async (id: number, cell: string) => { calls.push([id, cell]); return { closed: false } },
  () => ({ root: {} }), () => ({ tabId: 7 }))
  assert.deepEqual(await execute('pane'), { closed: false })
  assert.deepEqual(calls, [[7, 'pane']])
})
