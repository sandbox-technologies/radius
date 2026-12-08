import assert from 'node:assert/strict'
import test from 'node:test'
import { nativeSessionSnapshot, type NativeSessionCapture } from '../../src/main/features/tabs/native-session-snapshot'
import { MAX_SESSION_FAVICONS, normalizeBrowserShellTabSessionSnapshot, tabSessionPresentation } from '../../src/shared/tabs/tab-session'

test('favicon candidates survive native and durable normalization without eight-entry truncation', () => {
  const f = fixture()
  const icons = Array.from({ length: 20 }, (_, i) => `https://example.test/icon-${i}.png`)
  Object.assign(f.window.tabs[0], { favicons: icons })
  const native = nativeSessionSnapshot(f.capture())
  assert.deepEqual(native.tabs[0].favicons, icons)
  assert.deepEqual(normalizeBrowserShellTabSessionSnapshot(native)?.tabs[0].favicons, icons)
  Object.assign(f.window.tabs[0], { favicons: Array.from({ length: MAX_SESSION_FAVICONS + 1 }, () => icons[0]) })
  assert.throws(() => nativeSessionSnapshot(f.capture()), /favicon limit/)
  assert.throws(() => normalizeBrowserShellTabSessionSnapshot({ version: 3, ...f.window }), /favicon limit/)
})

test('durable native opener keys survive persistence but are omitted from UI projections', () => {
  const f = fixture()
  const keys = { sessionKey: '43e62229-ec39-4fea-af3a-439cc983d102', openerSessionKey: '43e62229-ec39-4fea-af3a-439cc983d103' }
  Object.assign(f.window.tabs[0], keys)
  const native = nativeSessionSnapshot(f.capture())
  const durable = normalizeBrowserShellTabSessionSnapshot(native)!
  assert.equal(durable.tabs[0].sessionKey, keys.sessionKey)
  assert.equal(durable.tabs[0].openerSessionKey, keys.openerSessionKey)
  assert.equal(tabSessionPresentation(durable)!.tabs[0].sessionKey, undefined)
  assert.equal(tabSessionPresentation(durable)!.tabs[0].openerSessionKey, undefined)
  Object.assign(f.window.tabs[1], { sessionKey: keys.sessionKey })
  assert.throws(() => nativeSessionSnapshot(f.capture()), /session key/)
})

test('opaque native navigation survives durable normalization but never enters the presentation snapshot', () => {
  const f = fixture()
  const state = { pageState: 'bmF0aXZl', hasPostData: true, postId: '9223372036854775807' }
  Object.assign(f.window.tabs[0].navigationHistory.entries[0], state)
  const native = nativeSessionSnapshot(f.capture())
  const durable = normalizeBrowserShellTabSessionSnapshot(native)!
  assert.deepEqual(durable.tabs[0].navigationHistory!.entries[0], {
    url: 'https://back.test/', title: 'Back', ...state,
  })
  assert.deepEqual(tabSessionPresentation(durable)!.tabs[0].navigationHistory!.entries[0], {
    url: 'https://back.test/', title: 'Back',
  })
  assert.equal(durable.tabs[0].navigationHistory!.entries[0].pageState, state.pageState)
})

test('invalid native navigation envelopes fail closed instead of losing POST or PageState', () => {
  for (const invalid of [{ pageState: '' }, { pageState: '??==' }, { postId: '9223372036854775808' },
    { postId: '-9223372036854775809' }, { postId: '01' }, { postId: '1.5' }, { hasPostData: 'true' }]) {
    const f = fixture()
    Object.assign(f.window.tabs[0].navigationHistory.entries[0], { pageState: 'bmF0aXZl', hasPostData: true, postId: '-1' }, invalid)
    assert.throws(() => nativeSessionSnapshot(f.capture()), /navigation state/)
    assert.throws(() => normalizeBrowserShellTabSessionSnapshot({ version: 3, ...f.window }), /navigation state/)
  }
})

