import assert from 'node:assert/strict'
import test from 'node:test'
import { sitePatternFromOrigin } from '../../src/renderer/features/permissions/site-permission-pattern.ts'

// Includes the ten upstream76992c1a examples, plus canonicalization/opaque
// controls. Default ports are written out: a Chromium pattern without a port
// matches every port. site-permission-grant-scope-electron.test.mjs checks
// what the engine actually grants for these patterns.
for (const [origin, expected] of [
  ['http://127.0.0.1:18779', 'http://127.0.0.1:18779'],
  ['https://192.0.2.1', 'https://192.0.2.1:443'],
  ['http://127.1:18779/path', 'http://127.0.0.1:18779'],
  ['http://[::1]:18779', 'http://[::1]:18779'],
  ['https://[2001:db8::1]/path', 'https://[2001:db8::1]:443'],
  ['https://example.test:8443/path', 'https://example.test:8443'],
  ['https://sub.example.test', 'https://sub.example.test:443'],
  ['http://localhost:18779', 'http://localhost:18779'],
  ['file:///tmp/fixture.html', 'file:///tmp/fixture.html'],
  ['not a URL', 'not a URL'],
  ['http://0x7f000001:18779/path', 'http://127.0.0.1:18779'],
  ['http://2130706433:18779/path', 'http://127.0.0.1:18779'],
  ['http://0177.0.0.1:18779/path', 'http://127.0.0.1:18779'],
  ['http://127.0.0.1:80/path', 'http://127.0.0.1:80'],
  ['https://[0:0:0:0:0:0:0:1]:443/path', 'https://[::1]:443'],
  ['https://EXAMPLE.test.:443/path', 'https://example.test.:443'],
  ['https://bücher.example/path', 'https://xn--bcher-kva.example:443'],
  ['data:text/plain,owned', 'data:text/plain,owned'],
  ['http://example.test/path', 'http://example.test:80'],
  ['https://example.test:443/', 'https://example.test:443'],
]) {
  test(`permission content-setting pattern: ${origin}`, () => {
    assert.equal(sitePatternFromOrigin(origin), expected)
  })
}
