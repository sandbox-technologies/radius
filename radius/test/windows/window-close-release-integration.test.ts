import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { AppQuitPresentation } from '../../src/main/windows/app-quit-presentation'
import { UpdateRestartWindowClose } from '../../src/main/windows/update-restart-window-close'

const source = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8')
const tree = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true)
const names = new Set(['beginAppWindowCloseTransaction', 'armUpdateRestartWindowCloseGuard'])
const declarations = tree.statements.filter(node => ts.isFunctionDeclaration(node) && names.has(node.name?.text ?? ''))
const closer = tree.statements.find(node => ts.isVariableStatement(node)
  && node.declarationList.declarations.some(declaration => declaration.name.getText(tree) === 'updateRestartWindowClose'))!
const code = ts.transpileModule([...declarations, closer].map(node => node.getText(tree)).join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText

function fixture() {
  const requested: number[] = [], quorums: number[][] = [], cancelled: number[] = []
  const windows = [1, 2, 3, 4].map(id => ({ id, visible: id === 1 || id === 4, destroyed: false,
    isDestroyed() { return this.destroyed }, isVisible() { return this.visible }, isMinimized: () => false,
    hide() { this.visible = false }, showInactive() { this.visible = true },
    close() { requested.push(id) },
  }))
  const presentation = new AppQuitPresentation<typeof windows[number]>()
  let cancelledPasses = 0
  const context = vm.createContext({
    BrowserWindow: { getAllWindows: () => windows },
    isProfileSpacePresentationHost: (window: { id: number }) => window.id === 1,
    getWindowContext: () => ({ mode: 'browser' }),
    beginWindowCloseTransaction: (members: Array<{ id: number }>) => {
      quorums.push(members.map(window => window.id))
      const generation = quorums.length
      return () => { cancelled.push(generation) }
    },
    updateRestartWindowCloseGuarded: false, updateRestartCloseGeneration: 0,
    cancelProfileSurfaceClosePasses: () => { cancelledPasses++ },
    appQuitPresentation: presentation, UpdateRestartWindowClose,
  })
  vm.runInContext(code, context)
  return { context, windows, requested, quorums, cancelled, presentation, cancelledPasses: () => cancelledPasses,
    closeAll: () => vm.runInContext('updateRestartWindowClose.closeAll()', context) as Promise<boolean> }
}

test('production restart arms the complete native quorum and asks every backing and ordinary window', async () => {
  const f = fixture(), disarm = f.context.armUpdateRestartWindowCloseGuard()
  assert.deepEqual(f.quorums, [[2, 3, 4]], 'presentation host is not a native voter')
  const pending = f.closeAll()
  assert.deepEqual(f.requested, [4, 3, 2, 1], 'host-only sequencing would deadlock early yes voters')
  disarm()
  assert.equal(await pending, false)
})

test('restart presents an early backing-window prompt on its host and restores visible windows on cancellation', () => {
  const f = fixture(), disarm = f.context.armUpdateRestartWindowCloseGuard()
  assert.equal(f.windows[0].visible, false)
  const finish = f.presentation.presentPrompt(f.windows[0])
  assert.ok(finish, 'same fallback used by javascript-dialogs before the host reaches this Space')
  assert.equal(f.windows[0].visible, true)
  disarm()
  finish(true)
  assert.deepEqual(f.windows.map(window => window.visible), [true, false, false, true])
})

test('a stale update disarm cannot cancel or hide a newer attempt', () => {
  const f = fixture(), oldDisarm = f.context.armUpdateRestartWindowCloseGuard()
  oldDisarm()
  const disarm = f.context.armUpdateRestartWindowCloseGuard()
  const finish = f.presentation.presentPrompt(f.windows[0])!
  oldDisarm()
  assert.equal(f.context.updateRestartWindowCloseGuarded, true)
  assert.equal(f.cancelledPasses(), 1)
  assert.equal(f.windows[0].visible, true)
  disarm(); finish(true)
  assert.equal(f.context.updateRestartWindowCloseGuarded, false)
  assert.equal(f.windows[0].visible, true)
})
