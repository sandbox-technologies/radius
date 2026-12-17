import assert from 'node:assert/strict'
import test from 'node:test'
import { createWindowActions, type WindowActionsEnvironment } from '../../src/main/browser-runtime/window-actions'
import type { BrowserWindowCommand, BrowserWindowModel } from '@inspector/browser-runtime'
import { BROWSER_SHORTCUTS, type BrowserKeybindingsSnapshot } from '../../src/shared/shortcuts/contracts'
import type { ActionsConfiguration } from '../../src/shared/actions/contracts'
import type { BrowserShellProfileRecord } from '../../src/shared/profiles/contracts'
import { FOCUSED_NEWTAB_URL, NEWTAB_URL, parseFileViewerPageUrl } from '../../src/shared/internal-pages/urls'
import type { TabSearchRecentlyClosedEntry } from '../../src/shared/tab-search/contracts'
import { projectIdForRootPath } from '../../src/shared/workspaces/project-record'

const flush = () => new Promise(resolve => setImmediate(resolve))
function fixture(loadPageFavicon: (url: string) => Promise<string | null> = async () => null, palette = false) {
  let valid = true, authorized = true, settingsChanged = () => {}, modelChanged = () => {}
  const configuration: ActionsConfiguration = { custom: [{ id: 'custom.docs', label: 'Docs', command: 'browser.open-url',
    args: { url: 'https://docs.example.test', target: 'new-tab' } }] }
  const profile = { id: 'a', partition: 'persist:a', offTheRecord: false } as BrowserShellProfileRecord
  const model: BrowserWindowModel = { revision: 1, layoutRevision: 1, ids: [11, 12], activeTabId: 11,
    states: [{ id: 11, url: 'https://one.test', title: 'One', groupId: 7 }, { id: 12, url: 'https://two.test', title: 'Two' }],
    groups: [{ id: 7, title: 'Project', collapsed: false, metadataJson: JSON.stringify({ radius: { group: {
      id: 'project', kind: 'project-chat', projectId: projectIdForRootPath('/owned/project'), workspaceKind: 'project',
    } } }) }],
    layout: { slots: [{ id: 'one', root: { kind: 'leaf', id: 'a', tabId: 11 } }, { id: 'two', root: { kind: 'leaf', id: 'b', tabId: 12 } }],
      activeSlotId: 'one', focusedCellId: 'a' } }
  const commands: BrowserWindowCommand[] = [], calls: unknown[] = [], recent: string[] = [], errors: unknown[] = []
  let closed: () => Promise<TabSearchRecentlyClosedEntry[]> = async () => [{ id: 'closed', type: 'tab', title: 'Closed', url: 'https://closed.test' }]
  let ledgerReads = 0
  const execute = async (command: BrowserWindowCommand) => { commands.push(command); return { tabId: 99 } }
  const presented: ReturnType<WindowActionsEnvironment['presentedTabs']>[number][] = []
  const environment: WindowActionsEnvironment = {
    settings: () => ({ configuration, bindings: { platform: 'darwin', commands: [...BROWSER_SHORTCUTS.map(c => c.id === 'tabs.new' ? { ...c, remappable: true } : c), {
      id: 'custom.docs', label: 'Docs', category: 'radius', target: 'renderer',
    }] } as BrowserKeybindingsSnapshot }),
    observe: changed => { settingsChanged = changed; return () => { calls.push('unobserve-settings') } },
    listFiles: async request => { calls.push(['files', request]); return { success: true, rootPath: request.rootPath,
      files: [{ path: 'src/main.ts', absolutePath: '/owned/project/src/main.ts' }], source: 'git', truncated: false } },
    presentedTabs: () => presented,
    recentlyClosed: () => { ledgerReads++; return closed() },
    changeKeybinding: (id, accelerator) => { calls.push(['bind', id, accelerator]) },
    copyPageLink: url => { calls.push(['copy', url]) },
    mainCommands: ['app.open-settings', 'chat.focus-composer'], runMainCommand: (id, tabId) => { calls.push([id, tabId]) },
    profileCount: () => 2, spaceCount: () => 3,
    spaces: {
      list: () => [{ id: 'a', name: 'Home', active: true }, { id: 'b', name: 'Work', active: false }],
      select: async id => { calls.push(['select-space', id]) },
      rename: (id, name) => { calls.push(['rename-space', id, name]) },
      create: () => { calls.push('create-space') },
    },
  }
  const actions = createWindowActions('prompt', environment, { read: () => model, profile: () => profile,
    observe: changed => { modelChanged = changed; return () => { calls.push('unobserve-model') } },
    loadPageFavicon, current: () => valid && authorized, effectAuthorized: () => authorized, execute,
    focus: id => { calls.push(['focus', id]) }, report: error => { errors.push(error) },
    performDefault: async action => { calls.push(['default', action]) },
    tabs: () => ({ tabs: model.states.map(tab => ({ tabId: tab.id, url: tab.url ?? '' })), tabGroups: [],
      addTab: async url => { await execute({ type: 'open', url }); return 99 },
      addTabToGroupRight: async (group, url) => { calls.push(['group', group]); await execute({ type: 'open', url, placement: { groupId: 7 }, expectedRevision: model.revision }); valid = false; return 99 },
      splitTabWithUrl: async (url, direction = 'right', options) => { await execute({ type: 'open', url,
        placement: { splitTabId: options?.anchorTabId ?? 11, direction }, expectedRevision: model.revision }); return 99 },
    }),
  }, recent, palette)
  return { actions, model, presented, profile, configuration, calls, commands, errors, recent,
    invalidate: () => { valid = false }, revoke: () => { authorized = false },
    setClosed: (load: typeof closed) => { closed = load }, reads: () => ledgerReads,
    changed: () => { settingsChanged(); modelChanged() },
  }
}

