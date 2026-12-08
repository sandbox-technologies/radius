import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import * as contracts from '../../src/shared/browser-runtime/window-session'
import type { BrowserWindowSession } from '../../src/main/browser-runtime/window-session'

function fixture() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const frame = { url: 'radius://trusted-shell' }
  const sender = Object.assign(new EventEmitter(), { id: 5, mainFrame: frame, isDestroyed: () => false, send() {} })
  const window = { webContents: sender }
  const commands: unknown[] = []
  let subscriptions = 0
  const session = { subscribe: () => { subscriptions++; return () => { subscriptions-- } },
    getSnapshot: () => ({ revision: 1 }), execute: async (command: unknown) => { commands.push(command); return { accepted: true } } }
  const file = resolve(import.meta.dirname, '../../src/main/browser-runtime/window-session-ipc.ts')
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} as typeof import('../../src/main/browser-runtime/window-session-ipc') }
  runInNewContext(compiled, { module, exports: module.exports,
    require: (id: string) => {
      if (id === 'electron') return { BrowserWindow: { fromWebContents: (value: unknown) => value === sender ? window : null },
        ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) } }
      if (id === '@shared/browser-runtime/window-session') return contracts
      throw new Error(`Unexpected IPC dependency: ${id}`)
    },
  }, { filename: file })
  module.exports.registerWindowSessionIpc((_window, url) => url === 'radius://trusted-shell' ? session as unknown as BrowserWindowSession : null)
  const event = { sender, senderFrame: frame }
  const invoke = (channel: string, ...args: unknown[]) => {
    const handler = handlers.get(channel)
    if (!handler) throw new Error('Missing IPC handler')
    return handler(event, ...args)
  }
  return { event, invoke, sender, commands, subscriptions: () => subscriptions }
}

test('a second connection for one document replaces the first; it is not a parallel automation client', async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'product-token')
  assert.equal(f.subscriptions(), 1)
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'benchmark-token')
  assert.equal(f.subscriptions(), 1)
  const command = { type: 'capability', capability: 'tab-metadata', command: 'sync-context', argument: {} }
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'product-token', command), /Detached window client/)
  await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'benchmark-token', command)
  f.invoke(contracts.WINDOW_SESSION_DISCONNECT, 'product-token')
  assert.equal(f.subscriptions(), 1, 'Stale disconnect must not tear down the replacement')
  f.invoke(contracts.WINDOW_SESSION_DISCONNECT, 'benchmark-token')
  assert.equal(f.subscriptions(), 0)
  assert.deepEqual(f.commands, [command])
})

test('selection and navigation IPC preserve explicit fences and reject malformed revisions', async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  for (const command of [{ type: 'select', target: { kind: 'tab', tabId: 7 } }, { type: 'navigate', tabId: 7, url: 'about:blank' }]) {
    await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { ...command, expectedRevision: 4 })
    assert.deepEqual(f.commands.at(-1), { ...command, expectedRevision: 4 })
    for (const expectedRevision of [-1, 1.5, NaN, '4', null]) {
      assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { ...command, expectedRevision }), /Invalid/)
    }
  }
  assert.equal(f.commands.length, 2)
})

test('selection IPC accepts semantic targets only and cannot authorize detached or replacement documents', async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  for (const target of [{ kind: 'tab', tabId: 7, cellId: 'pane' }, { kind: 'next' },
    { kind: 'previous' }, { kind: 'last' }, { kind: 'index', index: 3 }]) {
    await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'select', target, focus: 'preserve' })
  }
  for (const target of [null, {}, [], { kind: 'tab', tabId: 0 }, { kind: 'tab', tabId: 2 ** 32 },
    { kind: 'tab', tabId: 7, cellId: '' }, { kind: 'tab', tabId: 7, cellId: 'a'.repeat(257) },
    { kind: 'tab', tabId: 7, materialize: true }, { kind: 'next', tabId: 7 }, { kind: 'index', index: -1 }]) {
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'select', target }), /Invalid/)
  }
  const command = { type: 'select', target: { kind: 'next' } }
  for (const extra of [{ focus: true }, { focus: 'chat-composer' }, { activeTabId: 7 }, { layout: {} }]) {
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { ...command, ...extra }), /Invalid/)
  }
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'detached', command), /Detached/)
  f.event.senderFrame = { url: f.sender.mainFrame.url }
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', command), /owning window/)
  assert.equal(f.commands.length, 5)
})

