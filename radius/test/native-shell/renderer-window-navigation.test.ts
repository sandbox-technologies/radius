import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { WindowSessionClient } from '../../src/shared/browser-runtime/window-session-client'
import { NativeWindowSession } from '../../src/renderer/browser-runtime/native-window-session'
import type { BrowserWindowCommand } from '@inspector/browser-runtime'

test('renderer navigation submits main commands without reading holder loading/history or mutating its projection', async () => {
  const commands: BrowserWindowCommand[] = []
  let unload = () => {}, fail = false
  let receipt: unknown = { accepted: true }
  const source = readFileSync(new URL('../../src/renderer/browser-runtime/window-session.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const exports = {} as typeof import('../../src/renderer/browser-runtime/window-session')
  vm.runInNewContext(code, { exports, console,
    require: (name: string) => {
      if (name === './native-window-session') return { NativeWindowSession }
      if (name === '@shared/browser-runtime/window-session-client') return { WindowSessionClient }
      throw Error('Unexpected dependency ' + name)
    }, window: {
      webContents: new Proxy({}, { get() { throw Error('Navigation must not query renderer native handles') } }),
      addEventListener(_event: string, callback: () => void) { unload = callback },
      browserShell: { windowSession: {
        connect: async () => ({ revision: 1, model: { revision: 7, layoutRevision: 3, activeTabId: 42, ids: [42, 43],
          states: [{ id: 42, loading: true }, { id: 43 }], groups: [], layout: {
            slots: [{ id: 'split', root: { kind: 'split', id: 'root', axis: 'horizontal', sizes: [0.5, 0.5],
              children: [{ kind: 'leaf', id: 'first', tabId: 42 }, { kind: 'leaf', id: 'second', tabId: 43 }] } }],
            activeSlotId: 'split', focusedCellId: 'first',
          } } }),
        subscribe: () => () => {}, disconnect: async () => {},
        command: async (_token: string, command: BrowserWindowCommand) => {
          commands.push(command)
          if (fail) throw Error('native navigation rejected')
          return receipt
        },
      } },
    },
  })
  await exports.startWindowSession()
  const snapshot = exports.getMainWindowClient().getSnapshot()
  await exports.navigateMainWindowTab('back')
  await exports.navigateMainWindowTab('forward', 43)
  await exports.navigateMainWindowTab('reload-or-stop', undefined, true)
  assert.deepEqual(JSON.parse(JSON.stringify(commands)), [
    { type: 'navigate-active', action: 'back' }, { type: 'forward', tabId: 43 },
    { type: 'navigate-active', action: 'reload-or-stop', ignoreCache: true },
  ])
  assert.equal(exports.getMainWindowClient().getSnapshot(), snapshot)
  await exports.selectMainWindowTab({ kind: 'tab', tabId: 43, cellId: 'split-pane' }, 'preserve')
  await exports.selectMainWindowTab({ kind: 'next' }, 'page')
  await exports.selectMainWindowTab({ kind: 'index', index: 2 })
  assert.deepEqual(JSON.parse(JSON.stringify(commands.slice(3))), [
    { type: 'select', target: { kind: 'tab', tabId: 43, cellId: 'split-pane' }, focus: 'preserve' },
    { type: 'select', target: { kind: 'next' }, focus: 'content' },
    { type: 'select', target: { kind: 'index', index: 2 }, focus: 'default' },
  ])
  assert.equal(exports.getMainWindowClient().getSnapshot(), snapshot, 'selection never stages an optimistic tab or layout')
  receipt = { closed: false, reason: 'beforeunload-cancelled' }
  assert.deepEqual(JSON.parse(JSON.stringify(await exports.closeMainWindowTab(42))), receipt)
  receipt = { closed: true }
  assert.deepEqual(JSON.parse(JSON.stringify(await exports.closeMainWindowTab(43))), receipt)
  receipt = { closedTabIds: [42], blockedTabIds: [43], ids: [43], activeTabId: 43,
    acceptedRevision: 8, acceptedLayoutRevision: 4,
    results: { 42: { closed: true }, 43: { closed: false, reason: 'beforeunload-cancelled' } } }
  assert.equal(await exports.closeMainWindowTabs([42, 43], { expectedRevision: 7 }), receipt)
  const count = commands.length
  await assert.rejects(exports.closeMainWindowTabs([42], { nextActiveTabId: 43 }), /successor belongs to the native model/)
  assert.equal(commands.length, count, 'reject successor overrides before dispatch')
  for (const malformed of [null, {}, { closed: 'true' }, { closed: true, reason: 1 }]) {
    receipt = malformed
    await assert.rejects(exports.closeMainWindowTab(42), /Invalid main-owned close receipt/)
  }
  receipt = { closedTabIds: [], blockedTabIds: [], results: {} }
  await assert.rejects(exports.closeMainWindowTabs([42]), /Invalid main-owned batch close receipt/)
  assert.equal(exports.getMainWindowClient().getSnapshot(), snapshot, 'close receipts do not replace native observations')
  receipt = { tabId: 42, accepted: true }
  assert.equal(await exports.loadMainWindowAddress('https://example.test/', { navigationMode: 'replace', focus: 'preserve' }), 42)
  assert.deepEqual(JSON.parse(JSON.stringify(commands.at(-1))), { type: 'navigate', url: 'https://example.test/', replaceCurrentEntry: true, focus: 'preserve' })
  assert.equal(await exports.loadMainWindowAddress('about:blank', { tabId: 42, focus: 'page' }), 42)
  assert.deepEqual(JSON.parse(JSON.stringify(commands.at(-1))), { type: 'navigate', url: 'about:blank', tabId: 42, focus: 'content' })
  assert.equal(await exports.loadMainWindowAddress('about:blank', { fullscreen: true }), 42)
  assert.deepEqual(JSON.parse(JSON.stringify(commands.slice(-2))), [
    { type: 'capability', capability: 'splits', command: 'separate',
      argument: { tabId: 42, expectedRevision: 7, expectedLayoutRevision: 3 } },
    { type: 'navigate', url: 'about:blank', tabId: 42, focus: 'default' },
  ], 'full-page navigation separates the captured native tab, not a renderer-authored layout')
  receipt = { accepted: false, reason: 'empty-window' }
  assert.equal(await exports.loadMainWindowAddress('about:blank'), null)
  for (const malformed of [null, {}, { accepted: true, tabId: 0 }, { accepted: true, tabId: 43 }, { accepted: false, reason: 'empty-window' }]) {
    receipt = malformed
    await assert.rejects(exports.loadMainWindowAddress('about:blank', { tabId: 42 }), /Invalid main-owned navigation receipt/)
  }
  assert.equal(exports.getMainWindowClient().getSnapshot(), snapshot)
  receipt = { tabId: 42, accepted: true }
  assert.equal(await exports.setMainWindowTabMuted(42, true), true)
  assert.deepEqual(JSON.parse(JSON.stringify(commands.at(-1))), { type: 'set-muted', tabId: 42, value: true })
  for (const malformed of [null, {}, { tabId: 43, accepted: true }, { tabId: 42, accepted: false }]) {
    receipt = malformed
    await assert.rejects(exports.setMainWindowTabMuted(42, false), /Invalid main-owned mute receipt/)
  }
  receipt = { tabId: 42, accepted: true }
  await exports.pinMainWindowTab(42, true, { index: 0 })
  assert.deepEqual(JSON.parse(JSON.stringify(commands.at(-1))), { type: 'capability', capability: 'tab-groups', command: 'pin-tab',
    argument: { tabId: 42, pinned: true, options: { index: 0 } } })
  await exports.pinMainWindowTab(42, true, { order: [43, 42] })
  assert.deepEqual(JSON.parse(JSON.stringify(commands.at(-1))), { type: 'capability', capability: 'tab-groups', command: 'pin-tab',
    argument: { tabId: 42, pinned: true, options: { order: [43, 42] }, expectedRevision: 7 } })
  receipt = { clearedEditingGroupId: 'emptied-group' }
  assert.equal((await exports.ungroupMainWindowTab(42)).clearedEditingGroupId, 'emptied-group')
  assert.deepEqual(JSON.parse(JSON.stringify(commands.at(-1))), { type: 'capability', capability: 'tab-groups', command: 'ungroup-tab', argument: { tabId: 42 } })
  receipt = {}
  await assert.rejects(exports.pinMainWindowTab(42, true), /Invalid main-owned pin receipt/)
  await assert.rejects(exports.ungroupMainWindowTab(42), /Invalid main ungroup receipt/)
  assert.equal(exports.getMainWindowClient().getSnapshot(), snapshot, 'native property commands cannot rewrite renderer projections')
  fail = true
  const failedCount = commands.length
  await assert.rejects(exports.navigateMainWindowTab('back', 43), /native navigation rejected/)
  await assert.rejects(exports.selectMainWindowTab({ kind: 'previous' }), /native navigation rejected/)
  await assert.rejects(exports.closeMainWindowTab(43), /native navigation rejected/)
  await assert.rejects(exports.closeMainWindowTabs([42, 43]), /native navigation rejected/)
  await assert.rejects(exports.setMainWindowTabMuted(42, false), /native navigation rejected/)
  await assert.rejects(exports.loadMainWindowAddress('about:blank', { navigationMode: 'replace' }), /native navigation rejected/)
  await assert.rejects(exports.loadMainWindowAddress('about:blank', { fullscreen: true }), /native navigation rejected/)
  assert.equal(commands.length, failedCount + 7, 'a rejected main command is never replayed locally or followed by navigation')
  unload()
  await assert.rejects(exports.navigateMainWindowTab('forward', 42), /disconnected/)
})
