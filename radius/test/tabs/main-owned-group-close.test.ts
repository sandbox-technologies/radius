import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import type { BrowserGroupObservation } from '@inspector/browser-runtime'

const source = readFileSync(new URL('../../src/renderer/browser-runtime/window-session.ts', import.meta.url), 'utf8')
const ast = ts.createSourceFile('session.ts', source, ts.ScriptTarget.Latest, true)
const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'closeMainWindowGroupPeers')
assert.ok(declaration)
const code = ts.transpileModule(declaration.getText(ast).replace('export ', ''), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText + '\nreturn closeMainWindowGroupPeers'

function fixture(groups: BrowserGroupObservation[], reject = false) {
  const commands: unknown[] = []
  const close = new Function('getMainWindowClient', code)(() => ({
    getSnapshot: () => ({ model: { groups } }),
    execute: async (command: unknown) => {
      commands.push(command)
      if (reject) throw Error('Native model changed')
    },
  })) as (id: string, mode: 'other' | 'right' | 'members') => Promise<void>
  return { close, commands }
}

for (const mode of ['other', 'right', 'members'] as const) test(`group ${mode} forwards only a unique native identity, never member lists`, async () => {
  const f = fixture([{ id: 7, collapsed: false, metadataJson: '{"radius":{"group":{"id":"research"}}}' }])
  await f.close('research', mode)
  await f.close('native-7', mode)
  assert.deepEqual(f.commands, Array(2).fill({ type: mode === 'members' ? 'close-group' : mode === 'other' ? 'close-outside-group' : 'close-right-of-group', groupId: 7 }))
})

test('managed group deletion does not read renderer membership, reserve handles or write undo', async () => {
  const text = readFileSync(new URL('../../src/renderer/features/tabs/runtime/renderer-tab-close-service.ts', import.meta.url), 'utf8')
  const file = ts.createSourceFile('close.ts', text, ts.ScriptTarget.Latest, true)
  let body = ''
  function visit(node: ts.Node): void {
    if (ts.isPropertyDeclaration(node) && node.name.getText(file) === 'deleteTabGroup') body = node.initializer!.getText(file)
    ts.forEachChild(node, visit)
  }
  visit(file)
  assert.ok(body)
  const calls: unknown[] = []
  const close = new Function('isMainOwnedWindow', 'closeMainWindowGroupPeers',
    ts.transpileModule('const close = ' + body, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText + '; return close'
  ).call({ binding: { workspaceModel: { getLatest: () => { throw Error('Renderer membership read') } } }, owner: {} },
  () => true, async (...args: unknown[]) => { calls.push(args) })
  await close('research')
  assert.deepEqual(calls, [['research', 'members']])
})

test('missing, ambiguous and malformed group aliases fail without a guessed target or retry', async () => {
  for (const groups of [[], [{ id: 7, collapsed: false, metadataJson: '{' }],
    [7, 8].map(id => ({ id, collapsed: false, metadataJson: '{"radius":{"group":{"id":"research"}}}' }))]) {
    const f = fixture(groups)
    await assert.rejects(f.close('research', 'other'), /uniquely owned/)
    assert.deepEqual(f.commands, [])
  }
  const f = fixture([{ id: 7, collapsed: false }], true)
  await assert.rejects(f.close('native-7', 'right'), /Native model changed/)
  assert.deepEqual(f.commands, [{ type: 'close-right-of-group', groupId: 7 }])
})
