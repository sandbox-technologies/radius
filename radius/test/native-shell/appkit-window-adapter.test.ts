import assert from 'node:assert/strict'
import test from 'node:test'
import { observedTabState } from './fixtures/observed-tab-state'
import { AppKitWindowAdapter } from '../../src/renderer/browser-runtime/appkit-window-adapter'
import type { NativeWindowSession } from '../../src/renderer/browser-runtime/native-window-session'
import type { NativeBrowserShellSessionBinding } from '../../src/renderer/features/native-shell/native-browser-shell-session'
import { NativeTabActivationRouter } from '../../src/main/features/native-shell/native-tab-activation-router'
import { NATIVE_BROWSER_SHELL_PROTOCOL_VERSION, type NativeBrowserShellIntent, type NativeBrowserShellCommandResult } from '../../src/shared/native-shell/contracts'

function setup() {
  const snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot = {
    revision: 9, layoutRevision: 3, membershipComplete: true, ids: [12, 7], activeTabId: 7,
    states: [observedTabState({ id: 12, title: 'Background', pinned: true }), observedTabState({ id: 7, title: 'Selected', groupId: 2 })],
    handles: [], groups: [{ id: 2, groupId: 2, windowId: 1, collapsed: false, color: 'blue', title: 'Native group', shared: false }],
    layout: { activeSlotId: 'selected', focusedCellId: 'cell7', slots: [
      { id: 'pinned', root: { kind: 'leaf', id: 'cell12', tabId: 12 } },
      { id: 'selected', root: { kind: 'leaf', id: 'cell7', tabId: 7 } },
    ] },
    validation: { valid: true, issues: [] },
  }
  let listener: ((value: typeof snapshot) => void) | null = null
  let stops = 0
  let detached = 0
  const bindings: NativeBrowserShellSessionBinding[] = []
  const commands: unknown[] = []
  const runtime = {
    getNativeSnapshot: () => snapshot,
    getSnapshot: () => ({ native: { revision: 9, layoutRevision: 3 } }),
    subscribeNativeSnapshots(callback: (value: typeof snapshot) => void) {
      listener = callback; callback(snapshot)
      return () => { detached++; listener = null }
    },
    activateTab: async (id: number) => { commands.push(['activate', id]) },
    openTab: async (options: unknown) => { commands.push(['open', options]) },
    closeTabs: async (ids: number[]) => { commands.push(['close', ids]); return { closedTabIds: ids } },
  } as unknown as NativeWindowSession
  const adapter = new AppKitWindowAdapter(runtime, {
    update: binding => bindings.push(binding), stop: () => { stops++ }, flush: async () => true,
  }, { shellId: 'test', profileName: 'Test', accentColor: '#2563eb', dark: false, privateWindow: false,
    newTabOptions: { url: 'about:blank', partition: 'persist:test' } }, () => {})
  return { adapter, snapshot, bindings, commands, stops: () => stops, detached: () => detached,
    emit: () => listener?.(snapshot),
  }
}

function intent(action: 'activate-tab' | 'close-tab', commandId = action): NativeBrowserShellIntent {
  return { protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION, shellId: 'test', commandId, sourceRevision: 1,
    sourceNativeRevision: 9, sourceNativeLayoutRevision: 3, action, tabId: 7 }
}

test('AppKit boot projects native ordering, groups, focus and layout without repairing them', () => {
  const f = setup(); f.adapter.start()
  const state = f.bindings[0].state
  assert.deepEqual(state.tabs.map(tab => tab.tabId), [12, 7])
  assert.equal(state.activeTabId, 7)
  assert.equal(state.tabs[0].pinned, true)
  assert.deepEqual(state.tabGroups[0].tabIds, [7])
  assert.equal(state.singlePaneLayout.targetWebContentsId, 7)
  assert.equal(state.splitLayout, f.snapshot.layout)
  assert.equal(state.downloadsPresentation.visible, false)
})

test('AppKit adapter commands use the session and detach does not hide the handed-off window', async () => {
  const f = setup(); f.adapter.start()
  assert.equal((await f.bindings[0].onIntent(intent('activate-tab'))).status, 'accepted')
  assert.equal((await f.bindings[0].onIntent(intent('close-tab'))).status, 'accepted')
  assert.deepEqual(f.commands, [['activate', 7], ['close', [7]]])
  f.adapter.detach(); f.emit(); f.adapter.dispose()
  assert.equal(f.detached(), 1)
  assert.equal(f.stops(), 0)
  assert.equal(f.bindings.length, 1)
  assert.equal((await f.bindings[0].onIntent(intent('activate-tab'))).status, 'rejected')
})

test('main native activation fences identity/revision and deduplicates without a renderer callback', () => {
  const f = setup(); f.adapter.start()
  const state = f.bindings[0].state
  const activated: number[] = []
  const replies: NativeBrowserShellCommandResult[] = []
  const router = new NativeTabActivationRouter({ current: () => state,
    activate: id => { activated.push(id); return true }, acknowledge: value => replies.push(value) })
  const command = { ...intent('activate-tab'), protocolVersion: state.protocolVersion } as Extract<NativeBrowserShellIntent, { action: 'activate-tab' | 'close-tab' }>
  router.dispatch(command); router.dispatch(command)
  router.dispatch({ ...command, commandId: 'future', sourceNativeRevision: 10 })
  router.dispatch({ ...command, commandId: 'foreign-tab', tabId: 99 })
  router.dispatch({ ...command, commandId: 'foreign-shell', shellId: 'other' })
  assert.deepEqual(activated, [7])
  assert.deepEqual(replies.map(reply => reply.status), ['accepted', 'rejected', 'rejected'])
})

test('AppKit Stop cancels loading while Reload refreshes an idle page', async () => {
  const f = setup(); const calls: string[] = []
  f.snapshot.handles = [{ id: 7, stop: () => calls.push('stop'), reload: () => calls.push('reload') } as unknown as ElectronWebContents]
  f.adapter.start()
  const reload = { ...intent('activate-tab'), action: 'reload-active-tab' } as NativeBrowserShellIntent
  await f.bindings[0].onIntent(reload)
  f.snapshot.states[1].loading = true
  await f.bindings[0].onIntent(reload)
  assert.deepEqual(calls, ['reload', 'stop'])
})
