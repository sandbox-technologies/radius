import assert from 'node:assert/strict'
import test from 'node:test'

import {
  loadChatPageState,
  normalizeChatPageState,
  saveChatPageState,
} from '../../src/renderer/internal-pages/chat/chat-page-state.ts'

function installLocalStorage() {
  const storage = new Map<string, string>()
  const previousWindow = (globalThis as { window?: unknown }).window

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    },
  })

  return {
    storage,
    restore() {
      if (previousWindow === undefined) {
        delete (globalThis as { window?: unknown }).window
      } else {
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: previousWindow,
        })
      }
    },
  }
}

test('chat page state normalizes a route-keyed durable composer document', () => {
  const state = normalizeChatPageState('chat:one', {
    updatedAt: 123,
    composer: {
      draft: 'hello',
      queuedMessages: [
        {
          id: 'q1',
          text: 'Queued',
          inputText: 'Queued',
          html: '<p>Queued</p>',
          mentionContexts: [{ kind: 'tab', tabId: 'tab:1' }],
          imageAttachments: [{ id: 'img1', originalName: 'a.png' }],
          quoteAttachments: [{ id: 'quote1', text: 'Queued context' }],
        },
        {
          id: 'q2',
          text: 'Selected text',
          inputText: '',
          html: '',
          mentionContexts: [],
          imageAttachments: [],
          quoteAttachments: [{ id: 'quote2', text: 'Quote-only context' }],
        },
        { id: 'empty', inputText: '   ' },
      ],
      imageAttachments: [{ id: 'img2', originalName: 'b.png' }],
      quoteAttachments: [{ id: 'quote3', text: 'Current context' }],
    },
    ui: {
      terminalOpen: true,
      terminalHeightPx: 320,
      dismissedErrorMessage: 'nope',
    },
  })

  assert.equal(state.chatId, 'chat:one')
  assert.equal(state.composer.draft, 'hello')
  assert.equal('queuedMessages' in state.composer, false, 'an old local queue must never replay')
  assert.equal(state.composer.quoteAttachments[0]?.text, 'Current context')
  assert.equal(state.ui.terminalOpen, true)
  assert.equal(state.ui.terminalHeightPx, 320)
  assert.equal(state.ui.dismissedErrorMessage, 'nope')
})

test('chat page state saves patches into localStorage by chat id', () => {
  const harness = installLocalStorage()
  try {
    saveChatPageState('chat:one', {
      composer: {
        draft: 'draft',
      },
      ui: {
        terminalOpen: true,
      },
    })

    const state = loadChatPageState('chat:one')
    assert.equal(state?.composer.draft, 'draft')
    assert.equal(state?.ui.terminalOpen, true)
    assert.equal(state?.ui.terminalHeightPx, 240)
    assert.equal(harness.storage.size, 1)
  } finally {
    harness.restore()
  }
})

test('chat page state isolates one conversation across separate chat tabs', () => {
  const harness = installLocalStorage()
  try {
    saveChatPageState('chat:one', { composer: { draft: 'tab draft' } }, 'chat-page:41')
    saveChatPageState('chat:one', { composer: { draft: 'second tab draft' } }, 'chat-page:7')

    assert.equal(
      loadChatPageState('chat:one', 'chat-page:41')?.composer.draft,
      'tab draft',
    )
    assert.equal(
      loadChatPageState('chat:one', 'chat-page:7')?.composer.draft,
      'second tab draft',
    )
    assert.equal(loadChatPageState('chat:one')?.composer.draft, '')
    assert.equal(harness.storage.size, 2)
  } finally {
    harness.restore()
  }
})

test('removing the initial page context survives reload and is local to its chat surface', () => {
  const harness = installLocalStorage()
  try {
    saveChatPageState('chat:page', { composer: { dismissedPageContextId: 'tab:7' } }, 'chat-page:21')
    assert.equal(loadChatPageState('chat:page', 'chat-page:21')?.composer.dismissedPageContextId, 'tab:7')
    assert.equal(loadChatPageState('chat:page', 'chat-page:22')?.composer.dismissedPageContextId, undefined)
    assert.equal(loadChatPageState('other-chat', 'chat-page:21')?.composer.dismissedPageContextId, undefined)
  } finally {
    harness.restore()
  }
})