test('address IPC carries native push/replace intent, never renderer history or loading state', async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  for (const extra of [{}, { tabId: 7 }, { replaceCurrentEntry: true, focus: 'preserve' }, { tabId: 7, focus: 'content' }]) {
    await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'navigate', url: 'about:blank', ...extra })
  }
  for (const extra of [{ tabId: 0 }, { tabId: 2 ** 32 + 7 }, { tabId: null }, { tabId: '7' },
    { replaceCurrentEntry: 'true' }, { replaceCurrentEntry: null }, { focus: 'page' }, { loading: true }, { url: '' }]) {
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'navigate', url: 'about:blank', ...extra }), /Invalid navigation/)
  }
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'detached', { type: 'navigate', url: 'about:blank' }), /Detached/)
  assert.equal(f.commands.length, 4)
})

test('reload policy accepts only boolean cache flags and requires the owning document token', async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  for (const type of ['reload', 'reload-or-stop']) {
    await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type, tabId: 7, ignoreCache: true })
    for (const ignoreCache of [null, 1, 'true', {}]) {
      assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type, tabId: 7, ignoreCache }), /Invalid reload/)
    }
    for (const tabId of [0, -1, 0.1, 2 ** 32, '7']) {
      assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type, tabId }), /Invalid reload/)
    }
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type, tabId: 7, loading: false }), /Invalid reload/)
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'detached', { type, tabId: 7 }), /Detached/)
  }
  assert.equal(f.commands.length, 2)
})

test('active navigation cannot carry a renderer-selected target or loading decision', async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  for (const action of ['back', 'forward', 'reload-or-stop']) {
    await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'navigate-active', action })
  }
  for (const extra of [{ tabId: 7 }, { loading: false }, { action: 'navigate' }, { ignoreCache: 'true' }]) {
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', {
      type: 'navigate-active', action: 'reload-or-stop', ...extra,
    }), /Invalid active navigation/)
  }
  assert.equal(f.commands.length, 3)
})

test('renderer raw transactions still require a model fence, including weights-only plans', async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  const operations = [{ type: 'setSplitSizes', anchorWcId: 42, splitId: 'split', sizes: [0.6, 0.4], expectedLayoutRevision: 7 }]
  for (const expectedRevision of [undefined, null, '8', -1, NaN]) {
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', {
      type: 'transaction', plan: { expectedRevision, operations },
    }), /Invalid transaction/)
  }
  assert.deepEqual(f.commands, [])
  await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', {
    type: 'transaction', plan: { expectedRevision: 8, operations },
  })
  assert.equal(f.commands.length, 1)
})

test('semantic open validates only wire targets and fences, retaining native ownership of placement', async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  for (const placement of [{ afterTabId: 7 }, { groupId: 4 }, { splitTabId: 7, direction: 'up' },
    { splitTabId: 7, direction: 'left', size: 0.3, activeTab: 'anchor' }]) {
    await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', {
      type: 'open', url: 'about:blank', placement, expectedRevision: 10,
    })
  }
  for (const placement of [null, [], {}, { afterTabId: 0 }, { afterTabId: 1.5 },
    { groupId: 2 ** 32 + 4 }, { afterTabId: 7, groupId: 4 }, { splitTabId: 7 },
    { splitTabId: 7, direction: 'diagonal' }, { groupId: 4, nextActiveTabId: 7 },
    ...[0, 1, NaN, null, '0.3'].map(size => ({ splitTabId: 7, direction: 'right', size })),
    { splitTabId: 7, direction: 'up', activeTab: 'target' }]) {
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', {
      type: 'open', placement, expectedRevision: 10,
    }), /Invalid/)
  }
  for (const expectedRevision of [undefined, -1, 1.5, NaN, 2 ** 53, '10']) {
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', {
      type: 'open', placement: { afterTabId: 7 }, expectedRevision,
    }), /Invalid/)
  }
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', {
    type: 'open', partition: 'renderer-controlled',
  }), /Invalid/)
  assert.equal(f.commands.length, 4)
})

