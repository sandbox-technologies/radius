import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { restoreNativeComposerFocus } from '../../src/main/features/native-shell/native-composer-focus'

test('native selection restores the selected chat composer without another browser mutation', () => {
  const messages: unknown[] = []
  let script = ''
  const url = 'radius://chat/'
  restoreNativeComposerFocus({ getURL: () => url, isDestroyed: () => false,
    executeJavaScript: async code => { script = code } }, () => true)
  const context = { location: { href: url }, document: { hasFocus: () => true },
    window: { __dispatchContentViewPageMessage: (...args: unknown[]) => { messages.push(args); return true } } }
  assert.equal(runInNewContext(script, context), true)
  assert.equal(JSON.stringify(messages), JSON.stringify([['newtab:focus-input', { restore: false }]]))
  context.document.hasFocus = () => false
  assert.equal(runInNewContext(script, context), false)
  context.document.hasFocus = () => true; context.location.href = 'https://example.test/'
  assert.equal(runInNewContext(script, context), false)
  assert.equal(messages.length, 1)
})

test('ordinary, closed, or no-longer-selected pages never receive composer focus', () => {
  const executeJavaScript = async () => { assert.fail('must not dispatch') }
  restoreNativeComposerFocus({ getURL: () => 'https://example.test/', isDestroyed: () => false, executeJavaScript }, () => true)
  restoreNativeComposerFocus({ getURL: () => 'radius://chat/', isDestroyed: () => true, executeJavaScript }, () => true)
  restoreNativeComposerFocus({ getURL: () => 'radius://chat/', isDestroyed: () => false, executeJavaScript }, () => false)
})

test('main-session selection preserves composer restoration rather than forcing a fresh input target', () => {
  let script = ''
  const messages: unknown[] = [], url = 'radius://chat/'
  restoreNativeComposerFocus({ getURL: () => url, isDestroyed: () => false,
    executeJavaScript: async code => { script = code } }, () => true, true)
  runInNewContext(script, { location: { href: url }, document: { hasFocus: () => true },
    window: { __dispatchContentViewPageMessage: (...args: unknown[]) => { messages.push(args); return true } } })
  assert.equal(JSON.stringify(messages), JSON.stringify([['newtab:focus-input', { restore: true }]]))
})