function fixture() {
  const window = {
    tabs: [0, 1, 2].map(index => ({
      id: `tab-${index}`, browserTabId: 100 + index, url: `https://example.test/${index}`,
      title: `Tab ${index}`, pinned: index === 0, muted: index === 1, autoDiscardable: index !== 1,
      frozen: false, discarded: false, favicons: [], restoreDisposition: index === 1 ? 'eager' : 'on-demand',
      ...(index ? { groupId: 'native-group-1', openerTabId: 'tab-0' } : {}),
      navigationHistory: { activeIndex: 1, entries: [{ url: 'https://back.test/', title: 'Back' },
        { url: `https://example.test/${index}`, title: `Tab ${index}` }, { url: 'https://forward.test/', title: 'Forward' }] },
      metadataJSON: JSON.stringify({ opaque: [index, { metadataJSON: 'not encoded' }], radius: { chat: { conversationId: `chat-${index}` } } }),
    })),
    groups: [
      { id: 'native-group-1', nativeGroupId: 1, title: 'Work', collapsed: false, preserveWhenEmpty: false,
        tabIds: ['tab-1', 'tab-2'], metadataJSON: JSON.stringify({ radius: { group: { createdAt: 7 } } }) },
      { id: 'native-group-2', nativeGroupId: 2, title: 'Empty project', collapsed: true, preserveWhenEmpty: true,
        tabIds: [], metadataJSON: JSON.stringify({ opaque: ['keep', 42], radius: { group: {
          kind: 'project-chat', projectId: '/isolated/project', savedGroupId: 'saved-project', createdAt: 123, emptyGroupOrderIndex: 0,
        } } }) },
    ],
    activeTabId: 'tab-1',
    layout: { slots: [
      { id: 'slot-a', root: { kind: 'leaf', id: 'cell-a', tabId: 'tab-0' } },
      { id: 'slot-b', metadataJSON: '{"slot":"metadata"}', root: {
        kind: 'split', id: 'split-b', axis: 'horizontal', sizes: [0.3, 0.7], metadataJSON: '{"split":"metadata"}',
        children: [{ kind: 'leaf', id: 'cell-b', tabId: 'tab-1', metadataJSON: '{"leaf":"metadata"}' },
          { kind: 'leaf', id: 'cell-c', tabId: 'tab-2' }],
      } },
    ], activeSlotId: 'slot-b', focusedCellId: 'cell-b' },
  }
  const capture = (): NativeSessionCapture => ({
    modelRevision: '9007199254740993', layoutRevision: '9', presentationRevision: '12', windowId: 9,
    flags: 0, warnings: 0, sessionJSON: JSON.stringify({ schemaVersion: 1, window }),
  })
  return { window, capture }
}

test('native capture preserves stable identities, back/forward history, opaque chat metadata and lazy policy', () => {
  const { window, capture } = fixture()
  const saved = nativeSessionSnapshot(capture())
  assert.deepEqual(saved.tabs.map(tab => tab.browserTabId), [100, 101, 102])
  assert.deepEqual(saved.tabs.map(tab => tab.navigationHistory), window.tabs.map(tab => tab.navigationHistory))
  assert.deepEqual(saved.tabs.map(tab => tab.metadata), window.tabs.map(tab => JSON.parse(tab.metadataJSON)))
  assert.equal(saved.activeTabId, 'tab-1')
  assert.equal(saved.tabs[0].pinned, true)
  assert.equal(saved.tabs[0].restoreDisposition, 'on-demand')
  assert.equal(saved.tabs[1].autoDiscardable, false)
  assert.equal(saved.tabs[1].muted, true)
  assert.equal(saved.tabs[2].openerTabId, 'tab-0')
})

