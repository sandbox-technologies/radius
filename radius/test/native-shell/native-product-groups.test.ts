import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import { nativeProductGroups } from '../../src/shared/tabs/native-product-groups'
import { projectAppKitWindow } from '../../src/shared/browser-runtime/appkit-projection'
import { sanitizeNativeBrowserShellState } from '../../src/shared/native-shell/sanitize'

const presentation = { shellId: 'native-groups', profileName: 'Test', accentColor: '#4285f4', dark: false, privateWindow: false }
const model = (): BrowserWindowModel => ({ revision: 7, layoutRevision: 2, ids: [1, 2], activeTabId: 1,
  states: [{ id: 1 }, { id: 2, groupId: 9 }],
  groups: [{ id: 8, index: 0, title: 'Native project', collapsed: false, metadataJson: JSON.stringify({
    radius: { group: { id: 'project', name: 'Stale metadata title', pinned: true, kind: 'project-chat',
      projectId: 'project:%2Fwork', workspaceKind: 'project', managed: true, savedGroupId: 'saved', createdAt: 123,
      emptyGroupOrderIndex: 200 } },
  }) }, { id: 9, index: 1, title: 'Native group', collapsed: true }],
  layout: { slots: [{ id: 'one', root: { kind: 'leaf', id: 'one', tabId: 1 } },
    { id: 'two', root: { kind: 'leaf', id: 'two', tabId: 2 } }], activeSlotId: 'one', focusedCellId: 'one' },
})

test('main and AppKit share native group annotations, identities and leaf positions before React', () => {
  const native = model(), before = structuredClone(native), groups = nativeProductGroups(native)
  const state = projectAppKitWindow(native, presentation, 1)
  assert.equal(groups[0].name, 'Native project')
  assert.equal(groups[0].savedGroupId, 'saved')
  assert.equal(groups[0].createdAt, 123)
  assert.deepEqual(groups.map(group => group.tabIds), [[], [2]])
  assert.deepEqual(state.tabGroups.map(({ id, nativeOrderIndex, kind, projectId, workspaceKind, pinned, managed }) =>
    ({ id, nativeOrderIndex, kind, projectId, workspaceKind, pinned, managed })), [
    { id: 'project', nativeOrderIndex: 0, kind: 'project-chat', projectId: 'project:%2Fwork', workspaceKind: 'project', pinned: false, managed: true },
    { id: 'native-9', nativeOrderIndex: 1, kind: undefined, projectId: undefined, workspaceKind: undefined, pinned: false, managed: false },
  ])
  assert.equal(sanitizeNativeBrowserShellState(state).tabGroups[0].nativeOrderIndex, 0)
  assert.deepEqual(native, before)
})

test('stale UI metadata cannot override durable groups; only same-title transient naming projects', () => {
  const native = model(), initial = projectAppKitWindow(native, presentation, 1)
  const stale = { ...initial, tabGroups: initial.tabGroups.map(group => ({ ...group, name: 'stale', pinned: false,
    managed: false, projectId: '/wrong', kind: 'agent', nativeOrderIndex: 99, emptyGroupOrderIndex: 99,
    nameLoading: true, nameGeneration: 4 })) }
  const state = projectAppKitWindow(native, presentation, 2, stale)
  assert.deepEqual(state.tabGroups, initial.tabGroups)
  stale.tabGroups[0].name = 'Native project'
  const transient = projectAppKitWindow(native, presentation, 3, stale).tabGroups[0]
  assert.equal(transient.nameLoading, true); assert.equal(transient.nameGeneration, 4)
  assert.equal(transient.nativeOrderIndex, 0); assert.equal(transient.emptyGroupOrderIndex, undefined)
})

test('malformed optional annotations cannot remove or rename the native identity', () => {
  for (const metadataJson of ['{', 'null', '[]', '{"radius":{"group":{"id":"","createdAt":"bad"}}}']) {
    const native = model(); native.groups[0].metadataJson = metadataJson
    const group = nativeProductGroups(native)[0]
    assert.equal(group.id, 'native-8'); assert.equal(group.name, 'Native project'); assert.equal(group.nativeOrderIndex, 0)
  }
  const native = model(); native.groups[0].metadataJson = '{'
  assert.throws(() => nativeProductGroups(native, { rejectMalformedMetadata: true }), SyntaxError,
    'main policy must reject unreadable metadata instead of clearing protection')
})
