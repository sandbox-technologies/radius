import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { boundGroupTitle, generateGroupTitle, groupTitleWithEmoji, localGroupTitle, startAutomaticGroupTitles } from '../../src/renderer/features/tabs/groups/automatic-group-title'
import { TabWorkspaceModel } from '../../src/renderer/features/tabs/workspace/tab-workspace-model'
import { nativeMetadataForGroup, parseTabGroupsSnapshot, restoreTabGroupsFromSnapshot, serializeTabGroupsSnapshot } from '../../src/renderer/features/tabs/groups/tab-groups'
import { dispatchNativeBrowserShellIntent, type DispatchNativeBrowserShellIntentInput } from '../../src/renderer/features/native-shell/native-browser-shell-intents'
import { RendererProjectCommandService, type RendererProjectCommandRuntimeContext } from '../../src/renderer/features/tabs/runtime/renderer-project-command-service'

async function waitForNaming(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i++) { if (check()) return; await delay(2) }
  assert.fail('Expected naming state was not reached')
}

function fixture(options?: Parameters<TabWorkspaceModel['createGroup']>[1]) {
  const model = new TabWorkspaceModel()
  const transactions: BrowserShellElectronWebContentsTabTransaction[] = []
  let nativeGroup: Record<string, unknown> | undefined
  const states = [
    { id: 1, url: 'https://example.com/hiking?secret=never-send', title: 'Hiking Equipment', loading: false, groupId: -1 },
    { id: 2, url: 'https://example.org/hiking#private', title: 'Hiking Trails', loading: false, groupId: -1 },
  ]
  const snapshot = () => ({ revision: 1, layoutRevision: 1, ids: [1, 2], activeTabId: 1, states, groups: nativeGroup ? [nativeGroup] : [] })
  model.bindNativeCapabilities({
    resolveLiveNativeGroupId: () => 9,
    applyTransaction: (transaction: BrowserShellElectronWebContentsTabTransaction) => {
      transactions.push(transaction)
      for (const operation of transaction.operations) {
        if (operation.type === 'groupTabs') {
          nativeGroup = { groupId: 9, title: operation.options?.title, metadata: operation.options?.metadata }
          states[0].groupId = 9
        }
      }
      return { snapshot: snapshot(), groupIds: { group: 9 } }
    },
  } as unknown as Parameters<TabWorkspaceModel['bindNativeCapabilities']>[0])
  model.foldNativeCommit({ revision: 1, layoutRevision: 1, ids: [1, 2], activeTabId: 1,
    statesById: new Map(states.map((state) => [state.id, state])) })
  const created = model.createGroup(1, options)!
  assert.ok(created)
  model.publishCoherent()
  return { model, transactions, groupId: created.groupId, states }
}

test('local fallback finds shared topics or sites, without URLs', () => {
  assert.equal(localGroupTitle([{ title: 'Hiking Equipment', hostname: 'example.com' }, { title: 'Hiking Trails', hostname: 'example.org' }]), 'Hiking')
  assert.equal(localGroupTitle([{ title: 'Apple', hostname: 'example.com' }, { title: 'Orange', hostname: 'example.com' }]), 'example.com')
})

test('unnamed creation opts in; explicit default, emoji, project and agent names never opt in', () => {
  assert.equal(fixture().model.getLatest().groups.length, 1)
  for (const options of [{ name: 'Group 1' }, { name: '🗺️ Travel' }, { projectId: 'p' }, { kind: 'agent' as const }, { managed: true }]) {
    const { model, groupId } = fixture(options)
    assert.equal(model.canAutomaticallyNameGroup(groupId), false)
  }
})