test('native capture preserves durable empty project groups and every layout metadata boundary', () => {
  const { capture } = fixture()
  const saved = nativeSessionSnapshot(capture())
  assert.deepEqual(saved.groups[1].tabIds, [])
  assert.equal(saved.groups[1].createdAt, 123)
  assert.equal(saved.groups[1].savedGroupId, 'saved-project')
  assert.equal(saved.groups[1].emptyGroupOrderIndex, 0)
  assert.equal(saved.groups[1].preserveWhenEmpty, true)
  assert.deepEqual((saved.groups[1].metadata as { opaque: unknown }).opaque, ['keep', 42])
  assert.deepEqual(saved.layout?.slots[1].metadata, { slot: 'metadata' })
  const split = saved.layout!.slots[1].root
  assert.equal(split.kind, 'split')
  if (split.kind !== 'split') throw new Error('Expected split')
  assert.deepEqual(split.sizes, [0.3, 0.7])
  assert.deepEqual(split.metadata, { split: 'metadata' })
  assert.deepEqual(split.children[0].metadata, { leaf: 'metadata' })
  assert.equal(saved.layout?.activeSlotId, 'slot-b')
  assert.equal(saved.layout?.focusedCellId, 'cell-b')
})

test('Radius policy excludes owned tabs but preserves borrowed tabs and strips transient agent groups', () => {
  const { window, capture } = fixture()
  window.groups[0].metadataJSON = JSON.stringify({ radius: { group: { kind: 'agent' } } })
  const saved = nativeSessionSnapshot(capture(), new Set([100, 101]))
  assert.deepEqual(saved.tabs.map(tab => tab.browserTabId), [102])
  assert.equal(saved.tabs[0].groupId, undefined)
  assert.equal(saved.tabs[0].openerTabId, undefined)
  assert.equal(saved.activeTabId, 'tab-2')
  assert.equal(saved.groups.length, 1)
  assert.equal(saved.groups[0].name, 'Empty project')
  assert.deepEqual(saved.layout?.slots[0].root, { kind: 'leaf', id: 'cell-c', tabId: 'tab-2' })
  assert.equal(saved.layout?.focusedCellId, 'cell-c')
})

test('private and future captures fail closed, while known format limitations stay explicit', () => {
  const { capture } = fixture()
  assert.throws(() => nativeSessionSnapshot({ ...capture(), flags: 1 }), /private/)
  assert.throws(() => nativeSessionSnapshot({ ...capture(), flags: 2 }), /unsupported/)
  assert.throws(() => nativeSessionSnapshot({ ...capture(), warnings: 8 }), /warning/)
  assert.throws(() => nativeSessionSnapshot({ ...capture(), warnings: 2 ** 32 }), /warning/)
  assert.throws(() => nativeSessionSnapshot({ ...capture(), modelRevision: '1.5' }), /revision/)
  assert.throws(() => nativeSessionSnapshot({ ...capture(), modelRevision: '18446744073709551616' }), /revision/)
  assert.throws(() => nativeSessionSnapshot({ ...capture(), sessionJSON: '{"schemaVersion":2}' }), /schema/)
  assert.equal(nativeSessionSnapshot({ ...capture(), warnings: 7 }).tabs.length, 3)
})

test('malformed capture is rejected, never normalized into a lossy successful save', () => {
  for (const mutate of [
    (value: ReturnType<typeof fixture>) => { value.window.tabs[0].metadataJSON = '{' },
    (value: ReturnType<typeof fixture>) => { value.window.tabs[1].browserTabId = 100 },
    (value: ReturnType<typeof fixture>) => { value.window.tabs[1].id = 'tab-0' },
    (value: ReturnType<typeof fixture>) => { value.window.tabs[0].navigationHistory.activeIndex = 99 },
    (value: ReturnType<typeof fixture>) => { value.window.tabs[0].navigationHistory.entries = Array.from({ length: 101 }, () => ({ url: 'https://x.test/', title: '' })) },
    (value: ReturnType<typeof fixture>) => { value.window.groups[0].tabIds = ['missing'] },
    (value: ReturnType<typeof fixture>) => { value.window.groups[0].tabIds = ['tab-1'] },
    (value: ReturnType<typeof fixture>) => { value.window.activeTabId = 'missing' },
    (value: ReturnType<typeof fixture>) => { value.window.layout.slots.pop() },
    (value: ReturnType<typeof fixture>) => { value.window.layout.focusedCellId = 'split-b' },
    (value: ReturnType<typeof fixture>) => { value.window.layout.focusedCellId = 'cell-c' },
  ]) {
    const value = fixture()
    mutate(value)
    assert.throws(() => nativeSessionSnapshot(value.capture()))
  }
})
