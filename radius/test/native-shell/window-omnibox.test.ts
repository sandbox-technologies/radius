import { FOCUSED_NEWTAB_URL } from '../../src/shared/internal-pages/urls'
import assert from 'node:assert/strict'
import test from 'node:test'
import type { WindowActionsEnvironment } from '../../src/main/browser-runtime/window-actions'
import { BROWSER_SHORTCUTS, type BrowserKeybindingsSnapshot } from '../../src/shared/shortcuts/contracts'
import type { OmniboxResultChangedEvent } from '../../src/shared/navigation/omnibox/chromium-session-service'
import { createWindowOmnibox } from '../../src/main/browser-runtime/window-omnibox'
import type { BrowserWindowCommand, BrowserWindowModel } from '@inspector/browser-runtime'
import type { BrowserShellProfileRecord } from '../../src/shared/profiles/contracts'
import type { OmnibarOverlayInputEvent, OmnibarOverlayShowRequest, OmnibarOverlayShowResponse } from '../../src/shared/omnibar-overlay/contracts'

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)) }
const actions: WindowActionsEnvironment = {
  settings: () => ({ configuration: {}, bindings: { platform: 'darwin', commands: BROWSER_SHORTCUTS } as BrowserKeybindingsSnapshot }),
  observe: () => () => {}, listFiles: async () => { throw Error('unexpected file request') },
  presentedTabs: () => [], recentlyClosed: async () => [], mainCommands: [], runMainCommand: () => {},
  profileCount: () => 1, spaceCount: () => 1, spaces: {
    list: () => [{ id: 'work', name: 'Work', active: true }], select: async () => {}, rename: () => {}, create: () => {},
  },
}

function fixture(onOpen?: () => void) {
  let onResult: (event: OmniboxResultChangedEvent) => void = () => {}
  let authorized = true, profileId = 'profile'
  const listeners = new Set<() => void>()
  const invalidate = () => listeners.forEach(listener => listener())
  let model: BrowserWindowModel = { revision: 4, layoutRevision: 2, ids: [11], activeTabId: 11,
    states: [{ id: 11, url: 'https://example.test/full?q=yes#fragment', groupId: 7 }],
    groups: [{ id: 7, title: 'Group', collapsed: false }],
    layout: { slots: [{ id: 'slot', root: { kind: 'leaf', id: 'cell', tabId: 11 } }], activeSlotId: 'slot', focusedCellId: 'cell' } }
  const commands: BrowserWindowCommand[] = [], errors: unknown[] = [], focus: number[] = []
  let nativePatch: Partial<BrowserWindowModel> = {}
  let starts = 0
  const prompts: Array<{ request: OmnibarOverlayShowRequest; input(event: OmnibarOverlayInputEvent): void; respond(response: OmnibarOverlayShowResponse): void }> = []
  const service = createWindowOmnibox({
    actions, hasPaneHeaders: true,
    read: () => model, profile: () => ({ id: profileId, partition: `persist:${profileId}` }) as BrowserShellProfileRecord,
    readForCommand: () => ({ ...model, ...nativePatch }),
    authorize: () => () => authorized, observe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    execute: async command => { commands.push(command); return command.type === 'close-tabs'
      ? { closedTabIds: [...command.tabIds], activeTabId: 22 } : { tabId: 22 } },
    source: () => ({ id: 101, omnibox: {
      suggest: async () => ({ requestId: 'native', suggestions: [] }),
      startSession: async () => { starts++; return { sessionId: 'native' } }, updateSessionInput: () => {},
      stopSession: () => {}, closeSession: () => {}, onResultChanged: listener => { onResult = listener; return () => {} },
      openSelection: async () => {
        onOpen?.()
        return { handled: true, openedUrl: 'https://example.test/results', alternateNavUrl: '', disposition: 'current-tab',
          destinationUrlEnteredWithoutScheme: false, destinationUrlEnteredWithHttpScheme: false, command: '', error: '' }
      },
    } }),
    focus: id => { focus.push(id) }, find: () => {},
    show: (request, input) => new Promise(respond => { prompts.push({ request, input, respond }) }),
    update: async () => true, hide: () => {}, report: error => { errors.push(error) },
    favicons: { getCachedFavicon: () => undefined, ensureFavicon: async () => null, ensureSavedPageFavicon: async () => null },
  })
  return { service, commands, errors, focus, prompts, starts: () => starts,
    result: (event: OmniboxResultChangedEvent) => onResult(event),
    nativeChange: (patch: Partial<BrowserWindowModel>) => { nativePatch = patch },
    change: (patch: Partial<BrowserWindowModel>) => { model = { ...model, ...patch }; invalidate() },
    profile: () => { profileId = 'other'; invalidate() },
    revoke: () => { authorized = false; invalidate() },
  }
}

