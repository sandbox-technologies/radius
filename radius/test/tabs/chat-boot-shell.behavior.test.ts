import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { captureInitialInput, takeInitialInput } from '../../src/renderer/internal-pages/chat/initial-input'
import { pageFocus } from '../../src/renderer/internal-pages/shared/page-focus'

test('early input survives composition without mounting another composer or stealing ownership', async t => {
  const dom = new JSDOM('<!doctype html><body></body>')
  const { window } = dom
  const previous = { window: globalThis.window, document: globalThis.document }
  Object.assign(globalThis, { window, document: window.document })
  t.after(() => { Object.assign(globalThis, previous); window.close() })
  t.mock.method(document, 'hasFocus', () => true)
  captureInitialInput(false)
  assert.equal(document.body.children.length, 0)
  pageFocus.requestComposerFocus()
  const input = document.querySelector('textarea')!
  assert.equal(document.activeElement, input)
  assert.equal(document.querySelector('[contenteditable]'), null)
  input.value = 'first'
  input.dispatchEvent(new window.CompositionEvent('compositionstart'))
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter' }))
  const accepted: unknown[] = []
  let editorFocus = 0
  const unbind = pageFocus.bind(() => { editorFocus++; return true })
  takeInitialInput(value => accepted.push(value))
  assert.equal(accepted.length, 0)
  input.value += '文字'
  input.setSelectionRange(3, 5)
  input.dispatchEvent(new window.CompositionEvent('compositionend'))
  await Promise.resolve()
  assert.deepEqual(accepted, [{ text: 'first文字', selectionStart: 3, selectionEnd: 5, focused: true, submitRequested: false }])
  assert.equal(document.querySelector('textarea'), null)
  pageFocus.requestComposerFocus()
  assert.equal(editorFocus, 1)
  unbind()

  captureInitialInput(true)
  const next = document.querySelector('textarea')!
  next.value = 'submit this'
  next.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter' }))
  takeInitialInput(value => { assert.ok(value.submitRequested); accepted.push(value) })
  takeInitialInput(() => assert.fail('a second editor cannot submit the same draft'))
  assert.equal(accepted.length, 2)
})
