import assert from 'node:assert/strict'
import test from 'node:test'
import { jsonValueSignature } from '../../src/shared/state/json-value-signature'
import { browserShellTabExtrasEqual } from '../../src/shared/tabs/tab-extras'

test('JSON object insertion order is irrelevant at every nesting level', () => {
  assert.equal(jsonValueSignature({ a: 1, b: { x: true, y: [{ c: 2, d: 3 }] } }),
    jsonValueSignature({ b: { y: [{ d: 3, c: 2 }], x: true }, a: 1 }))
})

test('JSON array order, membership, scalar types and values remain significant', () => {
  for (const [left, right] of [[{ a: [1, 2] }, { a: [2, 1] }], [{ a: 1 }, { a: '1' }],
    [{ a: null }, {}], [{ a: 1 }, { a: 2 }], [[1], [1, 1]]]) {
    assert.notEqual(jsonValueSignature(left), jsonValueSignature(right))
  }
})

test('signature follows normal JSON omission and toJSON behavior', () => {
  assert.equal(jsonValueSignature({ a: undefined, b: 1 }), jsonValueSignature({ b: 1 }))
  assert.equal(jsonValueSignature([undefined]), jsonValueSignature([null]))
  assert.equal(jsonValueSignature({ toJSON: () => ({ b: 2, a: 1 }) }), jsonValueSignature({ a: 1, b: 2 }))
  assert.notEqual(jsonValueSignature(undefined), jsonValueSignature(null))
  assert.notEqual(jsonValueSignature(undefined), jsonValueSignature(''))
})

test('special object keys remain JSON data', () => {
  const value = JSON.parse('{"__proto__":{"b":2,"a":1},"constructor":"value"}')
  assert.equal(jsonValueSignature(value), '{"__proto__":{"a":1,"b":2},"constructor":"value"}')
  assert.equal(Object.prototype.hasOwnProperty.call({}, 'a'), false)
})

test('tab-extras write echoes use semantic JSON equality and preserve real workspace changes', () => {
  assert.equal(browserShellTabExtrasEqual({ profileId: 'p', projectPath: '/repo', git: { branch: 'main', worktreePath: '/repo' } },
    { git: { worktreePath: '/repo', branch: 'main' }, projectPath: '/repo', profileId: 'p' }), true)
  assert.equal(browserShellTabExtrasEqual({ projectPath: '/before' }, { projectPath: '/after' }), false)
})