test('suggestion commits through native updateTabGroup and preserves other metadata', async () => {
  const { model, transactions, groupId } = fixture()
  const before = model.getLatest().groups[0]
  const stop = startAutomaticGroupTitles(model, { debounceMs: 0, generate: async () => '🥾 Hiking' })
  try {
    await delay(15)
    const renamed = model.getLatest().groups[0]
    assert.equal(renamed.name, '🥾 Hiking')
    const { nameGeneration, ...renamedMetadata } = renamed
    assert.equal(nameGeneration, 1)
    assert.deepEqual({ ...renamedMetadata, name: before.name }, before)
    assert.equal(model.canAutomaticallyNameGroup(groupId), true)
    assert.deepEqual(model.automaticallyNamedGroupTabIds(groupId), before.tabIds)
    const op = transactions.at(-1)?.operations[0]
    assert.equal(op?.type, 'updateTabGroup')
    if (op?.type === 'updateTabGroup') assert.equal(op.properties.title, '🥾 Hiking')
  } finally { stop() }
})

for (const change of ['manual', 'native-rename', 'same-default', 'membership', 'navigation', 'closed', 'dispose'] as const) {
  test(`late suggestion is discarded after ${change}`, async () => {
    const { model, groupId, states } = fixture()
    let finish!: (title: string) => void
    const request = new Promise<string>((resolve) => { finish = resolve })
    const stop = startAutomaticGroupTitles(model, { debounceMs: 0, generate: () => request })
    await delay(5)
    const group = model.getLatest().groups[0]
    if (change === 'manual' || change === 'same-default') model.renameGroup(groupId, change === 'manual' ? '🧭 My Plan' : group.name)
    if (change === 'native-rename') model.foldWorkspaceChange({ groups: [{ ...group, name: '🧭 Native Rename' }] })
    if (change === 'membership') model.foldWorkspaceChange({ groups: [{ ...group, tabIds: [1, 2] }] })
    if (change === 'navigation') {
      model.foldNativeCommit({ revision: 2, layoutRevision: 1, ids: [1, 2], activeTabId: 1,
        statesById: new Map([[1, { ...states[0], url: 'https://different.example/' }], [2, states[1]]]) })
    }
    if (change === 'closed') model.foldWorkspaceChange({ groups: [] })
    if (change === 'dispose') stop()
    // Resolve before another subscriber notification: commit-time validation is
    // required even if the latest native state has not reached React yet.
    finish('STALE')
    await Promise.resolve()
    await Promise.resolve()
    stop()
    assert.notEqual(model.getLatest().groups[0]?.name, 'STALE')
  })
}

test('membership changes cancel the old request and name the new complete group', async () => {
  const { model } = fixture()
  const calls: Array<{ finish: (value: string) => void; signal: AbortSignal; titles: string[] }> = []
  const stop = startAutomaticGroupTitles(model, { debounceMs: 0, generate: (tabs, signal) => new Promise((finish) => {
    calls.push({ finish, signal, titles: tabs.map((tab) => tab.title) })
  }) })
  try {
    await delay(5)
    const group = model.getLatest().groups[0]
    model.foldWorkspaceChange({ groups: [{ ...group, tabIds: [1, 2] }] })
    await delay(5)
    assert.equal(calls[0].signal.aborted, true)
    assert.deepEqual(calls[1].titles, ['Hiking Equipment', 'Hiking Trails'])
    calls[1].finish('Hiking')
    calls[0].finish('Equipment')
    await delay(5)
    assert.equal(model.getLatest().groups[0].name, '🌐 Hiking')
  } finally { stop() }
})

test('restored groups and internal pages are not sent to a model', async () => {
  const { model, states } = fixture()
  model.foldNativeCommit({ revision: 2, layoutRevision: 1, ids: [1, 2], activeTabId: 1,
    statesById: new Map([[1, { ...states[0], url: 'radius://chat/private' }], [2, states[1]]]) })
  let calls = 0
  const stop = startAutomaticGroupTitles(model, { debounceMs: 0, generate: async () => { calls++; return 'bad' } })
  await delay(5)
  stop()
  assert.equal(calls, 0)
  const restored = new TabWorkspaceModel()
  restored.foldWorkspaceChange({ groups: model.getLatest().groups })
  assert.equal(restored.canAutomaticallyNameGroup(model.getLatest().groups[0].id), false)
})

