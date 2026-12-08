import assert from 'node:assert/strict'
import test from 'node:test'

import { createWorktreeLinkResolver } from '../../src/renderer/features/chat/components/worktree-link-resolver'

test('identifies linked checkout roots by their Git pointer and shares lookups', async () => {
  const pointers: Record<string, string> = {
    '/custom/checkout/.git': 'gitdir: ../../repo/.git/worktrees/feature\n',
    '/repo/submodule/.git': 'gitdir: ../.git/modules/submodule\n',
  }
  const reads: string[] = []
  const resolve = createWorktreeLinkResolver(async ({ path }) => {
    reads.push(path)
    const content = pointers[path]
    if (!content) throw new Error('Missing Git pointer')
    return { success: true, previewKind: 'text', path, content, sizeBytes: content.length,
      readBytes: content.length, truncated: false, mtimeMs: null }
  })

  assert.deepEqual(await Promise.all([resolve('/custom/checkout'), resolve('/custom/checkout/')]), [true, true])
  assert.deepEqual(reads, ['/custom/checkout/.git'])
  assert.equal(await resolve('/custom/checkout/README.md'), false)
  assert.equal(await resolve('/repo/submodule'), false)
  assert.equal(await resolve('//server/share'), false)
  assert.equal(reads.length, 3)
})
