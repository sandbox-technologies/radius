import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'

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
    for (const terminalFocused of [false, true]) {
      test(`main tabs.new ${source}: managed=${managed}, native=${nativeShell}, terminal=${terminalFocused}`, () => {
        const calls: string[] = []
        const window = { id: 7, webContents: {} }
        const run = vm.runInNewContext(executable, {
          focusedBrowserShellWindowForShortcut: () => window,
          // Wrecking ball: Cmd+T in a managed window is a new chat in the
          // current folder, not the omnibox palette (now tabs.new-web).
          browserWindowRuntimes: new Map(managed ? [[7, {
            executeWhenReady: () => assert.fail('tabs.new must not open the omnibox palette'),
            openChatInCurrentFolder: () => {
              calls.push('main-folder-chat')
              return Promise.resolve()
            },
          }]] : []),
          getNativeBrowserShellIdForWebContents: () => nativeShell ? 'shell-7' : null,
          isBrowserTabShortcutTerminalFocused: () => terminalFocused,
          dispatchBrowserShortcut: (id: string, options: { source: string; targetWindow: unknown }) => {
            assert.equal(id, 'tabs.new')
            assert.equal(options.source, source)
            assert.equal(options.targetWindow, window)
            calls.push('renderer-palette-or-terminal')
          },
          createNativeBlankBrowserTab: () => { calls.push('legacy-create'); return { targetTabId: 8 } },
          requestNewTabAddressBarFocus: () => calls.push('legacy-focus'),
          scheduleNativeBlankBrowserTabShortcut: () => calls.push('legacy-warm-create'),
        })
        run({ source })
        assert.deepEqual(calls, managed && !terminalFocused ? ['main-folder-chat'] : nativeShell || terminalFocused
          ? ['renderer-palette-or-terminal']
          : source === 'menu' ? ['legacy-create', 'legacy-focus'] : ['legacy-warm-create'])
      })
    }
  }
}
}
