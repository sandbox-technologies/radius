import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { parseContextMenuResponse } from '../../src/main/features/native-shell/native-context-menu-response'
import { buildTabContextMenuModel, tabContextMenuResponseForItem } from '../../src/main/features/tabs/tab-context-menu-model'
import * as contracts from '../../src/shared/tabs/tab-context-menu'

const require = createRequire(import.meta.url)
const source = readFileSync(new URL('../../src/main/features/tabs/tab-context-menu.ts', import.meta.url), 'utf8')
const executable = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText

function setup(reply: string | null) {
  let handler: (event: unknown, request: contracts.TabContextMenuShowRequest) => Promise<contracts.TabContextMenuShowResponse>
  const sourceWindow = { isDestroyed: () => false, getBounds: () => ({ x: 20, y: 30 }) }
  const requests: unknown[] = []
  const native = {
    isContextMenuAvailable: () => true,
    showContextMenu: (shellId: string, request: unknown) => {
      assert.equal(shellId, 'owned-shell')
      requests.push(request)
      return parseContextMenuResponse(reply)
    },
  }
  const exports: { registerTabContextMenuHandlers?: () => void } = {}
  vm.runInNewContext(executable, { exports, process, Buffer, console,
    require: (name: string) => {
      if (name === 'electron') return {
        BrowserWindow: { fromWebContents: () => sourceWindow },
        ipcMain: { handle: (channel: string, callback: typeof handler) => {
          assert.equal(channel, contracts.TAB_CONTEXT_MENU_SHOW_CHANNEL); handler = callback
        } },
        Menu: { buildFromTemplate: () => { throw Error('Must not open a second menu after native dismissal') } },
      }
      if (name === '@main/features/native-shell/native-browser-shell-bridge') return { getNativeBrowserShellBridge: () => native }
      if (name === '@main/features/native-shell/native-browser-shell') return { getNativeBrowserShellIdForWebContents: () => 'owned-shell' }
      if (name === '@main/lib/native-appearance') return { getNativeAppearanceForWindow: () => 'light' }
      if (name === '@main/lib/keybindings/keybindings-store') return { getEffectiveShortcutEntries: () => [] }
      if (name === '@main/features/tabs/tab-context-menu-model') return { buildTabContextMenuModel, tabContextMenuResponseForItem }
      if (name === '@shared/tabs/tab-context-menu') return contracts
      return require(name)
    },
  })
  exports.registerTabContextMenuHandlers!()
  return { requests, show: () => handler!({ sender: {} }, {
    sectionId: 'owned-project', sectionTitle: 'Owned Project', sectionCollapsed: false,
    canCreateWorktree: true, canCloseProjectSection: true, presentationTarget: 'native-shell-section',
    nativeAnchorPoint: { x: 250, y: 100 }, screenX: 0, screenY: 0,
  }) }
}

test('project menu IPC resolves both native dismissal encodings without throwing or reopening', async () => {
  for (const reply of ['{}', '{"action":null}']) {
    const runtime = setup(reply)
    assert.deepEqual(await runtime.show(), { action: null })
    assert.equal(runtime.requests.length, 1)
  }
})

test('project menu IPC preserves Settings selection and still reports genuine presentation failure', async () => {
  assert.deepEqual(await setup('{"action":"open-project-settings"}').show(), { action: 'open-project-settings' })
  await assert.rejects(setup(null).show(), /native project settings menu could not be opened/)
})
