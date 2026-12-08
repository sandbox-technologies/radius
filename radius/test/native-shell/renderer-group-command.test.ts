import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'

// Run the production command adapter in isolation from the document singleton.
const source = ts.createSourceFile('window-session.ts',
  readFileSync(new URL('../../src/renderer/browser-runtime/window-session.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest, true)
const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'editMainWindowGroup')
assert(declaration)
const executable = ts.transpileModule(declaration.getText(source), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText

test('renderer group adapter sends only semantic intent and its observed native revision', async () => {
  const commands: unknown[] = []
  let revision = 10
  const context = { exports: {}, getMainWindowClient: () => ({
    getSnapshot: () => ({ model: { revision } }),
    execute: async (command: unknown) => { commands.push(command) },
  }) }
  vm.runInNewContext(executable, context)
  const edit = (context.exports as { editMainWindowGroup: (id: string, value: unknown) => Promise<void> }).editMainWindowGroup
  await edit('group', { command: 'set-pinned', pinned: true })
  revision = 11
  await edit('group', { command: 'ungroup' })
  assert.deepEqual(JSON.parse(JSON.stringify(commands)), [
    { type: 'capability', capability: 'tab-groups', command: 'set-pinned', argument: { groupId: 'group', expectedRevision: 10, pinned: true } },
    { type: 'capability', capability: 'tab-groups', command: 'ungroup', argument: { groupId: 'group', expectedRevision: 11 } },
  ])
})

test('a rejected main group command remains rejected; there is no renderer mutation fallback', async () => {
  const failure = Error('Stale native revision')
  const context = { exports: {}, getMainWindowClient: () => ({
    getSnapshot: () => ({ model: { revision: 1 } }),
    execute: async () => { throw failure },
  }) }
  vm.runInNewContext(executable, context)
  const edit = (context.exports as { editMainWindowGroup: (id: string, value: unknown) => Promise<void> }).editMainWindowGroup
  await assert.rejects(edit('group', { command: 'ungroup' }), error => error === failure)
})
