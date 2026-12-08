import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

test('the managed Clear Tabs callback sends intent, never a renderer-selected target list', async () => {
  const source = readFileSync(new URL('../../src/renderer/features/native-shell/native-browser-shell-application-controller.ts', import.meta.url), 'utf8')
  const ast = ts.createSourceFile('controller.ts', source, ts.ScriptTarget.Latest, true)
  let callback = ''
  function visit(node: ts.Node): void {
    if (ts.isPropertyDeclaration(node) && node.name.getText(ast) === 'handleClearTabs') callback = node.initializer!.getText(ast)
    ts.forEachChild(node, visit)
  }
  visit(ast); assert.ok(callback)
  const commands: unknown[] = []
  const receipt = { acceptedRevision: 10, acceptedLayoutRevision: 11, blockedTabIds: [], results: {} }
  const run = new Function('isMainOwnedWindow', 'getMainWindowClient', 'nativeBrowserShellClearableTabIds',
    ts.transpileModule('return (' + callback + ')', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText
  ).call({ currentRuntimeBinding: () => ({ actions: {
    get tabs() { throw Error('Renderer membership read') },
    closeTabs() { throw Error('Renderer close policy') },
  } }) }, () => true, () => ({ execute: async (command: unknown) => { commands.push(command); return receipt } }),
  () => { throw Error('Renderer target selection') })
  assert.deepEqual(await run(9), { acceptedRevision: 10, acceptedLayoutRevision: 11 })
  assert.deepEqual(commands, [{ type: 'capability', capability: 'tabs', command: 'clear', argument: { expectedRevision: 9 } }])
})
