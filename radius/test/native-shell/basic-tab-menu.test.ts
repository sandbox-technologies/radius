import assert from 'node:assert/strict'
import test from 'node:test'
import { basicGroupMenu, basicTabCommand, basicTabMenu } from '../../src/main/browser-runtime/basic-tab-menu'
import { projectAppKitWindow } from '../../src/shared/browser-runtime/appkit-projection'
import type { NativeBrowserShellIntent } from '../../src/shared/native-shell/contracts'

test('basic menus derive state from the native projection, not the context-click payload', () => {
  const state = projectAppKitWindow({ revision: 9, layoutRevision: 1, ids: [42], activeTabId: 42,
    states: [{ id: 42, pinned: true, muted: true }], groups: [],
    layout: { slots: [], activeSlotId: null, focusedCellId: null } },
  { shellId: 'main', profileName: 'Test', accentColor: '#000000', dark: true, privateWindow: true }, 1)
  const intent = { action: 'open-tab-context-menu', tabId: 42, point: { x: 12, y: 34 } } as Extract<NativeBrowserShellIntent, { action: 'open-tab-context-menu' }>
  const request = basicTabMenu(state, intent)
  assert.equal(request.appearance, 'dark')
  assert.deepEqual(request.nativeAnchorPoint, intent.point)
  assert.equal(request.tabId, 42)
  assert.deepEqual(request.items.flatMap(item => item.kind === 'action' ? [item.action] : []),
    ['reload-tab', 'duplicate-tab', 'rename-tab', 'new-group-with-tab', 'unpin-tab', 'unmute-tab', 'close-tab', 'close-other-tabs', 'close-tabs-to-right'])
  const createGroup = request.items.find(item => item.kind === 'action' && item.action === 'new-group-with-tab')
  assert.ok(createGroup?.kind === 'action')
  assert.equal(createGroup.enabled, false)
  assert.deepEqual(basicTabCommand(42, 'close-others'), { type: 'close-other', tabId: 42 })
  assert.deepEqual(basicTabCommand(42, 'close-to-right'), { type: 'close-right', tabId: 42 })
  assert.throws(() => basicTabMenu(state, { ...intent, tabId: 99 }), /no longer owned/)
  assert.equal(basicTabCommand(42, 'app-owned-unknown'), null)
  state.tabs[0].url = 'radius://chat/?id=conversation'
  assert.equal(basicTabMenu(state, intent).items.some(item => item.kind === 'action' && item.action === 'rename-tab'), false,
    'conversation naming remains an application capability, not a page title override')
})

test('a native tab menu cannot offer regrouping an agent-managed tab', () => {
  const state = projectAppKitWindow({ revision: 1, layoutRevision: 1, ids: [1], activeTabId: 1,
    states: [{ id: 1, groupId: 9 }],
    groups: [{ id: 9, collapsed: false, metadataJson: JSON.stringify({ radius: { group: { id: 'managed', managed: true } } }) }],
    layout: { slots: [], activeSlotId: null, focusedCellId: null } },
  { shellId: 'main', profileName: 'Test', accentColor: '#000000', dark: false, privateWindow: false }, 1)
  const menu = basicTabMenu(state, { action: 'open-tab-context-menu', tabId: 1, point: { x: 1, y: 2 } } as Extract<NativeBrowserShellIntent, { action: 'open-tab-context-menu' }>)
  const create = menu.items.find(item => item.kind === 'action' && item.action === 'new-group-with-tab')
  assert.ok(create?.kind === 'action')
  assert.equal(create.enabled, false)
})

test('native group metadata protects managed groups even with stale renderer presentation', () => {
  for (const managed of [false, true]) {
    const model = { revision: 1, layoutRevision: 1, ids: [], activeTabId: null, states: [],
      groups: [{ id: 9, collapsed: false, metadataJson: JSON.stringify({ radius: { group: { id: 'research', managed } } }) }],
      layout: { slots: [], activeSlotId: null, focusedCellId: null } }
    const presentation = { shellId: 'main', profileName: 'Test', accentColor: '#000000', dark: false, privateWindow: false }
    const initial = projectAppKitWindow(model, presentation, 1)
    const supplemental = { ...initial, tabGroups: initial.tabGroups.map(group => ({ ...group, managed: !managed })) }
    const state = projectAppKitWindow(model, presentation, 2, supplemental)
    assert.equal(state.tabGroups[0].managed, managed)
    const intent = { action: 'open-group-context-menu', groupId: 'research', point: { x: 1, y: 2 } } as Extract<NativeBrowserShellIntent, { action: 'open-group-context-menu' }>
    const menu = basicGroupMenu(state, intent)
    const deletion = menu.items.find(item => item.kind === 'action' && item.action === 'delete-group')
    assert.equal(deletion?.kind, 'action')
    assert.ok(deletion?.kind === 'action')
    assert.equal(deletion.enabled, !managed)
  }
})
