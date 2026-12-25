import test from 'node:test'
import assert from 'node:assert/strict'

import { classifyNavigationInput } from '../../src/shared/navigation/intent.ts'
import { normalizeAddressBarInput } from '../../src/shared/navigation/omnibox/url.ts'

function assertBlocked(input: string): void {
  const intent = classifyNavigationInput(input)
  assert.equal(intent.reason, 'unsafe-chrome-command', input)
  assert.equal(intent.direct, false, input)
  const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(input)}`
  assert.equal(intent.url, searchUrl)
  assert.equal(normalizeAddressBarInput(input), searchUrl)
}

function assertOpens(input: string): void {
  const intent = classifyNavigationInput(input)
  assert.equal(intent.reason, 'explicit-scheme', input)
  assert.equal(intent.direct, true, input)
  assert.equal(intent.url, input)
}

test('a debug command is blocked whatever follows its host', () => {
  for (const host of ['crash', 'hang', 'kill', 'quit', 'restart']) {
    for (const scheme of ['chrome', 'radius']) {
      for (const tail of ['', '/', '?x', '/?x=1', '#x', '/#x', '/path']) {
        assertBlocked(`${scheme}://${host}${tail}`)
      }
    }
  }
})

test('a debug command is blocked in any letter case', () => {
  assertBlocked('CHROME://KILL/')
  assertBlocked('chrome://Quit')
  assertBlocked('Radius://Restart/')
})

test('spellings Chromium reads as the same debug host are blocked', () => {
  for (const input of [
    'chrome:kill',
    'chrome:/kill',
    'chrome:///kill',
    'chrome:\\\\kill',
    'chrome://%6bill/',
    'chrome://kill:80/',
    'chrome://user@kill/',
    'radius:kill',
  ]) {
    assertBlocked(input)
  }
})

test('every Chromium debug host is blocked', () => {
  for (const host of [
    'badcastcrash',
    'blink-oom',
    'checkcrash',
    'crashdump',
    'delayeduithreadhang',
    'gpuclean',
    'gpucrash',
    'gpuhang',
    'inducebrowsercrashforrealz',
    'inducebrowserdcheckforrealz',
    'memory-exhaust',
    'memory-pressure-critical',
    'memory-pressure-moderate',
    'shorthang',
    'uithreadhang',
    'v8-oom',
  ]) {
    assertBlocked(`chrome://${host}`)
    assertBlocked(`radius://${host}/`)
  }
})

test('ordinary internal pages and other schemes still open', () => {
  for (const input of [
    'chrome://settings',
    'chrome://settings/privacy?search=kill#crash',
    'chrome://version',
    'chrome://extensions/',
    'chrome://crashes',
    'chrome://gpu',
    'chrome://network-errors',
    'chrome://process-internals',
    'radius://settings/security',
    'radius://chat/',
    'https://kill/',
    'https://example.com/chrome://kill',
  ]) {
    assertOpens(input)
  }
})
