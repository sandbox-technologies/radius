import assert from 'node:assert/strict'
import test from 'node:test'
import { isWindowSessionDocument } from '../../src/shared/browser-runtime/trusted-document'

test('session grants stay on the configured application entry, including local file paths', () => {
  assert.equal(isWindowSessionDocument('http://localhost:5180', 'http://localhost:5180/#chat'), true)
  assert.equal(isWindowSessionDocument('http://localhost:5180', 'http://localhost:5181/'), false)
  assert.equal(isWindowSessionDocument('http://localhost:5180', 'https://localhost:5180/'), false)
  assert.equal(isWindowSessionDocument('http://localhost:5180', 'http://localhost:5180/other'), false)
  assert.equal(isWindowSessionDocument('http://localhost:5180', 'https://untrusted.test/'), false)
  assert.equal(isWindowSessionDocument('file:///app/renderer/index.html', 'file:///app/renderer/index.html?mode=browser'), true)
  assert.equal(isWindowSessionDocument('file:///app/renderer/index.html', 'file:///tmp/index.html'), false)
  assert.equal(isWindowSessionDocument('file:///app/renderer/index.html', ''), false)
})