test('group collapse requires an owned document subscription and a valid native group identity', async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'toggle-group-collapsed', groupId: 7 })
  for (const groupId of [0, -1, 0.5, NaN, '7', undefined]) {
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'toggle-group-collapsed', groupId }), /Invalid/)
  }
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'detached', { type: 'toggle-group-collapsed', groupId: 7 }), /Detached/)
  f.event.senderFrame = { url: f.sender.mainFrame.url }
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'toggle-group-collapsed', groupId: 7 }), /owning window/)
  assert.deepEqual(f.commands, [{ type: 'toggle-group-collapsed', groupId: 7 }])
})

test('UI clients cannot impersonate a native page-close request to suppress undo policy', () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'close-page', tabId: 7 }), /Invalid tab command/)
  assert.deepEqual(f.commands, [])
})

test('UI split commands cannot bypass main policy through the generic native driver', () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'split-command',
    command: { type: 'split', tabId: 1, targetTabId: 2, direction: 'right', expectedRevision: 1, expectedLayoutRevision: 1 } }), /split capability/)
  assert.deepEqual(f.commands, [])
})

test('active close requires the owning document token and rejects renderer-selected targets', async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'close-active' })
  for (const extra of [{ tabId: 42 }, { activeTabId: 42 }, { nextActiveTabId: 42 }]) {
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'close-active', ...extra }), /renderer-selected/)
  }
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'detached', { type: 'close-active' }), /Detached/)
  f.event.senderFrame = { url: f.sender.mainFrame.url }
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'close-active' }), /owning window/)
  assert.deepEqual(f.commands, [{ type: 'close-active' }])
})

for (const type of ['close-other', 'close-right']) test(`${type} accepts only an owning-document anchor`, async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  const command = { type, tabId: 7 }
  await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', command)
  for (const extra of [{ tabId: 0 }, { tabId: 1.5 }, { tabId: 2 ** 32 + 7 }, { tabId: '7' }, { tabIds: [8] },
    { expectedRevision: 3 }, { nextActiveTabId: 8 }, { captureTabIds: [8] }]) {
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { ...command, ...extra }), /Invalid semantic close/)
  }
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'detached', command), /Detached/)
  f.event.senderFrame = { url: f.sender.mainFrame.url }
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', command), /owning window/)
  assert.deepEqual(f.commands, [command])
})

for (const type of ['close-outside-group', 'close-right-of-group', 'close-group']) test(`${type} rejects renderer membership, invalid groups and detached clients`, async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  const command = { type, groupId: 7 }
  await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', command)
  for (const extra of [{ groupId: 0 }, { groupId: 1.5 }, { groupId: 2 ** 32 + 7 }, { groupId: '7' },
    { tabIds: [8] }, { tabId: 8 }, { expectedRevision: 3 }, { nextActiveTabId: 8 }]) {
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { ...command, ...extra }), /Invalid semantic group close/)
  }
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'detached', command), /Detached/)
  assert.deepEqual(f.commands, [command])
})

test('cell close requires a bounded identity pair; layout-fenced batches have exactly one target', async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  const command = { type: 'close-cell', tabId: 7, cellId: 'pane' }
  await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', command)
  for (const extra of [{ tabId: 0 }, { cellId: '' }, { cellId: 'a'.repeat(257) }, { cellId: 4 }, { tabId: 1.5 }, { tabIds: [7] }]) {
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { ...command, ...extra }), /Invalid native cell/)
  }
  for (const invalid of [
    { type: 'close-tabs', tabIds: [7, 8], expectedLayoutRevision: '4' },
    { type: 'close-tabs', tabIds: [7], expectedLayoutRevision: 4 },
    { type: 'close-tabs', tabIds: [7], expectedLayoutRevision: '+4' },
  ]) assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', invalid), /Invalid close batch/)
  const batch = { type: 'close-tabs', tabIds: [7], expectedLayoutRevision: '9007199254740993' }
  await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', batch)
  assert.deepEqual(f.commands, [command, batch])
})

