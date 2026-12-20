import { filePatchFromPayload } from '@inspector/chat-core'
import { describe, expect, it } from 'vitest'

import { singleFileSuccess } from '../../helpers/toolViewUtils'
import { describeFileChange } from '../fileChangeModel'

describe('describeFileChange', () => {
  it('reads the patch from the file without persisting another copy on the result', () => {
    const file = { path: 'app.ts', patch: '@@ -1 +1 @@\n-old\n+new' }
    const result = { files: [file] }
    expect(singleFileSuccess(result).patch).toBe(file.patch)
    expect(describeFileChange({ args: {}, success: result })).toMatchObject({ fileName: 'app.ts', plus: 1, minus: 1 })
    expect(result).not.toHaveProperty('patch')
  })

  it('keeps an explicit modify kind authoritative over content-like args', () => {
    expect(describeFileChange({
      args: { path: 'index.html', content: '<main>replacement</main>' },
      success: {
        path: 'index.html',
        kind: 'modify',
        newFile: true,
        patch: '@@ -1 +1 @@\n-old\n+new',
      },
    })).toMatchObject({
      verb: 'edited',
      path: 'index.html',
      fileName: 'index.html',
      plus: 1,
      minus: 1,
    })
  })

  it('counts changed lines that start with -- from the hunk, not as file headers', () => {
    expect(describeFileChange({
      args: { path: 'db/schema.sql' },
      success: {
        path: 'db/schema.sql',
        diffString: '--- a/db/schema.sql\n+++ b/db/schema.sql\n@@ -1,2 +1,2 @@\n--- TODO: add email\n+-- email is required\n SELECT 1;\n',
      },
    })).toMatchObject({ plus: 1, minus: 1 })
  })

  it('recognizes inferred creates and deletes when no canonical kind is available', () => {
    expect(describeFileChange({
      args: { path: 'src/new.ts', content: 'export const created = true' },
      success: {},
    }).verb).toBe('created')

    expect(describeFileChange({
      args: { path: 'src/old.ts' },
      success: {
        files: [filePatchFromPayload({ path: 'src/old.ts', beforeFullFileContent: 'export const removed = true' })],
      },
    }).verb).toBe('deleted')
  })

  it('uses canonical data from a single-file aggregate snapshot', () => {
    expect(describeFileChange({
      args: { path: 'fallback.ts' },
      success: {
        files: [{
          path: 'src/app.ts',
          kind: { type: 'modify' },
          linesAdded: 8,
          linesRemoved: 3,
        }],
      },
    })).toMatchObject({
      verb: 'edited',
      path: 'src/app.ts',
      fileName: 'app.ts',
      plus: 8,
      minus: 3,
    })
  })

  it('resolves a project-relative file path against its absolute project path', () => {
    expect(describeFileChange({
      projectPath: '/Users/test/Documents/Radius/2026-08-24-make-a-test-md-file',
      args: { path: 'Documents/Radius/2026-08-24-make-a-test-md-file/test.md' },
      success: {
        path: 'Documents/Radius/2026-08-24-make-a-test-md-file/test.md',
        kind: 'add',
        linesAdded: 3,
        linesRemoved: 0,
      },
    })).toMatchObject({
      path: '/Users/test/Documents/Radius/2026-08-24-make-a-test-md-file/test.md',
      fileName: 'test.md',
      verb: 'created',
      plus: 3,
      minus: 0,
    })
  })

  it('keeps an absolute file path unchanged when project context is present', () => {
    expect(describeFileChange({
      projectPath: '/Users/test/Documents/Radius/example-project',
      args: { path: '/Users/test/Documents/Radius/example-project/test.md' },
      success: {},
    }).path).toBe('/Users/test/Documents/Radius/example-project/test.md')
  })

  it('marks a multi-file summary path as aggregate display text', () => {
    expect(describeFileChange({
      args: { path: '5 files' },
      success: {
        path: '5 files',
        files: [
          { path: 'src/a.ts', kind: 'modify', linesAdded: 3, linesRemoved: 1 },
          { path: 'src/b.ts', kind: 'add', linesAdded: 5, linesRemoved: 0 },
        ],
        linesAdded: 8,
        linesRemoved: 1,
      },
    })).toMatchObject({
      verb: 'edited',
      path: '5 files',
      fileName: '5 files',
      isMultiFile: true,
      plus: 8,
      minus: 1,
    })
  })

  it('marks an empty snapshot summary path as aggregate display text', () => {
    expect(describeFileChange({
      args: { path: '0 files' },
      success: {
        path: '0 files',
        files: [],
        linesAdded: 0,
        linesRemoved: 0,
      },
    })).toMatchObject({
      path: '0 files',
      fileName: '0 files',
      isMultiFile: true,
      plus: 0,
      minus: 0,
    })
  })
})
