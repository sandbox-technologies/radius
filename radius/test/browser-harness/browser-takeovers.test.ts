import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { BrowserTakeovers } from '../../src/main/lib/chat/browser-takeovers'

test('a browser takeover survives a desktop restart until its turn ends', t => {
  const home = mkdtempSync(join(tmpdir(), 'takeovers-'))
  const previous = process.env.RADIUS_HOME
  process.env.RADIUS_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.RADIUS_HOME
    else process.env.RADIUS_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  assert.equal(new BrowserTakeovers().has('a'), false)
  new BrowserTakeovers().add('a')
  const restarted = new BrowserTakeovers()
  assert.equal(restarted.has('a'), true)
  assert.equal(restarted.has('b'), false)
  // Overlapping desktops see and keep each other's takeovers.
  const other = new BrowserTakeovers()
  assert.equal(other.has('c'), false)
  restarted.add('c')
  assert.equal(other.has('c'), true)
  other.add('d')
  assert.equal(new BrowserTakeovers().has('c'), true)
  restarted.delete('a')
  assert.equal(new BrowserTakeovers().has('a'), false)
})
