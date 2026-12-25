import assert from 'node:assert/strict'
import test from 'node:test'

import { RadiusCliError } from '../src/client.js'
import { MAX_TIMEOUT_MS, parseIntegerFlag } from '../src/integer-flag.js'

function rejects(flag: string, value: string, range: { min: number; max?: number }, message: string) {
  assert.throws(() => parseIntegerFlag(flag, value, range), (error: unknown) => {
    assert(error instanceof RadiusCliError, `${flag} ${JSON.stringify(value)}`)
    assert.equal(error.code, 'INVALID_REQUEST')
    assert.equal(error.message, message)
    return true
  })
}

const timeout = { min: 1, max: MAX_TIMEOUT_MS }
const timeoutMessage = '--timeout-ms must be a whole number from 1 to 2147483647'

test('--timeout-ms accepts whole milliseconds that setTimeout can wait for', () => {
  assert.equal(parseIntegerFlag('--timeout-ms', '1', timeout), 1)
  assert.equal(parseIntegerFlag('--timeout-ms', '30000', timeout), 30_000)
  assert.equal(parseIntegerFlag('--timeout-ms', '2147483647', timeout), MAX_TIMEOUT_MS)
})

test('--timeout-ms rejects values that are not a usable timeout', () => {
  for (const value of ['30s', 'NaN', 'Infinity', '', ' 5', '1e3', '0x10', '1.5', '0', '-1', '2147483648', '99999999999999999999']) {
    rejects('--timeout-ms', value, timeout, timeoutMessage)
  }
})

test('--limit needs at least one', () => {
  assert.equal(parseIntegerFlag('--limit', '1', { min: 1 }), 1)
  assert.equal(parseIntegerFlag('--limit', '500', { min: 1 }), 500)
  for (const value of ['0', '-5', '2.5', 'ten', '9007199254740992']) {
    rejects('--limit', value, { min: 1 }, '--limit must be a whole number of at least 1')
  }
})

test('--index and --if-workspace-revision start at zero', () => {
  for (const flag of ['--index', '--if-workspace-revision']) {
    assert.equal(parseIntegerFlag(flag, '0', { min: 0 }), 0)
    assert.equal(parseIntegerFlag(flag, '42', { min: 0 }), 42)
    for (const value of ['-1', '0.5', 'NaN', 'latest']) {
      rejects(flag, value, { min: 0 }, `${flag} must be a whole number of at least 0`)
    }
  }
})