test('unavailable/downloadable model uses local fallback and never hosted chat naming', async () => {
  const globals = globalThis as { LanguageModel?: unknown; window?: unknown }
  const previous = { LanguageModel: globals.LanguageModel, window: globals.window }
  try {
    globals.window = { browserShell: { generateChatTitle: () => { throw Error('must not send tab metadata') } } }
    for (const availability of ['unavailable', 'downloadable']) {
      globals.LanguageModel = { availability: async () => availability, create: () => { throw Error('must not download') } }
      assert.equal(await generateGroupTitle([{ title: 'Hiking', hostname: 'example.com' }], new AbortController().signal), '🌐 Hiking')
    }
  } finally { Object.assign(globals, previous) }
})

test('hosted metadata uses native identities, composes separate name and emoji results, and does not send renderer titles', async () => {
  const globals = globalThis as { LanguageModel?: unknown; window?: unknown }
  const previous = { LanguageModel: globals.LanguageModel, window: globals.window }
  const requests: Array<Record<string, unknown>> = []
  try {
    globals.LanguageModel = { availability: () => { throw Error('Hosted success needs no local model') } }
    globals.window = { browserShell: {
      generateTabGroupMetadata: async (request: Record<string, unknown>) => {
        requests.push(request)
        return { title: '🥾 Hiking Plans', emoji: '🧑🏽‍🚀' }
      },
      cancelTabGroupMetadata: () => {},
    } }
    const title = await generateGroupTitle([{ title: 'Never transmit renderer payload', hostname: 'example.com' }],
      new AbortController().signal, { tabIds: [1, 2], nativeGroupId: 9 })
    assert.equal(title, '🧑🏽‍🚀 Hiking Plans')
    assert.deepEqual(requests[0].tabIds, [1, 2])
    assert.equal(requests[0].nativeGroupId, 9)
    assert.equal(typeof requests[0].requestId, 'string')
    assert.equal('tabs' in requests[0], false)
    assert.equal(JSON.stringify(requests).includes('Never transmit'), false)
  } finally { Object.assign(globals, previous) }
})

test('hosted name and emoji failures fall back independently without accepting prose as an emoji', async () => {
  const globals = globalThis as { LanguageModel?: unknown; window?: unknown }
  const previous = { LanguageModel: globals.LanguageModel, window: globals.window }
  let result: { title: string | null; emoji: string | null } = { title: 'Good Name', emoji: 'a hiking boot 🥾' }
  try {
    globals.LanguageModel = undefined
    globals.window = { browserShell: {
      generateTabGroupMetadata: async () => result,
      cancelTabGroupMetadata: () => {},
    } }
    const tabs = [{ title: 'Hiking', hostname: 'example.com' }]
    const context = { tabIds: [1], nativeGroupId: 9 }
    assert.equal(await generateGroupTitle(tabs, new AbortController().signal, context), '🌐 Good Name')
    for (const emoji of ['🇯🇵', '1️⃣', '🧑🏽‍🚀']) {
      result = { title: null, emoji }
      assert.equal(await generateGroupTitle(tabs, new AbortController().signal, context), `${emoji} Hiking`)
    }
  } finally { Object.assign(globals, previous) }
})

test('cancellation aborts the hosted work and late remote results cannot leak through', async () => {
  const globals = globalThis as { window?: unknown }
  const previous = globals.window
  let finish!: (value: { title: string; emoji: string }) => void
  let requestId: string | undefined
  const cancelled: string[] = []
  try {
    globals.window = { browserShell: {
      generateTabGroupMetadata: (request: { requestId: string }) => {
        requestId = request.requestId
        return new Promise(resolve => { finish = resolve })
      },
      cancelTabGroupMetadata: (id: string) => cancelled.push(id),
    } }
    const controller = new AbortController()
    const pending = generateGroupTitle([{ title: 'Local', hostname: 'example.com' }], controller.signal,
      { tabIds: [1], nativeGroupId: 9 })
    controller.abort()
    assert.equal(await pending, '🌐 Local')
    assert.deepEqual(cancelled, [requestId])
    finish({ title: 'STALE', emoji: '🥾' })
  } finally { globals.window = previous }
})