test('New Chat Tab keeps native group membership and Control Panel opens the unfiltered picker', async () => {
  const f = fixture()
  await f.actions.perform('tabs.new')
  await f.actions.perform('address-bar.focus')
  assert.deepEqual(f.commands, [
    { type: 'capability', capability: 'group-creation', command: 'open',
      argument: { groupId: 'native-7', url: FOCUSED_NEWTAB_URL } },
    { type: 'capability', capability: 'omnibox', command: 'change-tab' },
  ])
})

test('main Actions offer only implemented commands and honor configuration and recency', async () => {
  const f = fixture(), rows = f.actions.read()
  assert(rows.some(row => row.actionId === 'tabs.search' && row.subaction?.id === 'tabs'))
  assert(rows.some(row => row.actionId === 'custom.docs'))
  assert(!rows.some(row => row.actionId === 'chat.attach-project' || row.actionId === 'tabs.split'))
  assert(rows.some(row => row.actionId === 'tabs.next'))
  f.configuration.overrides = { 'custom.docs': { visible: false } }
  assert(!f.actions.read().some(row => row.actionId === 'custom.docs'))
  await f.actions.perform('custom.docs')
  assert.deepEqual(f.commands, [{ type: 'open', url: 'https://docs.example.test' }])
  assert.deepEqual(f.recent, ['custom.docs'])
  await assert.rejects(f.actions.perform('tabs.split'), /no longer available/)
})

test('main Actions submit semantic next/previous and numbered slot intents without selecting renderer tabs', async () => {
  const f = fixture()
  for (const id of ['tabs.next', 'tabs.previous', 'tabs.select-1', 'tabs.select-9'] as const) await f.actions.perform(id)
  assert.deepEqual(f.commands, [
    { type: 'select', target: { kind: 'next' } }, { type: 'select', target: { kind: 'previous' } },
    { type: 'select', target: { kind: 'index', index: 0 } }, { type: 'select', target: { kind: 'last' } },
  ])
  assert.deepEqual(f.calls, [])
})

