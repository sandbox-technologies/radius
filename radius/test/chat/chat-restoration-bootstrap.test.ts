import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import type { ChatPageSnapshot } from '../../src/shared/internal-pages/contracts/chat.ts'
import { createChatBootstrapSnapshot } from '../../src/renderer/internal-pages/chat/bootstrap-snapshot.ts'

test('bootstrap subscribes before ready and replays the snapshot across the React import and effect gap', () => {
  const inbox = createChatBootstrapSnapshot()
  const snapshot = { route: { chatId: 'chat', exists: true }, session: { messageCount: 1 } } as ChatPageSnapshot
  let listener: ((payload: unknown) => void) | undefined
  let readyCount = 0
  const bridge = {
    onMessage(channel: string, callback: (payload: unknown) => void) {
      if (channel === 'chat:visibility-state') return () => {}
      assert.equal(channel, 'chat:snapshot')
      listener = callback
      return () => {}
    },
    postMessage(channel: string, payload: unknown) {
      assert.equal(channel, 'chat:command')
      assert.equal((payload as { type: string }).type, 'ready')
      readyCount += 1
      assert.ok(listener)
      listener(snapshot)
    },
  }
  inbox.connect(bridge, 'chat', null)
  assert.equal(inbox.read('chat'), snapshot, 'initial React render has the already delivered metadata')
  assert.equal(inbox.read('other-chat'), null, 'route changes cannot borrow another conversation')
  const latest = { ...snapshot, session: { ...snapshot.session!, messageCount: 2 } }
  listener!(latest)
  const observed: ChatPageSnapshot[] = []
  const unsubscribe = inbox.subscribe((value) => observed.push(value))
  assert.deepEqual(observed, [latest], 'an update between initial render and effect registration is replayed')
  inbox.connect(bridge, 'chat', null)
  assert.equal(readyCount, 1)
  unsubscribe()
  listener!(snapshot)
  assert.equal(observed.length, 1)
})

test('boot and app share the early snapshot subscription and place branch controls in the composer', () => {
  const read = (path: string) => readFileSync(new URL(`../../src/renderer/${path}`, import.meta.url), 'utf8')
  const boot = read('internal-pages/chat/boot.ts')
  assert.ok(boot.indexOf('chatBootstrapSnapshot.connect(') < boot.lastIndexOf("import('./main')"))
  const main = readChatPageSource('use-chat-page-bridge.ts', 'use-chat-session.ts')
  assert.match(main, /useState<ChatPageSnapshot \| null>\(\(\) => chatBootstrapSnapshot.read\(chatId\)\)/)
  assert.match(main, /chatBootstrapSnapshot.subscribe/)
  assert.ok(boot.indexOf('bindConversation(bootChatId)') >= 0)
  assert.ok(boot.indexOf('bindConversation(bootChatId)') < boot.indexOf('chatBootstrapSnapshot.connect('))
  assert.doesNotMatch(boot, /boot-shell|prelaunch-composer/)
  assert.match(read('features/chat/components/chat-surface.tsx'), /<div className="newtab-controls chat-input-project-strip">\s*<ChatBranchDropdown/)
})


test('bootstrap retries an unacknowledged ready before React loads and stops after the snapshot', () => {
  const scheduled: Array<{ callback: () => void; cancelled: boolean }> = []
  const inbox = createChatBootstrapSnapshot({ scheduleRetry(callback) {
    const task = { callback, cancelled: false }
    scheduled.push(task)
    return () => { task.cancelled = true }
  } })
  const snapshot = { route: { chatId: 'chat', exists: true }, session: { messageCount: 1 } } as ChatPageSnapshot
  let listener: ((payload: unknown) => void) | undefined
  let readyCount = 0
  inbox.connect({
    onMessage(channel, callback) { if (channel === 'chat:snapshot') listener = callback; return () => {} },
    postMessage() { readyCount += 1 }, // Native transport drops the first ready during document startup.
  }, 'chat', null)
  assert.equal(readyCount, 1)
  assert.equal(scheduled.length, 1)
  scheduled[0].callback()
  assert.equal(readyCount, 2, 'recovery does not wait for the React mount effect')
  listener!(snapshot)
  assert.equal(inbox.read('chat'), snapshot)
  assert.equal(scheduled.at(-1)?.cancelled, true)
  scheduled.at(-1)!.callback()
  assert.equal(readyCount, 2, 'a callback already queued before acknowledgement must not send again')
})


test('changing routes cancels bootstrap retries for the previous conversation', () => {
  const scheduled: Array<() => void> = []
  const inbox = createChatBootstrapSnapshot({ scheduleRetry(callback) { scheduled.push(callback); return () => {} } })
  let readyCount = 0
  const bridge = { onMessage() { return () => {} }, postMessage() { readyCount += 1 } }
  inbox.connect(bridge, 'old-chat', null)
  inbox.connect(bridge, 'new-chat', null)
  scheduled[0]()
  assert.equal(readyCount, 2, 'one request per route, no stale retry')
})

for (const chatId of [null, 'restored']) {
  test(`bootstrap retains pane changes through React startup for a ${chatId ?? 'new'} chat`, () => {
    const inbox = createChatBootstrapSnapshot()
    const handlers = new Map<string, (value: unknown) => void>()
    const visibility = (inSplitPane: boolean) => handlers.get('chat:visibility-state')!({
      browserTabId: 7, active: true, pageVisible: true, source: 'tab-runtime', inSplitPane,
    })
    const bridge = {
      onMessage(channel: string, callback: (value: unknown) => void) {
        assert.equal(handlers.has(channel), false, 'one listener per document and channel')
        handlers.set(channel, callback)
        return () => handlers.delete(channel)
      },
      postMessage(_channel: string, payload: unknown) {
        visibility(true)
        handlers.get('chat:snapshot')!({ route: { chatId: (payload as { chatId: string | null }).chatId } })
      },
    }
    assert.equal(inbox.readVisibility(), null)
    inbox.connect(bridge, chatId, null)
    assert.equal(inbox.readVisibility()?.inSplitPane, true)
    visibility(false) // Arrives between render and the layout effect.
    const observed: Array<boolean | undefined> = []
    const stop = inbox.subscribeVisibility(state => observed.push(state.inSplitPane))
    assert.deepEqual(observed, [false])
    visibility(true)
    visibility(false)
    stop()
    inbox.connect(bridge, 'next', null)
    assert.deepEqual(observed, [false, true, false])
    assert.equal(inbox.readVisibility()?.inSplitPane, true)
  })
}