test('product lifecycle stays pending for the combined hosted response and manual rename cancels it', async () => {
  const globals = globalThis as { window?: unknown }
  const previous = globals.window
  let finish!: (value: { title: string; emoji: string }) => void
  const requests: Array<{ requestId: string; tabIds: number[]; nativeGroupId: number }> = []
  const cancelled: string[] = []
  const { model, groupId } = fixture()
  globals.window = { browserShell: {
    generateTabGroupMetadata: (request: typeof requests[number]) => {
      requests.push(request)
      return new Promise(resolve => { finish = resolve })
    },
    cancelTabGroupMetadata: (id: string) => cancelled.push(id),
  } }
  const stop = startAutomaticGroupTitles(model, { debounceMs: 0 })
  try {
    await delay(10)
    assert.equal(requests.length, 1)
    assert.deepEqual(requests[0].tabIds, [1])
    assert.equal(requests[0].nativeGroupId, 9)
    assert.equal(model.getLatest().groups[0].nameLoading, true)
    model.renameGroup(groupId, 'My Name')
    await delay(5)
    assert.deepEqual(cancelled, [requests[0].requestId])
    finish({ title: 'Late Hosted Name', emoji: '🥾' })
    await delay(5)
    assert.equal(model.getLatest().groups[0].name, 'My Name')
    assert.equal(model.getLatest().groups[0].nameLoading, undefined)
  } finally { stop(); globals.window = previous }
})

test('automatic native rejection preserves eligibility; a later commit can retry', () => {
  const { model, groupId } = fixture()
  let fail = true
  model.bindNativeCapabilities({
    resolveLiveNativeGroupId: () => 9,
    applyTransaction: () => { if (fail) throw Error('native rejection'); return {} },
  } as unknown as Parameters<TabWorkspaceModel['bindNativeCapabilities']>[0])
  assert.equal(model.renameGroup(groupId, '🌐 Hiking', { automatic: true }), null)
  assert.equal(model.canAutomaticallyNameGroup(groupId), true)
  assert.equal(model.getLatest().groups[0].name, 'Group 1')
  fail = false
  assert.ok(model.renameGroup(groupId, '🌐 Hiking', { automatic: true }))
  assert.equal(model.canAutomaticallyNameGroup(groupId), true)
})

test('automatic naming cannot mutate a group whose native binding disappeared', () => {
  const { model, groupId } = fixture()
  model.bindNativeCapabilities({ resolveLiveNativeGroupId: () => null } as unknown as Parameters<TabWorkspaceModel['bindNativeCapabilities']>[0])
  assert.equal(model.renameGroup(groupId, '🌐 Detached', { automatic: true }), null)
  assert.equal(model.getLatest().groups[0].name, 'Group 1')
})

test('available on-device constructor gets bounded title/site data and supplies an emoji', async () => {
  const globals = globalThis as { LanguageModel?: unknown }
  const previous = globals.LanguageModel
  const prompts: unknown[] = []
  let destroyed = false
  globals.LanguageModel = class {
    static async availability() { return 'available' }
    static async create() { return {
      prompt: async (input: unknown) => { prompts.push(input); return '🥾 Hiking' },
      destroy: () => { destroyed = true },
    } }
  }
  try {
    assert.equal(await generateGroupTitle([{ title: 'Hiking Trails', hostname: 'example.com' }], new AbortController().signal), '🥾 Hiking')
    assert.match(JSON.stringify(prompts), /Hiking Trails/)
    const manyTabs = Array.from({ length: 8 }, (_, index) => ({
      title: `Tab ${index} ` + 'x'.repeat(113), hostname: `site-${index}.example.com`,
    }))
    await generateGroupTitle(manyTabs, new AbortController().signal)
    const prompt = JSON.stringify(prompts.at(-1))
    for (const tab of manyTabs) assert.ok(prompt.includes(tab.hostname), `missing ${tab.hostname}`)
    assert.equal(destroyed, true)
  } finally { globals.LanguageModel = previous }
})