test('custom action current-tab routing is owned by main and revalidates configuration and authorization', async () => {
  const f = fixture()
  f.configuration.custom![0].args.target = 'current-tab'
  await f.actions.perform('custom.docs')
  assert.deepEqual(f.commands, [{ type: 'navigate', tabId: 11, url: 'https://docs.example.test' }])
  f.configuration.custom = []
  await assert.rejects(f.actions.perform('custom.docs'), /no longer available/)
  f.revoke()
  await assert.rejects(f.actions.perform('tabs.reload'), /no longer available/)
  assert.equal(f.commands.length, 1)
})

test('split and grouped default Actions use semantic creation, never client layout JSON', async () => {
  const f = fixture()
  await f.actions.perform('tabs.split-left')
  assert.deepEqual(f.commands[0], { type: 'open', url: NEWTAB_URL, placement: { splitTabId: 11, direction: 'left' }, expectedRevision: 1 })
  await f.actions.perform('tabs.split-right')
  assert.deepEqual(f.commands[1], { type: 'open', url: FOCUSED_NEWTAB_URL, placement: { splitTabId: 11, direction: 'right' }, expectedRevision: 1 })
  await f.actions.perform('tabs.new-in-active-group')
  assert.deepEqual(f.calls, [['default', 'new-chat-in-group']])
})

test('Close in Actions preserves the pinned-tab shortcut policy', async () => {
  const f = fixture()
  f.model.states[0].pinned = true
  await f.actions.perform('tabs.close')
  assert.deepEqual(f.commands, [{ type: 'activate', tabId: 12 }])
})

test('catalog refresh subscriptions release without retaining a window or late history reply', async () => {
  const f = fixture(); let release!: (rows: TabSearchRecentlyClosedEntry[]) => void, updates = 0
  f.setClosed(() => new Promise(resolve => { release = resolve }))
  const off = f.actions.observe(() => { updates++ })
  f.changed(); assert.equal(updates, 2)
  off(); release([{ id: 'late', type: 'tab', title: 'Late' }]); await flush()
  assert.equal(updates, 2)
  assert.deepEqual(f.calls, ['unobserve-settings', 'unobserve-model'])
})

test('private windows never initialize the persistent undo ledger', async () => {
  const f = fixture(); f.profile.offTheRecord = true
  const off = f.actions.observe(() => {})
  await flush()
  assert.equal(f.reads(), 0)
  assert(!f.actions.read().some(row => row.actionId === 'tabs.reopen-closed'))
  await assert.rejects(f.actions.perform('tabs.reopen-closed'), /no longer available/)
  assert.equal(f.reads(), 0); off()
})

test('a changed target during the async undo availability read cannot restore', async () => {
  const f = fixture(); let release!: (rows: TabSearchRecentlyClosedEntry[]) => void
  f.setClosed(() => new Promise(resolve => { release = resolve }))
  const pending = f.actions.perform('tabs.reopen-closed')
  f.invalidate(); release([{ id: 'closed', type: 'tab', title: 'Closed' }])
  await assert.rejects(pending, /no longer available/)
  assert.deepEqual(f.commands, [])
})

test('Search Tabs uses native order and main activation/undo commands', async () => {
  const f = fixture()
  const rows = await f.actions.subactions.read({ path: ['tabs'], query: '', revision: 1 })
  assert.deepEqual(rows.slice(0, 2).map(row => row.title), ['One', 'Two'])
  await f.actions.subactions.perform(rows[1])
  assert.deepEqual(f.commands, [{ type: 'activate', tabId: 12 }])
  const next = await f.actions.subactions.read({ path: ['tabs', 'recent'], query: '', revision: 2 })
  await f.actions.subactions.perform(next[0])
  assert.deepEqual(f.commands.at(-1), { type: 'capability', capability: 'recently-closed', command: 'restore', argument: { id: 'closed', type: 'tab' } })
  await assert.rejects(f.actions.subactions.perform(next[0]), /no longer available/)
})

