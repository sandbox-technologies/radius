import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setTimeout } from 'node:timers'
import { observeHeadlessQuit, settleHeadlessQuit } from './fixtures/headless-quit-trace.mjs'

function fixture() {
  const writes = []
  const contents = Object.assign(new EventEmitter(), { id: 7, isDestroyed: () => false, isLoadingMainFrame: () => false })
  const app = new EventEmitter()
  const window = Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false,
    getBrowserTabModelSnapshot: () => ({ activeTabId: 3 }),
    getBrowserTabs: () => [{ id: 3, url: 'http://127.0.0.1:9999/page/two', webContents: contents },
      { id: 4, url: 'radius://terminal/?private=value', webContents: null }],
  })
  const install = new Function('process', 'globalThis', `return (${observeHeadlessQuit.toString()})({path:'owned-output'})`)
  const trace = install({ mainModule: { require: () => ({ writeFileSync: (path, body) => writes.push({ path, events: JSON.parse(body) }) }) } },
    { __headlessProduct: { e: { app, webContents: { getAllWebContents: () => [contents] } }, w: window } })
  return { contents, app, window, trace, writes }
}

test('quit trace correlates guest navigation and lazy activation without writing during voting', () => {
  const f = fixture()
  try {
    f.app.emit('before-quit')
    f.contents.emit('did-start-navigation', {}, 'private-url', false, true)
    f.contents.emit('did-navigate')
    f.window.emit('window-close-diagnostic', {}, { nativeStage: 'guest-document-changed', nativeTimestampMs: 123 })
    assert.equal(f.writes.length, 0)
    f.window.emit('browser-window-close-cancelled')
    const { path, events } = f.writes[0]
    assert.equal(path, 'owned-output')
    assert.deepEqual(events.map(event => event.stage), ['before-quit', 'document-navigation-started', 'document-committed', 'guest-document-changed', 'cancelled'])
    assert.equal(events.at(-1).snapshot.tabs[0].fixturePage, 'two')
    assert.equal(events.at(-1).snapshot.tabs[0].navigation, 1)
    assert.equal(events.at(-1).snapshot.tabs[1].contentsId, null)
    assert(!JSON.stringify(events).includes('private'))
    assert.equal(events[3].nativeTimestampMs, 123)
  } finally { f.trace.dispose() }
})

test('trace ignores same-document/subframe starts, observes later guests and releases listeners', () => {
  const f = fixture()
  const next = Object.assign(new EventEmitter(), { id: 8 })
  f.app.emit('web-contents-created', {}, next)
  f.contents.emit('did-start-navigation', {}, 'unused', true, true)
  f.contents.emit('did-start-navigation', {}, 'unused', false, false)
  next.emit('did-navigate')
  f.app.emit('quit')
  assert.deepEqual(f.writes[0].events.map(event => event.stage), ['document-committed', 'quit'])
  f.trace.dispose()
  f.trace.dispose()
  for (const emitter of [f.app, f.window, f.contents, next]) assert.equal(emitter.eventNames().length, 0)
})

test('trace is bounded and supports an already-destroyed window at quit', () => {
  const f = fixture()
  try {
    for (let i = 0; i < 1000; i++) f.trace.record('sample')
    f.window.isDestroyed = () => true
    f.app.emit('before-quit')
    f.app.emit('quit')
    const events = f.writes[0].events
    assert.equal(events.length, 256)
    assert.equal(events.at(-2).snapshot, null)
    assert.equal(events.at(-1).sequence, 1002)
  } finally { f.trace.dispose() }
})

function readinessFixture() {
  let complete = false, checks = 0, activeTabId = 3
  const contents = { id: 7, isDestroyed: () => false, getURL: () => 'about:blank',
    isLoadingMainFrame: () => false, executeJavaScript: async () => { checks++; return complete } }
  const tab = { id: 3, url: 'http://127.0.0.1/page/two', webContents: contents }
  const window = { isDestroyed: () => false, getBrowserTabModelSnapshot: () => ({ activeTabId }), getBrowserTab: () => tab }
  const run = new Function('globalThis', 'setTimeout', 'options', `return (${settleHeadlessQuit.toString()})(options)`)
  return { contents, tab, window, checks: () => checks,
    commit: () => { contents.getURL = () => tab.url; complete = true },
    changeSelection: () => { activeTabId = 9 },
    run: options => run({ __headlessProduct: { w: window } }, setTimeout, options) }
}

test('graceful-quit fixture waits for committed content even when a pending lazy tab reports not loading', async () => {
  const f = readinessFixture()
  let settled = false
  const ready = f.run().then(value => { settled = true; return value })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(settled, false)
  assert.equal(f.checks(), 0, 'Do not run script against the placeholder document')
  f.commit()
  assert.deepEqual(await ready, { tabId: 3, contentsId: 7, committed: true })
})

test('graceful-quit fixture fails on selection change or readiness timeout instead of issuing a quit', async () => {
  const f = readinessFixture()
  const ready = f.run()
  f.changeSelection()
  await assert.rejects(ready, /Restored quit target changed/u)
  await assert.rejects(readinessFixture().run({ timeoutMs: 1 }), /did not become ready/u)
})

test('graceful-quit fixture revalidates native selection after the asynchronous readiness probe', async () => {
  const f = readinessFixture()
  f.commit()
  f.contents.executeJavaScript = async () => { f.changeSelection(); return true }
  await assert.rejects(f.run(), /Restored quit target changed/u)
})