function membership(model: TabWorkspaceModel, ids: number[], revision: number) {
  const snapshot = model.getLatest()
  const states = new Map(snapshot.statesById)
  for (const id of ids) if (!states.has(id)) states.set(id, {
    ...snapshot.statesById.values().next().value!,
    id, url: `https://example.com/${id}`, title: `Hiking ${id}`, loading: false,
  })
  model.foldNativeCommit({ revision, layoutRevision: 1, ids: [...states.keys()], activeTabId: 1, statesById: states }, {
    groups: [{ ...snapshot.groups[0], tabIds: ids }],
  })
}

test('names stay stable through navigation, title/loading changes, reorders and removals; three new present members refresh', async () => {
  const { model } = fixture()
  let calls = 0
  const stop = startAutomaticGroupTitles(model, { debounceMs: 0, generate: async () => `🥾 Trip ${++calls}` })
  try {
    await delay(10)
    assert.equal(calls, 1)
    for (const state of [
      { url: 'https://other.example/', title: 'Other', loading: true },
      { url: 'https://other.example/', title: 'New title', loading: false },
    ]) {
      const snapshot = model.getLatest()
      model.foldNativeCommit({ revision: snapshot.nativeRevision + 1, layoutRevision: 1, ids: [1, 2], activeTabId: 1,
        statesById: new Map([[1, { ...snapshot.statesById.get(1)!, ...state }], [2, snapshot.statesById.get(2)!]]) })
      await delay(5)
    }
    membership(model, [1, 2, 3], 4) // two new members, below threshold
    await delay(5)
    membership(model, [3, 2, 1], 5) // reorder
    await delay(5)
    membership(model, [3, 2], 6) // remove original member
    await delay(5)
    membership(model, [3, 2, 1], 7) // re-add original: still only two new IDs
    await delay(5)
    assert.equal(calls, 1)
    assert.equal(model.getLatest().groups[0].name, '🥾 Trip 1')
    membership(model, [3, 2, 1, 4], 8)
    await delay(10)
    assert.equal(calls, 2)
    assert.equal(model.getLatest().groups[0].name, '🥾 Trip 2')
    membership(model, [1, 2, 3, 4, 5, 6], 9)
    await delay(5)
    assert.equal(calls, 2, 'successful rename resets the membership baseline')
    membership(model, [1, 2, 3, 4, 5, 6, 7], 10)
    await delay(10)
    assert.equal(calls, 3)
  } finally { stop() }
})

