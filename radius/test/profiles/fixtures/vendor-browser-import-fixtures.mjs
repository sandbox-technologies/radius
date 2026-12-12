#!/usr/bin/env node
// Import only pinned, synthetic upstream test assets. Never read browser profiles.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const destination = resolve(dirname(fileURLToPath(import.meta.url)), 'upstream-import')
const sources = {
  ardia: {
    repository: 'https://github.com/ardia-browser/ardia',
    revision: '7680d16979b3df05ea568933516e5fe4bfdcd540',
    paths: ['LICENSE.Apache-2.0', 'NOTICE', 'packages/import/README.md', 'packages/import/fixtures', 'packages/import/tests', 'packages/import/scripts/e2e_fixture.py', 'packages/import/scripts/e2e.mjs'],
  },
  yab: {
    repository: 'https://github.com/yetanotherbrowser/yab',
    revision: '5a9b57a94cdfbc9bb181b8bab26c1f0611ddf245',
    paths: ['LICENSE', 'NOTICE', ...['ArcSidebarTests', 'ArcImportSpaceTests', 'BrowserImportTests', 'FirefoxImportTests', 'SafariImportTests', 'DiaProfilesTests', 'DiaTabsFallbackTests', 'DiaBookmarkSpaceTests'].map(name => `Tests/FastTests/${name}.swift`)],
  },
}
const args = process.argv.slice(2)
if (args.length !== 2) throw new Error('Usage: node test/profiles/fixtures/vendor-browser-import-fixtures.mjs <Ardia git checkout> <Yab git checkout>. Reads pinned Git blobs, not working-tree files; no network or personal data access.')
const files = {}
function emit(relative, bytes) {
  const path = resolve(destination, relative)
  assert.ok(path.startsWith(`${destination}/`))
  // Do not overwrite hand-edited fixtures. A deliberate upstream refresh needs review.
  if (existsSync(path)) assert.ok(readFileSync(path).equals(bytes), `Existing fixture differs: ${relative}`)
  else { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, bytes, { flag: 'wx' }) }
}
for (const [index, [name, source]] of Object.entries(sources).entries()) {
  const cwd = resolve(args[index])
  const git = (...argv) => execFileSync('git', argv, { cwd, maxBuffer: 16 * 1024 * 1024 })
  const entries = git('ls-tree', '-rz', source.revision, '--', ...source.paths).toString().split('\0').filter(Boolean)
  assert.ok(entries.length > 0, `No ${name} assets at pinned revision`)
  for (const entry of entries) {
    const match = /^(100644|100755) blob ([a-f0-9]+)\t(.+)$/.exec(entry)
    assert.ok(match, `Only regular Git blobs may be vendored: ${entry}`)
    const [, , blob, path] = match
    assert.ok(!path.split('/').includes('..'))
    const bytes = git('cat-file', 'blob', blob)
    const relative = `${name}/${path}`
    emit(relative, bytes)
    files[relative] = { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  }
}
emit('manifest.json', Buffer.from(`${JSON.stringify({ schema: 1, syntheticOnly: true, sources, files }, null, 2)}\n`))
console.log(`Verified/vendored ${Object.keys(files).length} pinned test assets into ${destination}`)
