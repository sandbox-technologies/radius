import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.css')) return { shortCircuit: true, url: 'data:text/javascript,export {}' }
    return nextResolve(specifier, context)
  },
})
const { ChatInspector } = await import('../../src/renderer/features/chat/inspector/chat-inspector.tsx')
hooks.deregister()

test('only confirmed standalone chats render a page title and Summary toggle', () => {
  for (const hasPaneHeader of [undefined, true, false]) {
    const html = renderToStaticMarkup(createElement(ChatInspector, {
      conversationId: 'chat', hasPaneHeader, agents: [],
      api: async () => { throw new Error('unexpected inspector request') },
      onOpenSubagent() {}, onOpenTarget() {},
    }))
    assert.equal(html.includes('class="chat-inspector-header"'), hasPaneHeader === false)
    assert.equal(html.includes('class="chat-inspector-toggle"'), hasPaneHeader === false)
    assert.ok(html.includes('class="chat-inspector"'))
  }
})