test('every qualifying membership refresh publishes a fresh pending lifetime, including repeated identical results', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { model, groupId, transactions } = fixture()
  const requests: Array<{ finish: (title: string) => void; signal: AbortSignal }> = []
  const loading: boolean[] = [false]
  const unsubscribe = model.subscribe(() => {
    const next = Boolean(model.getLatest().groups[0].nameLoading)
    if (next !== loading.at(-1)) loading.push(next)
  })
  const flush = async () => { for (let i = 0; i < 4; i++) await Promise.resolve() }
  const stop = startAutomaticGroupTitles(model, { generate: (_tabs, signal) =>
    new Promise<string>((finish) => { requests.push({ finish, signal }) }),
  })
  try {
    for (let cycle = 0; cycle < 3; cycle++) {
      if (cycle > 0) {
        const baseline = [...model.automaticallyNamedGroupTabIds(groupId)!]
        const nextId = Math.max(...baseline) + 1
        const belowThreshold = [...baseline, nextId, nextId + 1]
        membership(model, belowThreshold, cycle * 10)
        await flush()
        context.mock.timers.tick(350)
        await flush()
        assert.equal(requests.length, cycle, 'two new members cannot start naming')
        assert.equal(model.getLatest().groups[0].nameLoading, undefined)
        membership(model, [...belowThreshold, nextId + 2], cycle * 10 + 1)
      }
      await flush()
      assert.equal(model.getLatest().groups[0].nameLoading, true)
      context.mock.timers.tick(349)
      await flush()
      assert.equal(requests.length, cycle, 'pending begins during the real coalescing interval')
      context.mock.timers.tick(1)
      await flush()
      assert.equal(requests.length, cycle + 1)
      assert.equal(requests[cycle].signal.aborted, false)
      // A repeated suggestion is still a completed naming attempt: record the
      // new baseline, clear loading, and allow the next three additions.
      requests[cycle].finish('🥾 Hiking')
      await flush()
      assert.equal(model.getLatest().groups[0].name, '🥾 Hiking')
      assert.equal(model.getLatest().groups[0].nameLoading, undefined)
      assert.equal(model.getLatest().groups[0].nameGeneration, cycle + 1,
        'only a successful automatic commit authorizes a resolved-name reveal')
      assert.deepEqual(model.automaticallyNamedGroupTabIds(groupId), model.getLatest().groups[0].tabIds)
    }
    assert.deepEqual(loading, [false, true, false, true, false, true, false])
    assert.equal(transactions.filter(transaction => transaction.label === 'workspace.rename-group').length, 3)
  } finally { stop(); unsubscribe() }
})

test('native product rename chain fences unchanged generated text before three new members, with one native write', async () => {
  const { model, groupId, transactions } = fixture()
  const service = new RendererProjectCommandService(undefined, undefined, () => ({
    preserveActiveStreamingChat: false, projectsById: {}, tabExtrasById: {},
  }))
  // This is the same workspace adapter wired by RendererTabContentRuntimeService;
  // its existing project-context test independently checks that production wiring.
  // NativeBrowserManualGroupRenameTests checks the Swift binding -> product edge.
  const unbind = service.bind({}, () => ({
    tabGroups: model.getLatest().groups,
    renameNativeTabGroup: (id: string, name: string) => Boolean(model.renameGroup(id, name)),
  }) as RendererProjectCommandRuntimeContext)
  let calls = 0
  const stop = startAutomaticGroupTitles(model, { debounceMs: 0, generate: async () => {
    calls++
    return '🥾 Hiking'
  } })
  try {
    await delay(10)
    const name = model.getLatest().groups[0].name
    assert.equal(name, '🥾 Hiking')
    assert.equal(model.canAutomaticallyNameGroup(groupId), true)
    const before = transactions.length
    const outcome = await dispatchNativeBrowserShellIntent({
      intent: { action: 'group-command', command: 'rename-group', groupId, value: name },
      actions: { tabGroups: model.getLatest().groups, renameTabGroup: service.renameTabGroup },
    } as unknown as DispatchNativeBrowserShellIntentInput)
    assert.equal(outcome.status, 'accepted')
    assert.equal(transactions.length - before, 1, 'only the product transaction writes native metadata')
    assert.equal(transactions.at(-1)?.operations[0]?.type, 'updateTabGroup')
    assert.equal(model.canAutomaticallyNameGroup(groupId), false)
    membership(model, [1, 2, 3, 4], 2)
    await delay(10)
    assert.equal(calls, 1, 'three new members must not restart an explicitly submitted name')
    assert.equal(model.getLatest().groups[0].name, name)
    assert.equal(model.getLatest().groups[0].nameLoading, undefined)
    assert.equal(transactions.length - before, 1)
  } finally { stop(); unbind() }
})