for (const switched of [false, true]) test(`native search restores focus only to the current page (switched=${switched})`, async () => {
  let opens = 0
  const f = fixture(() => {
    opens++
    if (switched) f.nativeChange({ activeTabId: 22 })
  })
  await f.service.execute('focus-address')
  const prompt = f.prompts[0]
  const value = 'radius search'
  prompt.input({ promptId: prompt.request.promptId, value })
  await flush()
  f.result({ sessionId: 'native', result: { requestId: 'native', input: value, resultSeq: 1, done: true,
    suggestions: [{ matchId: 'match', nativeLineIndex: 0, contents: value, description: '', destinationUrl: 'https://example.test/results',
      fillIntoEdit: value, type: 'search-what-you-typed' }] } })
  await flush()
  prompt.respond({ action: 'submit', value, selectedSuggestion: { id: 'match', requestId: 'native', index: 0 } })
  await flush()
  assert.deepEqual(f.errors, [])
  assert.equal(opens, 1)
  assert.deepEqual(f.commands, [])
  assert.deepEqual(f.focus, switched ? [] : [11])
  f.service.dispose()
})

function splitFixture() {
  const f = fixture()
  f.change({ ids: [11, 22], states: [{ id: 11, url: 'about:blank' }, { id: 22, url: 'https://anchor.test' }],
    layout: { activeSlotId: 'split-slot', focusedCellId: 'blank', slots: [{ id: 'split-slot', root: {
      kind: 'split', id: 'pair', axis: 'horizontal', children: [
        { kind: 'leaf', id: 'anchor', tabId: 22 }, { kind: 'leaf', id: 'blank', tabId: 11 },
      ],
    } }] } })
  return f
}

test('split picker targets the blank native cell and dismisses only its own companion', async () => {
  const f = splitFixture()
  await f.service.execute('focus-split', { tabId: 11, splitAnchorTabId: 22 })
  assert.equal(f.prompts[0].request.targetTabId, 11)
  assert.equal(f.prompts[0].request.targetCellId, 'blank')
  assert.equal(f.prompts[0].request.initialValue, '')
  assert.equal(f.prompts[0].request.actionsTabEnabled, false)
  f.prompts[0].respond({ action: 'dismiss', value: null })
  await flush()
  assert.deepEqual(f.commands, [{ type: 'close-tabs', tabIds: [11], expectedRevision: 4 }])
  assert.deepEqual(f.errors, [])
  assert.deepEqual(f.focus, [], 'do not focus a closing blank pane')
  f.service.dispose()
})

for (const action of ['chat.new', 'terminal.new'] as const) test(`split picker fills its existing pane for ${action}`, async () => {
  const f = splitFixture()
  await f.service.execute('focus-split', { tabId: 11, splitAnchorTabId: 22 })
  const prompt = f.prompts[0], row = prompt.request.actions!.find(row => row.actionId === action)!
  assert.equal(prompt.request.actions!.some(item => item.actionId === 'tabs.new'), false)
  prompt.respond({ action: 'submit', value: '', selectedSuggestion: { id: row.id, index: 0, type: 'radius-command' } })
  await flush()
  assert.deepEqual(f.errors, [])
  assert.equal(f.commands.length, 1)
  assert.equal(f.commands[0].type, 'navigate')
  assert.equal((f.commands[0] as { tabId: number }).tabId, 11)
  f.service.dispose()
})

