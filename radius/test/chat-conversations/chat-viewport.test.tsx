import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { bindConversation, type WatchConversation } from '../../src/renderer/internal-pages/chat/conversation-store'
import { useConversation } from '../../src/renderer/internal-pages/chat/use-conversation'

test('React adopts the early subscription and preserves mounted rows across activation and settlement', async t => {
  const dom = new JSDOM('<div id="root"></div>')
  const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const previous = { window: globalThis.window, document: globalThis.document, IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT }
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const root = createRoot(document.getElementById('root')!)
  t.after(async () => {
    await act(async () => root.unmount())
    bindConversation(null)
    Object.assign(globalThis, previous)
    dom.window.close()
  })
  const listeners: Parameters<WatchConversation>[1][] = []
  let detached = 0
  const onConversation: WatchConversation = (_limit, receive) => {
    listeners.push(receive)
    return () => { detached++ }
  }
  Object.assign(window, { chrome: { corona: { agent: { onConversation } } } })
  function Page({ id, visible }: { id: string; visible: boolean }) {
    const model = useConversation(id)
    return <section hidden={!visible}>{model.turns.map(turn => <div key={turn.id}>{turn.status}</div>)}</section>
  }
  const render = (id: string, visible = true) => act(async () => root.render(<Page id={id} visible={visible} />))
  const publish = (seq: number, status: 'running' | 'completed') => listeners[0]({
    conversationId: 'a', hasEarlier: false, order: ['one'],
    changed: [{ id: 'one', index: 0, seq, status, messages: [], runs: [], plans: [] }],
  })
  bindConversation('a')
  publish(1, 'running')
  await render('a')
  const row = document.querySelector('section div')
  assert.equal(row?.textContent, 'running')
  await render('a', false)
  bindConversation('a')
  await act(async () => publish(2, 'completed'))
  await render('a')
  assert.equal(listeners.length, 1)
  assert.equal(document.querySelector('section div'), row)
  assert.equal(row?.textContent, 'completed')
  await render('b')
  assert.equal(listeners.length, 1, 'React does not create a second subscription while the host binds')
  await act(async () => bindConversation('b'))
  assert.equal(listeners.length, 2)
  assert.equal(detached, 1)
  publish(3, 'running')
  assert.equal(document.querySelector('section div'), null)
})