for (const name of ['Group 1', '🧑🏽‍🚀', '🇯🇵']) {
  test(`manual ${name} is permanently fenced, including during a pending refresh`, async () => {
    const { model, groupId } = fixture()
    let resolve!: (title: string) => void
    let calls = 0
    const stop = startAutomaticGroupTitles(model, { debounceMs: 0, generate: async () => {
      if (++calls === 1) return '🥾 Hiking'
      return new Promise<string>((finish) => { resolve = finish })
    } })
    try {
      await waitForNaming(() => model.getLatest().groups[0].nameGeneration === 1)
      membership(model, [1, 2, 3, 4], 2)
      await waitForNaming(() => typeof resolve === 'function')
      assert.equal(model.getLatest().groups[0].nameLoading, true)
      model.renameGroup(groupId, name)
      assert.equal(model.getLatest().groups[0].nameLoading, undefined)
      assert.equal(model.getLatest().groups[0].nameGeneration, undefined, 'manual edits cancel any completion reveal')
      resolve('STALE')
      membership(model, [1, 2, 3, 4, 5, 6, 7], 3)
      await delay(10)
      assert.equal(calls, 2)
      assert.equal(model.getLatest().groups[0].name, name)
      assert.equal(model.canAutomaticallyNameGroup(groupId), false)
    } finally { stop() }
  })
}

test('a removed new member no longer counts; reorder does not restart a pending request', async () => {
  const { model } = fixture()
  let calls = 0
  let resolve!: (title: string) => void
  const stop = startAutomaticGroupTitles(model, { debounceMs: 0, generate: async () => {
    if (++calls === 1) return '🥾 Hiking'
    return new Promise<string>((finish) => { resolve = finish })
  } })
  try {
    await delay(10)
    membership(model, [1, 2, 3], 2)
    membership(model, [1, 2], 3)
    membership(model, [1, 2, 4], 4)
    await delay(5)
    assert.equal(calls, 1)
    membership(model, [1, 2, 4, 5], 5)
    await delay(5)
    membership(model, [5, 4, 2, 1], 6)
    await delay(5)
    assert.equal(calls, 2)
    resolve('🥾 New trip')
    await delay(5)
    assert.equal(model.getLatest().groups[0].name, '🥾 New trip')
  } finally { stop() }
})

test('rejected native writes clear loading and do not retry on presentation publishes', async () => {
  const { model, groupId } = fixture()
  let attempts = 0
  let fail = true
  model.bindNativeCapabilities({ resolveLiveNativeGroupId: () => 9, applyTransaction: () => {
    attempts++
    if (fail) throw Error('rejected')
    return {}
  } } as unknown as Parameters<TabWorkspaceModel['bindNativeCapabilities']>[0])
  const stop = startAutomaticGroupTitles(model, { debounceMs: 0, generate: async () => '🥾 Hiking' })
  try {
    await delay(10)
    for (let i = 0; i < 5; i++) {
      model.foldWorkspaceChange({ groups: [...model.getLatest().groups] })
      await delay(5)
    }
    assert.equal(attempts, 1)
    assert.equal(model.getLatest().groups[0].nameLoading, undefined)
    assert.equal(model.canAutomaticallyNameGroup(groupId), true)
    fail = false
    membership(model, [1], 2)
    await delay(10)
    assert.equal(attempts, 2)
    assert.equal(model.getLatest().groups[0].name, '🥾 Hiking')
  } finally { stop() }
})

test('pending presentation clears on private-window switch, disposal and generation failure', async () => {
  const { model } = fixture()
  let signal!: AbortSignal
  const stop = startAutomaticGroupTitles(model, { debounceMs: 0, generate: async (_tabs, abort) => {
    signal = abort
    return new Promise<string>(() => {})
  } })
  await delay(5)
  assert.equal(model.getLatest().groups[0].nameLoading, true)
  stop()
  assert.equal(signal.aborted, true)
  assert.equal(model.getLatest().groups[0].nameLoading, undefined)
  const stopPrivate = startAutomaticGroupTitles(model, { privateWindow: true, debounceMs: 0,
    generate: async () => { assert.fail('private metadata must not be named') } })
  await delay(5)
  stopPrivate()
  assert.equal(model.getLatest().groups[0].name, 'Group 1')
  const stopFailure = startAutomaticGroupTitles(model, { debounceMs: 0, generate: async () => { throw Error('unavailable') } })
  await delay(10)
  stopFailure()
  assert.equal(model.getLatest().groups[0].nameLoading, undefined)
  assert.equal(model.getLatest().groups[0].name, '🌐 Hiking Equipment')
})

