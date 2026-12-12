import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import {
  createDraftInputPersistence,
  type DraftInputPersistenceIdentity,
  type DraftInputPersistenceValue,
} from '../../src/renderer/features/chat/host/hooks/draft-input-persistence.ts'
import {
  MAX_DRAFT_INPUT_HTML_VALUE_LENGTH,
  normalizeDraftInputHtmlValue,
} from '../../src/renderer/features/chat/host/hooks/use-draft-input.ts'

function createTimerHarness() {
  let nextId = 1
  const callbacks = new Map<number, () => void>()
  const setTimeoutFn = ((callback: () => void) => {
    const id = nextId
    nextId += 1
    callbacks.set(id, callback)
    return id as unknown as ReturnType<typeof globalThis.setTimeout>
  }) as typeof globalThis.setTimeout
  const clearTimeoutFn = ((handle: ReturnType<typeof globalThis.setTimeout>) => {
    callbacks.delete(Number(handle))
  }) as typeof globalThis.clearTimeout

  return {
    setTimeoutFn,
    clearTimeoutFn,
    flushAll() {
      const pending = Array.from(callbacks.entries()).sort(([first], [second]) => first - second)
      callbacks.clear()
      for (const [, callback] of pending) {
        callback()
      }
    },
    pendingCount() {
      return callbacks.size
    },
  }
}

function readRepoSource(relativePath: string): string {
  return readFileSync(new URL(`../../${relativePath}`, import.meta.url), 'utf8')
}

test('draft input persistence debounces repeated keystroke updates', () => {
  const timers = createTimerHarness()
  const persisted: Array<{ identity: DraftInputPersistenceIdentity; value: DraftInputPersistenceValue }> = []
  const firstConversation = { scopeId: 'scope-1', conversationId: 'conversation-1' }
  const persistence = createDraftInputPersistence({
    persist: (identity, value) => persisted.push({ identity, value }),
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  })

  persistence.setBaseline(firstConversation, { inputValue: '' })
  persistence.schedule(firstConversation, { inputValue: 'h' })
  persistence.schedule(firstConversation, { inputValue: 'he' })
  persistence.schedule(firstConversation, { inputValue: 'hel' })

  assert.equal(persisted.length, 0)
  assert.equal(timers.pendingCount(), 1)

  timers.flushAll()

  assert.deepEqual(persisted, [
    { identity: firstConversation, value: { inputValue: 'hel' } },
  ])
})

test('draft input persistence flushes immediately on blur or send', () => {
  const timers = createTimerHarness()
  const persisted: Array<{ identity: DraftInputPersistenceIdentity; value: DraftInputPersistenceValue }> = []
  const firstConversation = { scopeId: 'scope-1', conversationId: 'conversation-1' }
  const persistence = createDraftInputPersistence({
    persist: (identity, value) => persisted.push({ identity, value }),
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  })

  persistence.setBaseline(firstConversation, { inputValue: '' })
  persistence.schedule(firstConversation, { inputValue: 'hello' })
  persistence.flush()
  persistence.flush()
  persistence.commit(firstConversation, { inputValue: '' })

  assert.equal(timers.pendingCount(), 0)
  assert.deepEqual(persisted, [
    { identity: firstConversation, value: { inputValue: 'hello' } },
    { identity: firstConversation, value: { inputValue: '' } },
  ])
})

test('draft input persistence flushes the previous conversation before switching baselines', () => {
  const timers = createTimerHarness()
  const persisted: Array<{ identity: DraftInputPersistenceIdentity; value: DraftInputPersistenceValue }> = []
  const firstConversation = { scopeId: 'scope-1', conversationId: 'conversation-1' }
  const secondConversation = { scopeId: 'scope-1', conversationId: 'conversation-2' }
  const persistence = createDraftInputPersistence({
    persist: (identity, value) => persisted.push({ identity, value }),
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  })

  persistence.setBaseline(firstConversation, { inputValue: '' })
  persistence.schedule(firstConversation, { inputValue: 'first draft' })
  persistence.flush()
  persistence.setBaseline(secondConversation, { inputValue: 'saved second draft' })
  persistence.schedule(secondConversation, { inputValue: 'updated second draft' })
  timers.flushAll()

  assert.deepEqual(persisted, [
    { identity: firstConversation, value: { inputValue: 'first draft' } },
    { identity: secondConversation, value: { inputValue: 'updated second draft' } },
  ])
})

