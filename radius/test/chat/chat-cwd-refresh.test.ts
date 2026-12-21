import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { lookupExistingCwdForChat, lookupMovedLocalCwdForChat } from '../../src/main/lib/chat/chat-cwd'

test('desktop sees daemon changes to both working folder maps', t => {
  const root = mkdtempSync(join(tmpdir(), 'radius-cwd-'))
  const previous = process.env.RADIUS_USER_DATA_PATH
  t.after(() => {
    if (previous === undefined) delete process.env.RADIUS_USER_DATA_PATH
    else process.env.RADIUS_USER_DATA_PATH = previous
    rmSync(root, { recursive: true, force: true })
  })
  process.env.RADIUS_USER_DATA_PATH = root
  for (const [file, lookup] of [
    ['chat-cwd-map.json', lookupExistingCwdForChat],
    ['chat-moved-cwd-map.json', lookupMovedLocalCwdForChat],
  ] as const) {
    const path = join(root, file)
    writeFileSync(path, JSON.stringify({ chat: tmpdir() }))
    assert.equal(lookup('chat'), tmpdir())
    writeFileSync(path, JSON.stringify({ chat: root }))
    assert.equal(lookup('chat'), root)
    writeFileSync(path, '{}')
    assert.equal(lookup('chat'), null)
  }
})