test('emoji-only labels, flags, keycaps and ZWJ sequences survive the 48-grapheme bound', () => {
  const segment = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  for (const emoji of ['🧑🏽‍🚀', '🇯🇵', '1️⃣', '🏳️‍🌈', '🗺️']) {
    assert.equal(groupTitleWithEmoji(emoji), emoji)
    const title = groupTitleWithEmoji(`${emoji} ${'e\u0301'.repeat(60)}`)
    assert.equal([...segment.segment(title)].length, 48)
    assert.equal(title, `${emoji} ${'e\u0301'.repeat(46)}`)
    assert.equal(boundGroupTitle(emoji.repeat(49)), emoji.repeat(48))
  }
})

test('older IDs newly added to a large group have priority within eight model records', async () => {
  const { model } = fixture()
  membership(model, [10, 11, 12, 13, 14, 15, 16, 17, 18, 19], 2)
  const prompts: string[][] = []
  const stop = startAutomaticGroupTitles(model, { debounceMs: 0, generate: async (tabs) => {
    prompts.push(tabs.map((tab) => tab.title))
    return '🥾 Hiking'
  } })
  try {
    await delay(10)
    membership(model, [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 4, 5, 6], 3)
    await delay(10)
    assert.equal(prompts.length, 2)
    assert.equal(prompts[1].length, 8)
    assert.deepEqual(prompts[1].slice(0, 3), ['Hiking 4', 'Hiking 5', 'Hiking 6'])
  } finally { stop() }
})

test('loading and automatic eligibility are never persisted or restored', () => {
  const { model, groupId, states } = fixture()
  model.setGroupNameLoading(groupId, true)
  const group = model.getLatest().groups[0]
  assert.equal(group.nameLoading, true)
  group.nameGeneration = 2
  assert.equal(JSON.stringify(nativeMetadataForGroup(group)).includes('nameLoading'), false)
  assert.equal(JSON.stringify(nativeMetadataForGroup(group)).includes('nameGeneration'), false)
  const snapshot = serializeTabGroupsSnapshot(states.map((state) => ({ ...state, tabId: state.id })), [group], 1)
  assert.equal(JSON.stringify(snapshot).includes('nameLoading'), false)
  assert.equal(JSON.stringify(snapshot).includes('nameGeneration'), false)
  const parsed = parseTabGroupsSnapshot(JSON.stringify(snapshot))!
  const restored = restoreTabGroupsFromSnapshot(parsed, [1, 2])
  assert.equal(restored[0].nameLoading, undefined)
  assert.equal(restored[0].nameGeneration, undefined)
  const newModel = new TabWorkspaceModel()
  newModel.foldWorkspaceChange({ groups: restored })
  assert.equal(newModel.canAutomaticallyNameGroup(groupId), false)
})

test('on-device output keeps the complete final grapheme rather than slicing a ZWJ emoji', async () => {
  const globals = globalThis as { LanguageModel?: unknown }
  const previous = globals.LanguageModel
  globals.LanguageModel = { availability: async () => 'available', create: async () => ({
    prompt: async () => `🧑🏽‍🚀 ${'🗺️'.repeat(60)}`, destroy: () => {},
  }) }
  try {
    const title = await generateGroupTitle([{ title: 'Travel', hostname: 'example.com' }], new AbortController().signal)
    assert.equal(title, `🧑🏽‍🚀 ${'🗺️'.repeat(46)}`)
  } finally { globals.LanguageModel = previous }
})
