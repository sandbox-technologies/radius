import test from 'node:test'
import assert from 'node:assert/strict'

import {
  parseBrowserRunClickInput,
  parseBrowserRunMoveInput,
  parseBrowserRunScrollInput,
  parseBrowserRunKeyCombo,
  parseBrowserRunKeypressInput,
  normalizeBrowserRunKey,
} from '../../src/main/features/browser-harness/user-runtime/inputs.ts'
import { resolveBrowserFetchUrl } from '../../src/main/features/browser-harness/user-runtime/facades/fetch.ts'

test('parseBrowserRunClickInput accepts positional (x, y)', () => {
  const parsed = parseBrowserRunClickInput(504, 30)
  assert.equal(parsed.x, 504)
  assert.equal(parsed.y, 30)
  assert.equal(parsed.button, 'left')
  assert.equal(parsed.clickCount, 1)
})

test('parseBrowserRunClickInput still accepts the object form', () => {
  const parsed = parseBrowserRunClickInput({ x: 10, y: 20, button: 'right', clickCount: 2 })
  assert.equal(parsed.x, 10)
  assert.equal(parsed.y, 20)
  assert.equal(parsed.button, 'right')
  assert.equal(parsed.clickCount, 2)
})

test('parseBrowserRunClickInput merges a trailing options object with positional coords', () => {
  const parsed = parseBrowserRunClickInput(40, 50, { button: 'middle' })
  assert.equal(parsed.x, 40)
  assert.equal(parsed.y, 50)
  assert.equal(parsed.button, 'middle')
})

test('parseBrowserRunClickInput still rejects missing coordinates', () => {
  assert.throws(() => parseBrowserRunClickInput({}), /numeric x and y/)
})

test('parseBrowserRunMoveInput accepts positional (x, y)', () => {
  const parsed = parseBrowserRunMoveInput(12, 34)
  assert.deepEqual(parsed, { x: 12, y: 34 })
})

test('parseBrowserRunScrollInput maps positional args to (deltaX, deltaY)', () => {
  const parsed = parseBrowserRunScrollInput(0, 240)
  assert.equal(parsed.deltaX, 0)
  assert.equal(parsed.deltaY, 240)
})

test('parseBrowserRunScrollInput still accepts the object form', () => {
  const parsed = parseBrowserRunScrollInput({ deltaX: 5, deltaY: -10 })
  assert.equal(parsed.deltaX, 5)
  assert.equal(parsed.deltaY, -10)
})

test('parseBrowserRunKeyCombo splits Control+A into key + control modifier', () => {
  const combo = parseBrowserRunKeyCombo('Control+A')
  assert.equal(combo.key, 'A')
  assert.deepEqual(combo.modifiers, ['control'])
})

test('parseBrowserRunKeyCombo handles Meta+A and Cmd alias', () => {
  assert.deepEqual(parseBrowserRunKeyCombo('Meta+A').modifiers, ['meta'])
  assert.deepEqual(parseBrowserRunKeyCombo('Cmd+a').modifiers, ['meta'])
})

test('parseBrowserRunKeyCombo handles Shift+Tab special key', () => {
  const combo = parseBrowserRunKeyCombo('Shift+Tab')
  assert.equal(combo.key, 'Tab')
  assert.deepEqual(combo.modifiers, ['shift'])
})

test('parseBrowserRunKeyCombo merges explicit extra modifiers and de-dupes', () => {
  const combo = parseBrowserRunKeyCombo('Control+c', ['shift', 'control'])
  assert.equal(combo.key, 'c')
  assert.deepEqual([...combo.modifiers].sort(), ['control', 'shift'])
})

test('parseBrowserRunKeyCombo parses a trailing plus as the plus key', () => {
  assert.deepEqual(parseBrowserRunKeyCombo('+'), { key: '+', modifiers: [] })
  assert.deepEqual(parseBrowserRunKeyCombo('Control++'), { key: '+', modifiers: ['control'] })
  assert.deepEqual(parseBrowserRunKeyCombo('Meta+Shift++'), { key: '+', modifiers: ['meta', 'shift'] })
})

test('parseBrowserRunKeyCombo still supports a bare special key', () => {
  assert.equal(parseBrowserRunKeyCombo('Enter').key, 'Enter')
  assert.deepEqual(parseBrowserRunKeyCombo('Enter').modifiers, [])
})

test('normalizeBrowserRunKey returns just the key from a chord', () => {
  assert.equal(normalizeBrowserRunKey('Control+A'), 'A')
})

test('parseBrowserRunKeypressInput reads key + modifiers from a combined string', () => {
  const parsed = parseBrowserRunKeypressInput({ key: 'Meta+A' })
  assert.equal(parsed.key, 'A')
  assert.deepEqual(parsed.modifiers, ['meta'])
})

test('parseBrowserRunKeypressInput accepts the bare-string form keypress("Escape")', () => {
  // The natural Playwright-style call that previously threw "expects a non-empty
  // key string" because a bare string was coerced to {}.
  for (const key of ['Escape', 'PageDown', 'Home', 'Enter']) {
    const parsed = parseBrowserRunKeypressInput(key)
    assert.equal(parsed.key, key)
    assert.deepEqual(parsed.modifiers, [])
  }
})

test('parseBrowserRunKeypressInput accepts a bare chord string keypress("Control+A")', () => {
  const parsed = parseBrowserRunKeypressInput('Control+A')
  assert.equal(parsed.key, 'A')
  assert.deepEqual(parsed.modifiers, ['control'])
})

test('parseBrowserRunKeypressInput still rejects an empty/whitespace key', () => {
  assert.throws(() => parseBrowserRunKeypressInput(''), /non-empty key string/)
  assert.throws(() => parseBrowserRunKeypressInput('   '), /non-empty key string/)
  assert.throws(() => parseBrowserRunKeypressInput({}), /non-empty key string/)
})

test('resolveBrowserFetchUrl resolves a relative path against the tab origin', () => {
  assert.equal(
    resolveBrowserFetchUrl('/api/search?q=x', 'https://example.com/page'),
    'https://example.com/api/search?q=x',
  )
})

test('resolveBrowserFetchUrl leaves absolute URLs unchanged', () => {
  assert.equal(
    resolveBrowserFetchUrl('https://other.com/v1/foo', 'https://example.com/page'),
    'https://other.com/v1/foo',
  )
})

test('resolveBrowserFetchUrl returns the original string when no base is available', () => {
  assert.equal(resolveBrowserFetchUrl('/api/search'), '/api/search')
})