test('Search Tabs uses the displayed tab icon and fills missing open and closed icons from the page store', async () => {
  const lookups: string[] = []
  const f = fixture(async url => {
    lookups.push(url)
    return `data:image/png;base64,${Buffer.from(url).toString('base64')}`
  })
  const sidebarIcon = 'data:image/png;base64,aWNvbg=='
  f.model.states[0].favicons = ['https://one.test/favicon.ico']
  f.presented.push({ tabId: 11, url: 'https://one.test', favicons: [sidebarIcon] },
    { tabId: 12, url: 'https://previous.test', favicons: [sidebarIcon] })
  f.setClosed(async () => [
    { id: 'closed', type: 'tab', title: 'Closed', url: 'https://closed.test' },
    { id: 'group', type: 'tabGroup', title: 'Group', url: 'https://group.test' },
  ])
  const request = { path: ['tabs'], query: '', revision: 1 }
  let rows: Awaited<ReturnType<typeof f.actions.subactions.read>> = []
  const initial = await f.actions.subactions.read(request, updated => { rows = updated })
  assert.equal(initial[0].faviconDataUri, sidebarIcon)
  await flush()
  for (const [title, url] of [['Two', 'https://two.test'], ['Closed', 'https://closed.test']]) {
    assert.equal(rows.find(row => row.title === title)?.faviconDataUri,
      `data:image/png;base64,${Buffer.from(url).toString('base64')}`)
  }
  assert.equal(rows.find(row => row.title === 'Group')?.faviconDataUri, undefined)
  assert.deepEqual(lookups.sort(), ['https://closed.test', 'https://two.test'])
})

test('Search Tabs publishes a ready icon while another visible lookup is pending', async () => {
  let finishSlowLookup!: (icon: string) => void
  const slow = new Promise<string>(resolve => { finishSlowLookup = resolve })
  const readyIcon = 'data:image/png;base64,cmVhZHk='
  const slowIcon = 'data:image/png;base64,c2xvdw=='
  const f = fixture(async url => url === 'https://one.test' ? slow : readyIcon)
  let rows: Awaited<ReturnType<typeof f.actions.subactions.read>> = []
  await f.actions.subactions.read({ path: ['tabs', 'open'], query: '', revision: 1 }, updated => { rows = updated })
  await flush()
  assert.deepEqual(rows.map(row => row.faviconDataUri), [undefined, readyIcon])
  finishSlowLookup(slowIcon)
  await flush()
  assert.deepEqual(rows.map(row => row.faviconDataUri), [slowIcon, readyIcon])
})

test('File Picker uses only native workspace annotations and focuses its new tab after selection changes', async () => {
  const f = fixture(), initial = f.actions.initialSubaction('files')!
  assert(initial.id.startsWith('files:'))
  const rows = await f.actions.subactions.read({ path: [initial.id], query: 'main:12', revision: 1 })
  await f.actions.subactions.perform(rows[0])
  assert.equal(f.commands[0].type, 'open')
  assert.deepEqual(parseFileViewerPageUrl((f.commands[0] as { url: string }).url), {
    filePath: '/owned/project/src/main.ts', workspacePath: '/owned/project', line: 12, column: null,
  })
  assert.deepEqual(f.commands[1], { type: 'activate', tabId: 99 })
  assert.deepEqual(f.calls.at(-1), ['focus', 99])
})

test('removing a native workspace revokes its previously returned file rows', async () => {
  const f = fixture(), initial = f.actions.initialSubaction('files')!
  const rows = await f.actions.subactions.read({ path: [initial.id], query: '', revision: 1 })
  f.model.groups = []
  await assert.rejects(f.actions.subactions.perform(rows[0]), /no longer open/)
  assert.deepEqual(f.commands, [])
})

