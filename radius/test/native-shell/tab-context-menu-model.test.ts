import assert from 'node:assert/strict'
import test from 'node:test'
import { getDefaultShortcutAccelerator } from '../../src/shared/shortcuts/contracts.ts'

import {
  buildTabContextMenuModel,
  tabContextMenuResponseForItem,
} from '../../src/main/features/tabs/tab-context-menu-model.ts'

test('tab context menu model preserves legacy ordering, capabilities, and targets', () => {
  const model = buildTabContextMenuModel({
    tabId: 7,
    tabPinned: false,
    tabMuted: true,
    tabBookmarkable: true,
    canRenameTab: true,
    canPinTab: true,
    groupId: 'current',
    groups: [
      { id: 'current', name: 'Current' },
      { id: 'target', name: 'Target', color: 'blue' },
    ],
    bookmarkFolders: [{ id: 'folder-1', name: 'Reading' }],
    screenX: 10,
    screenY: 20,
  })

  assert.deepEqual(model.items.map((item) => item.kind === 'separator' ? '-' : item.label), [
    'Pin',
    '-',
    'Open as Split',
    '-',
    'New Group with Tab',
    'Move to Group',
    'Move to Space',
    'Move to Window',
    '-',
    'Add to Bookmarks...',
    'Add Bookmark to Folder',
    '-',
    'Copy Link',
    '-',
    'Rename...',
    'Unmute',
    '-',
    'Close',
    'Close Other Tabs',
    'Close Tabs Below',
  ])
  const bookmark = model.items.find(item => item.kind === 'action' && item.action === 'bookmark-tab')
  assert.equal(bookmark?.kind, 'action')
  if (bookmark?.kind === 'action') {
    assert.equal(bookmark.accelerator, getDefaultShortcutAccelerator('bookmark.toggle') ?? undefined)
  }
  const moveToGroup = model.items.find(
    (item) => item.kind === 'submenu' && item.label === 'Move to Group',
  )
  assert.equal(moveToGroup?.kind, 'submenu')
  if (moveToGroup?.kind !== 'submenu') return
  assert.equal(moveToGroup.items.length, 1)
  assert.deepEqual(tabContextMenuResponseForItem(moveToGroup.items[0]), {
    action: 'add-tab-to-group',
    targetGroupId: 'target',
  })
})

test('tab context menu offers Unsplit Tabs only for unpinned tabs in a split', () => {
  const labels = (request: { tabPinned?: boolean; canSeparateTabFromSplit?: boolean }) => (
    buildTabContextMenuModel({ tabId: 7, screenX: 0, screenY: 0, ...request }).items
      .map((item) => item.kind === 'separator' ? '-' : item.label)
  )

  const split = buildTabContextMenuModel({
    tabId: 7,
    tabPinned: false,
    canSeparateTabFromSplit: true,
    screenX: 0,
    screenY: 0,
  })
  assert.deepEqual(
    split.items.slice(0, 5).map((item) => item.kind === 'separator' ? '-' : item.label),
    ['Pin', '-', 'Open as Split', 'Unsplit Tabs', '-'],
  )
  const unsplit = split.items.find(
    (item) => item.kind === 'action' && item.action === 'unsplit-tabs',
  )
  assert.equal(unsplit?.kind, 'action')
  if (unsplit?.kind === 'action') {
    assert.equal(unsplit.enabled, true)
    assert.deepEqual(tabContextMenuResponseForItem(unsplit), { action: 'unsplit-tabs' })
  }

  assert.equal(labels({ canSeparateTabFromSplit: false }).includes('Unsplit Tabs'), false)
  assert.equal(labels({}).includes('Unsplit Tabs'), false)
  assert.equal(
    labels({ tabPinned: true, canSeparateTabFromSplit: true }).includes('Unsplit Tabs'),
    false,
  )
})

test('group context menu model follows managed capability flags', () => {
  const model = buildTabContextMenuModel({
    groupId: 'group-1',
    groupPinned: true,
    groupTabIds: [1, 2],
    groupMediaCapture: true,
    canRenameGroup: true,
    canPinGroup: true,
    canOpenInFinder: true,
    canCreateWorktree: true,
    canDeleteWorktree: true,
    canDeleteGroup: true,
    screenX: 10,
    screenY: 20,
  })

  assert.deepEqual(model.items.map((item) => item.kind === 'separator' ? '-' : item.label), [
    'New Tab in Group',
    'Copy All Links',
    '-',
    'Rename Group',
    'Unpin Group',
    'Move to Space',
    'Ungroup',
    '-',
    'Open in Finder',
    'Create Worktree',
    'Delete Worktree...',
    '-',
    'Stop Sharing',
    '-',
    'Close Group',
  ])
})

