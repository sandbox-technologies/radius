import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import test from 'node:test'

test('AppKit activation and Node FIFO deliver once, in order, only to a live shell', {
  skip: process.platform !== 'darwin', timeout: 60_000,
}, () => {
  const headers = [
    process.env.RADIUS_NODE_HEADERS,
    resolve(process.execPath, '../../include/node'),
    join(homedir(), 'Library/Caches/node-gyp', process.versions.node, 'include/node'),
  ].find(dir => dir && existsSync(join(dir, 'node_api.h')))
  assert(headers, 'Set RADIUS_NODE_HEADERS to a directory containing node_api.h')
  const scratch = mkdtempSync(join(tmpdir(), 'radius-intent-queue-'))
  try {
    const binary = join(scratch, 'queue')
    execFileSync('clang++', ['-std=c++20', '-O1', '-fobjc-arc', '-I', headers,
      '-framework', 'AppKit', '-Wl,-undefined,dynamic_lookup',
      join(import.meta.dirname, 'fixtures/intent-queue.mm'), '-o', binary], { timeout: 45_000 })
    execFileSync(binary, [], { timeout: 5000 })
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