test('split picker rejects missing, foreign, nonblank and superseded targets', async () => {
  for (const argument of [{ tabId: 11 }, { tabId: 11, splitAnchorTabId: 99 },
    { tabId: 22, splitAnchorTabId: 11 }, { tabId: 11, splitAnchorTabId: 11 }]) {
    const f = splitFixture()
    await assert.rejects(f.service.execute('focus-split', argument))
    assert.deepEqual(f.commands, []); f.service.dispose()
  }
})

test('deferred new-tab address focus cannot retarget a later active tab', async () => {
  const f = fixture()
  f.change({ activeTabId: 12, ids: [11, 12], states: [{ id: 11 }, { id: 12 }] })
  await assert.rejects(f.service.execute('focus-address', { tabId: 11, requireActive: true }), /superseded/)
  assert.deepEqual(f.prompts, [])
  await assert.rejects(f.service.execute('new-tab', { tabId: 12, requireActive: true }), /Invalid/)
  await f.service.execute('focus-address', { tabId: 12, requireActive: true })
  assert.equal(f.prompts.length, 1)
  f.service.dispose()
})

test('native changes awaiting observer delivery supply current fences without inventing a UI snapshot', async () => {
  const f = fixture()
  await f.service.execute('new-tab')
  const prompt = f.prompts[0], row = prompt.request.actions!.find(row => row.actionId === 'chat.new')!
  f.nativeChange({ revision: 5 })
  prompt.respond({ action: 'submit', value: '', commandHeld: true, selectedSuggestion: { id: row.id, index: 0, type: 'radius-command' } })
  await flush()
  assert.deepEqual(f.errors, [])
  assert.equal(f.commands.length, 1)
  const command = f.commands[0]
  assert.equal(command.type, 'capability')
  if (command.type !== 'capability') assert.fail()
  assert.equal((command.argument as { expectedRevision: number }).expectedRevision, 5)
  f.service.dispose()
})

for (const patch of [{ activeTabId: 12 }, { ids: [] }, {
  layout: { slots: [], activeSlotId: null, focusedCellId: 'replacement-cell' },
}]) test('undelivered native target changes cannot mutate the old omnibox target', async () => {
  const f = fixture()
  await f.service.execute('new-tab')
  const prompt = f.prompts[0], row = prompt.request.actions!.find(row => row.actionId === 'chat.new')!
  f.nativeChange(patch)
  prompt.respond({ action: 'submit', value: '', commandHeld: true, selectedSuggestion: { id: row.id, index: 0, type: 'radius-command' } })
  await flush()
  assert.deepEqual(f.commands, [])
  assert.match(String(f.errors[0]), /no longer available/)
  f.service.dispose()
})

test('window new-tab picker is side-effect free until a product action is submitted', async () => {
  const f = fixture()
  await f.service.execute('new-tab')
  assert.equal(f.prompts[0].request.initialValue, '')
  assert.deepEqual(f.commands, [])
  f.prompts[0].respond({ action: 'dismiss', value: null })
  await flush()
  assert.deepEqual(f.commands, [])
  assert.deepEqual(f.focus, [11])
  f.service.dispose()
})

for (const [action, held] of [
  ['chat.new', false],
  ['tabs.split-right', true],
] as const) test(`window product action ${action}, split=${held} submits one native create`, async () => {
  const f = fixture()
  await f.service.execute('new-tab')
  const prompt = f.prompts[0], row = prompt.request.actions?.find(row => row.actionId === action)
  assert(row)
  prompt.respond({ action: 'submit', value: '', commandHeld: held, selectedSuggestion: { id: row.id, index: 0, type: 'radius-command' } })
  await flush()
  assert.deepEqual(f.errors, [])
  assert.equal(f.commands.length, 1)
  const command = f.commands[0]
  if (held) {
    assert.equal(command.type, 'capability')
    if (command.type !== 'capability') assert.fail()
    assert.equal(command.capability, 'splits')
    assert.equal(command.command, 'open-url')
    const argument = command.argument as { tabId: number; direction: string; expectedRevision: number; expectedLayoutRevision: number }
    assert.equal(argument.tabId, 11)
    assert.equal(argument.direction, 'right')
    assert.equal(argument.expectedRevision, 4)
    assert.equal(argument.expectedLayoutRevision, 2)
    f.service.dispose()
    return
  }
  assert.deepEqual(command, { type: 'capability', capability: 'tab-creation', command: 'open',
    argument: { url: 'radius://chat/', active: true, expectedRevision: 4 } })
  f.service.dispose()
})