test('sidebar background and project section menus preserve their existing policy', () => {
  const background = buildTabContextMenuModel({
    context: 'sidebar-background',
    canReopenClosedEntry: false,
    screenX: 0,
    screenY: 0,
  })
  assert.deepEqual(background.items.map((item) => item.kind === 'separator' ? '-' : item.label), [
    'New tab',
    'Reopen closed tab',
    'New group',
    '-',
    'Enter focus mode',
  ])
  const reopen = background.items.find(
    (item) => item.kind === 'action' && item.action === 'reopen-closed-tab',
  )
  assert.equal(reopen?.kind, 'action')
  if (reopen?.kind === 'action') {
    assert.equal(reopen.enabled, false)
    assert.equal(reopen.accelerator, 'CommandOrControl+Shift+T')
  }

  const section = buildTabContextMenuModel({
    sectionId: 'project:/repo',
    sectionCollapsed: true,
    canCreateWorktree: false,
    canCloseProjectSection: true,
    screenX: 0,
    screenY: 0,
  })
  assert.deepEqual(section.items.map((item) => item.kind === 'separator' ? '-' : item.label), [
    'New Worktree',
    'Settings',
    '-',
    'Close Project',
  ])
})

test('tab and group menus offer other Spaces and preserve destination identity', () => {
  for (const target of [{ tabId: 7 }, { groupId: 'group', groupTabIds: [7, 8] }]) {
    const menu = buildTabContextMenuModel({ ...target, screenX: 0, screenY: 0,
      currentSpaceId: 'current', spaces: [{ id: 'current', name: 'Current' }, { id: 'work', name: 'Work' }] })
    const item = menu.items.find(item => item.kind === 'submenu' && item.label === 'Move to Space')
    assert(item?.kind === 'submenu')
    assert.equal(item.enabled, true)
    assert.deepEqual(item.items.map(item => item.label), ['Work'])
    assert.deepEqual(tabContextMenuResponseForItem(item.items[0]), {
      action: 'tabId' in target ? 'move-tab-to-space' : 'move-group-to-space', targetSpaceId: 'work',
    })
  }
  for (const target of [{ tabId: 7 }, { groupId: 'group', groupTabIds: [] }]) {
    const menu = buildTabContextMenuModel({ ...target, screenX: 0, screenY: 0 })
    const item = menu.items.find(item => item.kind === 'submenu' && item.label === 'Move to Space')
    assert(item?.kind === 'submenu')
    assert.equal(item.enabled, false)
  }
})

function acceleratorsByAction(items: ReturnType<typeof buildTabContextMenuModel>['items']) {
  return Object.fromEntries(items.flatMap(item => item.kind === 'action' ? [[item.action, item.accelerator]] : []))
}

const MENUS_WITH_SHORTCUT_HINTS = [
  { context: 'sidebar-background' as const, canReopenClosedEntry: true, screenX: 0, screenY: 0 },
  { tabId: 7, tabBookmarkable: true, screenX: 0, screenY: 0 },
  { groupId: 'group', groupTabIds: [7], screenX: 0, screenY: 0 },
]

test('shortcut hints default to the shortcut catalog', () => {
  const [background, tab, group] = MENUS_WITH_SHORTCUT_HINTS.map(request =>
    acceleratorsByAction(buildTabContextMenuModel(request).items))
  assert.equal(background['new-tab'], getDefaultShortcutAccelerator('tabs.new'))
  assert.equal(background['reopen-closed-tab'], getDefaultShortcutAccelerator('tabs.reopen-closed'))
  assert.equal(background['enter-focus-mode'], getDefaultShortcutAccelerator('sidebar.toggle'))
  assert.equal(tab['bookmark-tab'], getDefaultShortcutAccelerator('bookmark.toggle') ?? undefined)
  assert.equal(tab['copy-tab-url'], getDefaultShortcutAccelerator('tabs.copy-url') ?? undefined)
  assert.equal(tab['close-tab'], getDefaultShortcutAccelerator('tabs.close'))
  assert.equal(group['new-tab-in-group'], getDefaultShortcutAccelerator('tabs.new-in-active-group'))
})

test('shortcut hints follow the keys the user mapped in config.toml', () => {
  const remapped: Record<string, string> = {
    'tabs.new': 'Alt+Command+T',
    'tabs.reopen-closed': 'Alt+Command+R',
    'sidebar.toggle': 'Alt+Command+S',
    'bookmark.toggle': 'Alt+Command+B',
    'tabs.copy-url': 'Alt+Command+C',
    'tabs.close': 'Alt+Command+W',
    'tabs.new-in-active-group': 'Alt+Command+G',
  }
  const [background, tab, group] = MENUS_WITH_SHORTCUT_HINTS.map(request =>
    acceleratorsByAction(buildTabContextMenuModel(request, id => remapped[id] ?? null).items))
  assert.deepEqual(
    [background['new-tab'], background['reopen-closed-tab'], background['enter-focus-mode']],
    ['Alt+Command+T', 'Alt+Command+R', 'Alt+Command+S'],
  )
  assert.deepEqual(
    [tab['bookmark-tab'], tab['copy-tab-url'], tab['close-tab']],
    ['Alt+Command+B', 'Alt+Command+C', 'Alt+Command+W'],
  )
  assert.equal(group['new-tab-in-group'], 'Alt+Command+G')
})

test('a shortcut the user unbound shows no hint', () => {
  for (const request of MENUS_WITH_SHORTCUT_HINTS) {
    const items = buildTabContextMenuModel(request, () => null).items
    for (const item of items) {
      if (item.kind === 'action') assert.equal(item.accelerator, undefined, item.action)
    }
  }
})
