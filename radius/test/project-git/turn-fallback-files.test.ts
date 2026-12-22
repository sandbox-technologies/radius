import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeTurnFilePath } from '../../src/renderer/features/project-git/diff/lib/turn-fallback-files.ts'

test('turn fallback rejects absolute paths outside the project or without a project root', () => {
  assert.equal(normalizeTurnFilePath('/work/other/c.ts', '/work/proj'), null)
  assert.equal(normalizeTurnFilePath('/work/other/c.ts', ''), null)
  assert.equal(normalizeTurnFilePath('/work/proj2/c.ts', '/work/proj'), null)
  assert.equal(normalizeTurnFilePath('D:\\work\\c.ts', 'C:\\work'), null)
  assert.equal(normalizeTurnFilePath('\\\\server\\other\\c.ts', '\\\\server\\proj'), null)
  assert.equal(normalizeTurnFilePath('/work/proj/../c.ts', '/work/proj'), null)
  assert.equal(normalizeTurnFilePath('../c.ts', '/work/proj'), null)
})

test('turn fallback keeps relative paths and strips only the matching project root', () => {
  assert.equal(normalizeTurnFilePath('src/c.ts', ''), 'src/c.ts')
  assert.equal(normalizeTurnFilePath('/work/proj/src/c.ts', '/work/proj/'), 'src/c.ts')
  assert.equal(normalizeTurnFilePath('C:\\work\\src\\c.ts', 'C:\\work'), 'src/c.ts')
  assert.equal(normalizeTurnFilePath('/src/c.ts', '/'), 'src/c.ts')
})