for (const invalidate of ['revoke', 'profile', 'tab', 'group'] as const) test(`stale ${invalidate} cannot submit a replacement terminal`, async () => {
  const f = fixture()
  await f.service.execute('actions')
  const prompt = f.prompts[0], row = prompt.request.actions!.find(row => row.actionId === 'terminal.new')!
  if (invalidate === 'revoke' || invalidate === 'profile') f[invalidate]()
  else f.change(invalidate === 'tab' ? { ids: [], states: [], activeTabId: null } : { groups: [] })
  prompt.respond({ action: 'submit', value: '', selectedSuggestion: { id: row.id, index: 0, type: 'radius-command' } })
  await flush()
  assert.deepEqual(f.commands, [])
  f.service.dispose()
})

test('web search in an empty window waits for submission before creating the first tab', async () => {
  const f = fixture()
  f.change({ ids: [], states: [], activeTabId: null, groups: [],
    layout: { slots: [], activeSlotId: null, focusedCellId: null } })
  await f.service.execute('change-tab')
  assert.deepEqual(f.commands, [])
  f.prompts[0].input({ promptId: f.prompts[0].request.promptId, value: 'https://first.example/', scopeActive: false })
  f.prompts[0].respond({ action: 'submit', value: 'https://first.example/' })
  await flush()
  assert.deepEqual(f.errors, [])
  assert.deepEqual(f.commands, [{ type: 'capability', capability: 'tab-creation', command: 'open',
    argument: { url: 'https://first.example/', active: true, expectedRevision: 4 } }])
  f.service.dispose()
})

for (const choice of ['new-terminal', 'https://example.org/', 'coffee beans']) {
  test(`command palette submits ${choice} in the focused split pane`, async () => {
    const f = splitFixture()
    f.change({ states: [{ id: 11, url: 'https://old.example/' }, { id: 22, url: 'https://other.example/' }] })
    await f.service.execute('actions')
    const prompt = f.prompts[0]
    assert.equal(prompt.request.initialValue, '')
    assert.equal(prompt.request.targetCellId, 'blank')
    const rows = prompt.request.actions!
    assert.deepEqual(prompt.request.defaultActions, [])
    const row = rows.find(row => row.actionId === (choice === 'new-terminal' ? 'terminal.new' : ''))
    if (!row) prompt.input({ promptId: prompt.request.promptId, value: choice, scopeActive: false })
    prompt.respond(row ? { action: 'submit', value: '', commandHeld: true,
      selectedSuggestion: { id: row.id, index: rows.indexOf(row), type: 'radius-command' } }
      : { action: 'submit', value: choice })
    await flush()
    assert.deepEqual(f.errors, [])
    assert.equal(f.commands.length, 1)
    const command = f.commands[0]
    assert(command.type === 'navigate')
    assert.equal(command.tabId, 11)
    if (choice === 'new-terminal') assert.match(command.url, /terminal/)
    else if (choice.startsWith('https:')) assert.equal(command.url, choice)
    else assert.match(command.url, /coffee[+%].*beans/)
    f.service.dispose()
  })
}

test('web header search navigates its pane and opens without picker actions', async () => {
  const f = fixture()
  await f.service.execute('focus-address', { tabId: 11, headerSearch: true })
  const prompt = f.prompts[0]
  assert.equal(prompt.request.headerSearch, true)
  assert.equal(prompt.request.initialValue, '')
  assert.deepEqual(prompt.request.defaultActions, [])
  assert.equal(prompt.request.actionsTabEnabled, false)
  prompt.respond({ action: 'submit', value: 'https://example.org/article' })
  await flush()
  assert.deepEqual(f.commands, [{ type: 'navigate', tabId: 11, url: 'https://example.org/article' }])
  assert.deepEqual(f.errors, [])
  f.service.dispose()
})