test('draft input persistence carries bounded rich editor html', () => {
  const timers = createTimerHarness()
  const persisted: Array<{ identity: DraftInputPersistenceIdentity; value: DraftInputPersistenceValue }> = []
  const firstConversation = { scopeId: 'scope-1', conversationId: 'conversation-1' }
  const persistence = createDraftInputPersistence({
    persist: (identity, value) => persisted.push({ identity, value }),
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  })

  const html = '<p><span data-type="mention" data-id="tab:4" data-path="browser-tab">X</span></p>'
  persistence.setBaseline(firstConversation, { inputValue: '' })
  persistence.schedule(firstConversation, {
    inputValue: 'X',
    inputHtmlValue: html,
  })
  timers.flushAll()

  assert.deepEqual(persisted, [
    {
      identity: firstConversation,
      value: {
        inputValue: 'X',
        inputHtmlValue: html,
      },
    },
  ])
})

test('draft input persistence can explicitly clear stale rich editor html', () => {
  const timers = createTimerHarness()
  const persisted: Array<{ identity: DraftInputPersistenceIdentity; value: DraftInputPersistenceValue }> = []
  const firstConversation = { scopeId: 'scope-1', conversationId: 'conversation-1' }
  const persistence = createDraftInputPersistence({
    persist: (identity, value) => persisted.push({ identity, value }),
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  })

  persistence.setBaseline(firstConversation, {
    inputValue: 'X',
    inputHtmlValue: '<p><span data-type="mention">X</span></p>',
  })
  persistence.commit(firstConversation, {
    inputValue: '',
    inputHtmlValue: undefined,
  })

  assert.equal(persisted.length, 1)
  assert.deepEqual(persisted[0]?.identity, firstConversation)
  assert.equal(persisted[0]?.value.inputValue, '')
  assert.equal(Object.prototype.hasOwnProperty.call(persisted[0]?.value, 'inputHtmlValue'), true)
  assert.equal(persisted[0]?.value.inputHtmlValue, undefined)
})

test('draft html normalization drops empty and oversized rich drafts', () => {
  assert.equal(normalizeDraftInputHtmlValue('<p></p>', ''), undefined)
  assert.equal(normalizeDraftInputHtmlValue('<p>hello</p>', 'hello'), '<p>hello</p>')
  assert.equal(
    normalizeDraftInputHtmlValue('x'.repeat(MAX_DRAFT_INPUT_HTML_VALUE_LENGTH + 1), 'hello'),
    undefined,
  )
})

test('Radius composer forwards rich draft HTML from TipTap for sending and queueing', () => {
  const chatSurfaceSource = readChatPageSource(
    'use-chat-attachments.tsx', 'use-chat-submission.ts', 'use-chat-composer.tsx',
  )
  const chatInputSource = readRepoSource('../packages/chat-ui/src/composer/ChatInput.tsx')
  const tipTapEditorSource = readRepoSource('../packages/chat-ui/src/composer/TipTapEditor.tsx')
  const draftInputSource = readRepoSource('src/renderer/features/chat/host/hooks/use-draft-input.ts')

  assert.match(chatSurfaceSource, /onContentChange: handleDraftContentChange/)
  assert.match(chatSurfaceSource, /draftHtmlRef\.current = next/)
  assert.match(chatSurfaceSource, /editorHtmlFromContent\(draftHtmlRef\.current, pageDraft\.getSnapshot\(\)\)/)
  assert.match(chatInputSource, /onContentChange=\{handleEditorContentChange\}/)
  assert.match(chatInputSource, /const handleEditorContentChange = [\s\S]{0,400}?editor\?\.onContentChange\?\.\(content\)/)
  assert.match(tipTapEditorSource, /onChange\(text\)/)
  assert.match(tipTapEditorSource, /onContentChange\?\.\(\{ text, html: currentEditor\.getHTML\(\) \}\)/)
  assert.match(draftInputSource, /inputHtmlValue: undefined/)
  assert.match(draftInputSource, /inputHtmlValue: htmlValue/)
})