test('batch close accepts only bounded distinct ids and an optional native revision', async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  const command = { type: 'close-tabs', tabIds: [7, 8], expectedRevision: 4, expectedModelRevision: '9007199254740993' }
  await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', command)
  for (const invalid of [
    { tabIds: null }, { tabIds: [7, 7] }, { tabIds: [7, -1] }, { tabIds: [7.5] },
    { tabIds: Array.from({ length: 1001 }, (_, i) => i + 1) }, { expectedRevision: NaN },
    { expectedRevision: -1 }, { nextActiveTabId: 7 }, { captureTabIds: [7] },
    { expectedModelRevision: 1 }, { expectedModelRevision: '-1' }, { expectedModelRevision: '1.5' },
    { expectedModelRevision: '18446744073709551616' }, { expectedModelRevision: '9'.repeat(100) },
  ]) assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { ...command, ...invalid }), /Invalid close batch/)
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'detached', command), /Detached/)
  f.event.senderFrame = { url: f.sender.mainFrame.url }
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', command), /owning window/)
  assert.deepEqual(f.commands, [command])
})

test('materialization uses the owning window subscription and validates a native tab identity', async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'materialize', tabId: 42 })
  assert.deepEqual(f.commands, [{ type: 'materialize', tabId: 42 }])
  for (const tabId of [-1, 0, 1.5, Number.NaN, '42']) {
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'materialize', tabId }), /Invalid tab command/)
  }
  assert.equal(f.commands.length, 1)
})

test('foreign frames and detached document tokens cannot materialize a tab', () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'other-token', { type: 'materialize', tabId: 42 }), /Detached/)
  f.event.senderFrame = { url: f.sender.mainFrame.url }
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'materialize', tabId: 42 }), /owning window/)
  f.event.senderFrame = f.sender.mainFrame
  f.sender.emit('did-start-navigation', {}, 'radius://replacement', false, true)
  assert.equal(f.subscriptions(), 0)
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'materialize', tabId: 42 }), /Detached/)
  f.sender.mainFrame.url = 'radius://replacement'
  assert.equal(f.invoke(contracts.WINDOW_SESSION_CONNECT, 'replacement-token'), null)
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'replacement-token', { type: 'materialize', tabId: 42 }), /authorized/)
  assert.deepEqual(f.commands, [])
})

test('open accepts an explicit background intent but rejects non-boolean activation', async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'open', url: 'https://native.test/', active: false })
  assert.deepEqual(f.commands, [{ type: 'open', url: 'https://native.test/', active: false }])
  for (const active of [0, 1, 'false', null, {}]) {
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'open', active }), /Invalid/)
  }
  assert.equal(f.commands.length, 1)
})

test('duplicate validates native identity and activation before dispatch', async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'duplicate', tabId: 42, active: false })
  assert.deepEqual(f.commands, [{ type: 'duplicate', tabId: 42, active: false }])
  for (const tabId of [-1, 0, 1.5, Number.NaN, '42']) {
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'duplicate', tabId }), /Invalid/)
  }
  for (const active of [0, 1, 'false', null, {}]) {
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type: 'duplicate', tabId: 42, active }), /Invalid/)
  }
  assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'other-token', { type: 'duplicate', tabId: 42 }), /Detached/)
  assert.equal(f.commands.length, 1)
})

test('pin and mute updates validate native identity and boolean value before dispatch', async () => {
  const f = fixture()
  f.invoke(contracts.WINDOW_SESSION_CONNECT, 'owner-token')
  for (const type of ['set-pinned', 'set-muted']) {
    await f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type, tabId: 42, value: true })
    for (const value of [0, 1, 'true', null, undefined]) {
      assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type, tabId: 42, value }), /Invalid/)
    }
    assert.throws(() => f.invoke(contracts.WINDOW_SESSION_COMMAND, 'owner-token', { type, tabId: 0, value: true }), /Invalid/)
  }
  assert.equal(f.commands.length, 2)
})