test('editing a blank pane replaces that native tab instead of opening another one', async () => {
  const f = fixture()
  f.change({ states: [{ id: 11, url: 'about:blank' }] })
  await f.service.execute('focus-address')
  const prompt = f.prompts[0], row = prompt.request.actions!.find(row => row.actionId === 'chat.new')!
  prompt.respond({ action: 'submit', value: '', selectedSuggestion: { id: row.id, index: 0, type: 'radius-command' } })
  await flush()
  assert.deepEqual(f.errors, [])
  assert.equal(f.commands.length, 1)
  assert.equal(f.commands[0].type, 'navigate')
  assert.ok('tabId' in f.commands[0] && f.commands[0].tabId === 11)
  f.service.dispose()
})

test('dismissing a superseded native surface does not steal page focus', async () => {
  const f = fixture()
  await f.service.execute('new-tab')
  f.prompts[0].respond({ action: 'dismiss', value: null, restorePageFocus: false })
  await flush()
  assert.deepEqual(f.focus, [])
  f.service.dispose()
})

test('address prompt opens the command palette and rejects foreign or malformed targets', async () => {
  const f = fixture()
  await f.service.execute('focus-address', { tabId: 11 })
  assert.equal(f.prompts[0].request.windowCommandPalette, true)
  assert.equal(f.prompts[0].request.initialValue, '')
  assert.equal(f.prompts[0].request.targetCellId, null)
  await assert.rejects(f.service.execute('focus-address', { tabId: 999 }), /not owned/)
  await assert.rejects(f.service.execute('new-tab', { tabId: '11' }), /Invalid/)
  await assert.rejects(f.service.execute('new-tab', { url: 'https://injected.test' }), /Invalid/)
  f.service.dispose()
})

test('command palette has one New Chat action and opens it in the active group', async () => {
  const f = fixture()
  await f.service.execute('actions')
  const { request, respond } = f.prompts[0]
  const chatRows = request.actions!.filter(row => row.actionId === 'tabs.new' || row.actionId === 'chat.new')
  assert.deepEqual(chatRows.map(row => [row.actionId, row.title]), [['tabs.new', 'New Chat']])
  const row = chatRows[0]
  respond({ action: 'submit', selectedSuggestion: { id: row.id, type: 'radius-command', index: request.actions!.indexOf(row) }, value: '' })
  await flush()
  assert.deepEqual(f.errors, [])
  assert.equal(f.commands.length, 1)
  const cmd = f.commands[0]
  assert(cmd.type === 'capability' && cmd.capability === 'group-creation')
  f.service.dispose()
})

test('Cmd+Shift+P opens the window command hierarchy and applies New Terminal to its original pane', async () => {
  const f = fixture()
  await f.service.execute('actions')
  const { request, respond } = f.prompts[0]
  assert.equal(request.windowCommandPalette, true)
  assert.equal(request.initialActionsMode, true)
  assert.deepEqual(request.actions!.slice(0, 5).map(row => row.actionId), [
    'palette.change-space', 'palette.rename-space', 'palette.rename-tab', 'palette.new-space', 'tabs.new',
  ])
  const row = request.actions!.find(row => row.actionId === 'terminal.new')!
  respond({ action: 'submit', selectedSuggestion: { id: row.id, type: 'radius-command', index: 0 }, value: '> Terminal' })
  await flush()
  assert.deepEqual(f.errors, [])
  assert.equal(f.commands.length, 1)
  assert.equal(f.commands[0].type, 'navigate')
  assert.equal((f.commands[0] as { tabId: number }).tabId, 11)
  f.service.dispose()
})

for (const [url, header] of [['https://example.test/full?q=yes#part', true], ['radius://chat/', false], ['radius://terminal/', false]] as const) {
  test(`Cmd+L starts web search in the ${header ? 'pane header' : 'centered palette'} on ${url}`, async () => {
    const f = splitFixture()
    f.change({ states: [{ id: 11, url }, { id: 22, url: 'https://other.test/' }] })
    await f.service.execute('change-tab')
    const { request, respond } = f.prompts[0]
    assert.equal(request.headerSearch, header)
    assert.equal(request.windowCommandPalette, !header)
    assert.equal(request.initialActionsMode, false)
    assert.equal(request.initialValue, header ? url : '')
    assert.equal(request.selectInitialText, header)
    if (header) {
      await flush()
      assert.deepEqual(request.suggestions, [])
      assert.equal(f.starts(), 0)
      f.prompts[0].input({ promptId: request.promptId, value: 'coffee', scopeActive: false })
      await flush()
      assert.equal(f.starts(), 1)
    }
    respond({ action: 'submit', value: 'https://destination.test/' })
    await flush()
    assert.deepEqual(f.commands, [{ type: 'navigate', tabId: 11, url: 'https://destination.test/' }])
    f.service.dispose()
  })
}

