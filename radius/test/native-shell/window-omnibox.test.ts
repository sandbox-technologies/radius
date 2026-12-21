import assert from 'node:assert/strict'
import test from 'node:test'
import type { OmniboxResultChangedEvent } from '../../src/shared/navigation/omnibox/chromium-session-service'
import type { OmnibarOverlayInputEvent } from '../../src/shared/omnibar-overlay/contracts'
import { createWindowOmnibox } from '../../src/main/browser-runtime/window-omnibox'
import type { BrowserWindowCommand, BrowserWindowModel } from '@inspector/browser-runtime'
import type { BrowserShellProfileRecord } from '../../src/shared/profiles/contracts'
import type { OmnibarOverlayShowRequest, OmnibarOverlayShowResponse } from '../../src/shared/omnibar-overlay/contracts'

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)) }
function fixture(onOpen?: () => void) {
  let onResult: (event: OmniboxResultChangedEvent) => void = () => {}
  let authorized = true, invalidate = () => {}, profileId = 'profile'
  let model: BrowserWindowModel = { revision: 4, layoutRevision: 2, ids: [11], activeTabId: 11,
    states: [{ id: 11, url: 'https://example.test/full?q=yes#fragment', groupId: 7 }],
    groups: [{ id: 7, title: 'Group', collapsed: false }],
    layout: { slots: [{ id: 'slot', root: { kind: 'leaf', id: 'cell', tabId: 11 } }], activeSlotId: 'slot', focusedCellId: 'cell' } }
  const commands: BrowserWindowCommand[] = [], errors: unknown[] = [], focus: number[] = []
  let nativePatch: Partial<BrowserWindowModel> = {}
  const prompts: Array<{ input(event: OmnibarOverlayInputEvent): void; request: OmnibarOverlayShowRequest; respond(response: OmnibarOverlayShowResponse): void }> = []
  const service = createWindowOmnibox({
    read: () => model, profile: () => ({ id: profileId, partition: `persist:${profileId}` }) as BrowserShellProfileRecord,
    readForCommand: () => ({ ...model, ...nativePatch }),
    authorize: () => () => authorized, observe: listener => { invalidate = listener; return () => {} },
    execute: async command => { commands.push(command); return command.type === 'close-tabs'
      ? { closedTabIds: [...command.tabIds], activeTabId: 22 } : { tabId: 22 } },
    source: () => ({ id: 101, omnibox: {
      suggest: async () => ({ requestId: 'native', suggestions: [] }),
      startSession: async () => ({ sessionId: 'native' }), updateSessionInput: () => {},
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
  return { service, commands, errors, focus, prompts,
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

for (const action of ['new-chat', 'new-terminal'] as const) test(`split picker fills its existing pane for ${action}`, async () => {
  const f = splitFixture()
  await f.service.execute('focus-split', { tabId: 11, splitAnchorTabId: 22 })
  const prompt = f.prompts[0], row = prompt.request.defaultActions!.find(row => row.paletteAction === action)!
  prompt.respond({ action: 'submit', value: '', selectedSuggestion: { id: row.id, index: 0, type: 'radius-action' } })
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
  const prompt = f.prompts[0], row = prompt.request.defaultActions!.find(row => row.paletteAction === 'new-chat')!
  f.nativeChange({ revision: 5 })
  prompt.respond({ action: 'submit', value: '', commandHeld: true, selectedSuggestion: { id: row.id, index: 0, type: 'radius-action' } })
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
  const prompt = f.prompts[0], row = prompt.request.defaultActions!.find(row => row.paletteAction === 'new-chat')!
  f.nativeChange(patch)
  prompt.respond({ action: 'submit', value: '', commandHeld: true, selectedSuggestion: { id: row.id, index: 0, type: 'radius-action' } })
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
  ['new-chat', false],
  ['new-chat-in-group', false],
  ['new-chat', true],
] as const) test(`window product action ${action}, split=${held} submits one native create`, async () => {
  const f = fixture()
  await f.service.execute('new-tab')
  const prompt = f.prompts[0], row = prompt.request.defaultActions?.find(row => row.paletteAction === action)
  assert(row)
  prompt.respond({ action: 'submit', value: '', commandHeld: held, selectedSuggestion: { id: row.id, index: 0, type: 'radius-action' } })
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
  if (action === 'new-chat-in-group') {
    assert.equal(command.type, 'capability')
    if (command.type !== 'capability') assert.fail()
    assert.equal(command.capability, 'group-creation')
    assert.equal(command.command, 'open')
    assert.equal((command.argument as { groupId: string }).groupId, 'native-7')
    assert.equal((command.argument as { expectedRevision: number }).expectedRevision, 4)
    f.service.dispose()
    return
  }
  assert.deepEqual(command, { type: 'capability', capability: 'tab-creation', command: 'open',
    argument: { url: 'radius://chat/', active: true, expectedRevision: 4 } })
  f.service.dispose()
})

for (const invalidate of ['revoke', 'profile', 'tab', 'group'] as const) test(`stale ${invalidate} cannot submit a grouped action`, async () => {
  const f = fixture()
  await f.service.execute('new-tab')
  const prompt = f.prompts[0], row = prompt.request.defaultActions!.find(row => row.paletteAction === 'new-chat-in-group')!
  if (invalidate === 'revoke' || invalidate === 'profile') f[invalidate]()
  else f.change(invalidate === 'tab' ? { ids: [], states: [], activeTabId: null } : { groups: [] })
  prompt.respond({ action: 'submit', value: '', selectedSuggestion: { id: row.id, index: 0, type: 'radius-action' } })
  await flush()
  assert.deepEqual(f.commands, [])
  f.service.dispose()
})

test('editing a blank pane replaces that native tab instead of opening another one', async () => {
  const f = fixture()
  f.change({ states: [{ id: 11, url: 'about:blank' }] })
  await f.service.execute('focus-address')
  const prompt = f.prompts[0], row = prompt.request.defaultActions!.find(row => row.paletteAction === 'new-chat')!
  prompt.respond({ action: 'submit', value: '', selectedSuggestion: { id: row.id, index: 0, type: 'radius-action' } })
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

test('address prompt keeps the exact native URL and rejects foreign or malformed targets', async () => {
  const f = fixture()
  await f.service.execute('focus-address', { tabId: 11 })
  assert.equal(f.prompts[0].request.initialValue, 'https://example.test/full?q=yes#fragment')
  assert.equal(f.prompts[0].request.targetCellId, null)
  await assert.rejects(f.service.execute('focus-address', { tabId: 999 }), /not owned/)
  await assert.rejects(f.service.execute('new-tab', { tabId: '11' }), /Invalid/)
  await assert.rejects(f.service.execute('new-tab', { url: 'https://injected.test' }), /Invalid/)
  f.service.dispose()
})