test('window palette filters named Spaces, renames the active Space, and rejects stale targets', async () => {
  const f = fixture(undefined, true)
  const spaces = await f.actions.subactions.read({ path: ['palette.change-space'], query: 'wor', revision: 1 })
  assert.deepEqual(spaces.map(row => row.title), ['Work'])
  await f.actions.subactions.perform(spaces[0])
  const rename = await f.actions.subactions.read({ path: ['palette.rename-space'], query: 'Studio', revision: 2 })
  await f.actions.subactions.perform(rename[0])
  assert.deepEqual(f.calls, [['select-space', 'b'], ['rename-space', 'a', 'Studio']])
  f.revoke()
  await assert.rejects(f.actions.subactions.perform(spaces[0]), /changed/)
})

test('group picker offers only live eligible groups and validates membership again on execution', async () => {
  const f = fixture(undefined, true)
  const available = () => f.actions.read().some(r => r.actionId === 'palette.move-group')
  assert(!available())
  f.model.groups.push({ id: 8, title: 'Café', collapsed: false })
  f.model.states[1].groupId = 8
  assert(available())
  const rows = await f.actions.subactions.read({ path: ['palette.move-group'], query: 'cafe', revision: 1 })
  assert.deepEqual(rows.map(r => r.title), ['Café'])
  await f.actions.subactions.perform(rows[0])
  assert.deepEqual(f.commands, [{ type: 'capability', capability: 'tab-groups', command: 'join',
    argument: { tabId: 11, groupId: 'native-8', expectedRevision: 1 } }])
  f.model.groups[1].metadataJson = JSON.stringify({ radius: { group: { managed: true } } })
  assert(!available())
  await assert.rejects(f.actions.subactions.perform(rows[0]), /no longer available/)
  assert.equal(f.commands.length, 1)
})

test('palette switches page, chat and terminal controls with the active surface', async () => {
  const f = fixture(undefined, true)
  const get = (id: string) => f.actions.read().find(r => r.actionId === id)
  assert.equal(get('chat.focus-composer')?.title, 'Site Settings')
  assert(get('tabs.reload'))
  assert(!get('nav.stop'))
  assert.equal(get('palette.close-others')?.allowedToBeDefaultMatch, false)
  assert(get('palette.copy-link'))
  await f.actions.perform('palette.copy-link' as BrowserKeybindingsSnapshot['commands'][number]['id'])
  assert.deepEqual(f.calls, [['copy', 'https://one.test/']])
  f.model.states[0].loading = true
  assert(get('nav.stop'))
  assert(!get('tabs.reload'))
  f.model.states[0].url = NEWTAB_URL
  assert.equal(get('chat.focus-composer')?.title, 'Focus Composer')
  for (const id of ['palette.mute', 'palette.copy-link', 'nav.stop', 'tabs.reload']) assert(!get(id))
  f.model.states[0].url = 'radius://terminal/'
  assert(!get('chat.focus-composer'))
})

test('palette keybinding changes require an eligible command, no conflicts and explicit confirmation', async () => {
  const f = fixture(undefined, true)
  const path = ['keybinding:tabs.new']
  const edit = (query: string, revision: number) => f.actions.subactions.read({ path, query, revision })
  assert(f.actions.read().find(r => r.actionId === 'tabs.new')?.canChangeKeybinding)
  assert((await edit('', 1))[0].actionDisabledReason)
  assert((await edit('K', 2))[0].actionDisabledReason)
  assert.match((await edit('Command+W', 3))[0].title, /Close Tab/)
  assert((await f.actions.subactions.read({ path: ['keybinding:palette.rename-space'], query: 'Command+K', revision: 4 }))[0].actionDisabledReason)
  const [candidate] = await edit('Command+Control+Shift+9', 5)
  assert.equal(candidate.actionDisabledReason, undefined)
  assert.deepEqual(f.calls, [])
  await f.actions.subactions.perform(candidate)
  assert.equal(f.calls.length, 1)
  assert.deepEqual((f.calls[0] as string[]).slice(0, 2), ['bind', 'tabs.new'])
  assert.deepEqual(f.commands, [])
  await assert.rejects(f.actions.subactions.perform(candidate), /expired/)
})