async function chooseCommand(f: ReturnType<typeof fixture>, actionId: string) {
  const { request, respond } = f.prompts[0]
  const row = request.actions!.find(r => r.actionId === actionId)
  assert(row, actionId)
  respond({ action: 'submit', selectedSuggestion: { id: row.id, type: 'radius-command', index: request.actions!.indexOf(row) }, value: '' })
  await flush()
}

test('palette indexes explicit aliases and safe tab hosts, keeping same-title destinations distinct', async () => {
  const f = fixture()
  f.change({ ids: [11, 22, 33, 44], states: [{ id: 11, url: 'https://github.com' },
    { id: 22, title: 'Roadmap', url: 'https://linear.app/docs?q=private' },
    { id: 33, title: 'Roadmap', url: 'https://www.notion.so/#private' },
    { id: 44, url: 'https://figma.com/private?hidden' }] })
  await f.service.execute('actions')
  const rows = f.prompts[0].request.actions!
  const get = (id: string) => rows.find(r => r.actionId === id)
  assert(get('tabs.new')?.actionKeywords?.includes('new tab'))
  assert(!get('tabs.new')?.actionKeywords?.includes('file'))
  assert(get('tabs.search')?.actionKeywords?.includes('tab'))
  assert(get('tabs.split-right')?.actionKeywords?.includes('sr'))
  assert(get('palette.no-closed')?.actionDisabledReason)
  assert.equal(get('palette.tab:11'), undefined)
  assert.deepEqual(rows.filter(r => r.title === 'Roadmap').map(r => r.subtitle), ['linear.app', 'notion.so'])
  assert.equal(get('palette.tab:44')?.title, 'figma.com')
  assert(!JSON.stringify(rows).includes('private'))
  await chooseCommand(f, 'palette.tab:33')
  assert.deepEqual(f.commands, [{ type: 'activate', tabId: 33 }])
  f.service.dispose()
})

test('New Group opens a focused chat even from an existing group', async () => {
  const f = fixture()
  await f.service.execute('actions')
  await chooseCommand(f, 'palette.new-group')
  assert.deepEqual(f.errors, [])
  assert.equal(f.commands.length, 1)
  const cmd = f.commands[0]
  assert(cmd.type === 'capability' && cmd.capability === 'tab-creation' && cmd.command === 'open')
  assert.deepEqual(cmd.argument, { url: FOCUSED_NEWTAB_URL, focus: 'chat-composer', newGroup: true })
  f.service.dispose()
})

test('split commands target the focused cell and omit browser controls on internal surfaces', async () => {
  const f = splitFixture()
  await f.service.execute('actions')
  const ids = f.prompts[0].request.actions!.map(r => r.actionId)
  for (const id of ['palette.close-others', 'palette.mute', 'tabs.reload', 'palette.next-pane']) assert(!ids.includes(id))
  assert(ids.includes('palette.previous-pane'))
  await chooseCommand(f, 'palette.close-pane')
  assert.deepEqual(f.commands, [{ type: 'close-cell', tabId: 11, cellId: 'blank' }])
  f.service.dispose()
})

test('muted pinned pages expose inverse actions, and stale native state cannot reverse a toggle', async () => {
  const f = fixture()
  const tab = { id: 11, url: 'https://example.test', pinned: true, muted: true }
  f.change({ states: [tab] })
  await f.service.execute('actions')
  const ids = f.prompts[0].request.actions!.map(r => r.actionId)
  for (const id of ['palette.mute', 'palette.pin', 'tabs.close']) assert(!ids.includes(id))
  for (const id of ['palette.unmute', 'palette.unpin']) assert(ids.includes(id))
  f.nativeChange({ states: [{ ...tab, muted: false }] })
  await chooseCommand(f, 'palette.unmute')
  assert.deepEqual(f.commands, [])
  f.service.dispose()
})
