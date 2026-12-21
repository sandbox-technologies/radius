import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import { newChatTabCommand } from '../../src/main/browser-runtime/tab-creation-policy'

// Execute the registered production handler, not a separately reimplemented
// routing policy. The rest of main.ts needs Electron and is not a Node fixture.
const source = ts.createSourceFile(
  'main.ts', readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest, true,
)
let handler: ts.ArrowFunction | undefined
function visit(node: ts.Node) {
  if (ts.isCallExpression(node) && node.expression.getText(source) === 'registerBrowserShortcuts') {
    const registration = node.arguments[0] as ts.ObjectLiteralExpression
    const main = registration.properties.find(p => p.name?.getText(source) === 'mainHandlers') as ts.PropertyAssignment
    const entry = (main.initializer as ts.ObjectLiteralExpression).properties.find(
      p => p.name?.getText(source) === "'tabs.new'",
    ) as ts.PropertyAssignment
    handler = entry.initializer as ts.ArrowFunction
  }
  ts.forEachChild(node, visit)
}
visit(source)
assert(handler, 'Production tabs.new registration is missing')
const executable = ts.transpileModule('(' + handler.getText(source) + ')', {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText

for (const managed of [false, true]) {
  for (const source of ['keyboard', 'menu'] as const) {
    for (const nativeShell of [false, true]) {
      for (const groupId of [0, 12]) {
        test(`main tabs.new ${source}: managed=${managed}, native=${nativeShell}, group=${groupId}`, () => {
          const calls: string[] = []
          const active = { id: 1, active: true, groupId }
          const window = { id: 7, webContents: {}, getBrowserTabs: () => [active] }
          const runtime = {
            session: { synchronize: () => ({ model: { activeTabId: 1, states: [active] } }) },
            executeWhenReady: async (command: { capability: string }) => { calls.push(command.capability) },
          }
          const run = vm.runInNewContext(executable, {
            focusedBrowserShellWindowForShortcut: () => window,
            browserWindowRuntimes: new Map(managed ? [[7, runtime]] : []),
            newChatTabCommand,
            getNativeBrowserShellIdForWebContents: () => nativeShell ? 'shell-7' : null,
            dispatchBrowserShortcut: (id: string, options: { source: string; targetWindow: unknown }) => {
              assert.equal(id, 'tabs.new')
              assert.equal(options.source, source)
              assert.equal(options.targetWindow, window)
              calls.push('renderer-create')
            },
            createNativeBlankBrowserTab: () => calls.push('legacy-create'),
            scheduleNativeBlankBrowserTabShortcut: () => calls.push('legacy-warm-create'),
          })
          run({ source })
          const managedCommand = groupId ? 'group-creation' : 'tab-creation'
          const legacyCommand = source === 'menu' ? 'legacy-create' : 'legacy-warm-create'
          assert.deepEqual(calls, [managed ? managedCommand : nativeShell || groupId ? 'renderer-create' : legacyCommand])
        })
      }
    }
  }
}
