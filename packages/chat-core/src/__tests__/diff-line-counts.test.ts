import { describe, expect, it } from 'vitest'
import { countDiffLines, filePatchFromPayload } from '../index'

const patch = (...lines: string[]) => [...lines, ''].join('\n')

describe('countDiffLines', () => {
  it('counts a changed SQL comment as one line in and one out', () => {
    expect(countDiffLines(patch(
      'diff --git a/db/schema.sql b/db/schema.sql',
      '--- a/db/schema.sql',
      '+++ b/db/schema.sql',
      '@@ -1,3 +1,3 @@',
      ' CREATE TABLE users (',
      '--- TODO: add email',
      '+-- email is required',
      '   id INTEGER PRIMARY KEY',
    ))).toEqual({ added: 1, removed: 1 })
  })

  it('counts removed Markdown frontmatter delimiters', () => {
    expect(countDiffLines(patch(
      '--- a/post.md',
      '+++ b/post.md',
      '@@ -1,4 +1,1 @@',
      '----',
      '-title: Hello',
      '----',
      ' Body',
    ))).toEqual({ added: 0, removed: 3 })
  })

  it('counts added lines that start with ++', () => {
    expect(countDiffLines(patch(
      '--- a/loop.c',
      '+++ b/loop.c',
      '@@ -1 +1,2 @@',
      ' int i = 0;',
      '+++i;',
    ))).toEqual({ added: 1, removed: 0 })
  })

  it('skips the file headers of every file in a multi-file patch', () => {
    expect(countDiffLines(patch(
      'diff --git a/a.ts b/a.ts',
      'index 1111111..2222222 100644',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      'diff --git a/b.ts b/b.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/b.ts',
      '@@ -0,0 +1,2 @@',
      '+one',
      '+two',
    ))).toEqual({ added: 3, removed: 1 })
  })

  it('reads a second file in a plain diff -u patch as headers, not changes', () => {
    expect(countDiffLines(patch(
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1,2 +1,2 @@',
      ' keep',
      '-old',
      '+new',
      '--- a/b.txt',
      '+++ b/b.txt',
      '@@ -1 +1 @@',
      '-x',
      '+y',
    ))).toEqual({ added: 2, removed: 2 })
  })

  it('does not count the "No newline at end of file" marker', () => {
    expect(countDiffLines(patch(
      '@@ -1 +1 @@',
      '-old',
      '\\ No newline at end of file',
      '+new',
      '\\ No newline at end of file',
    ))).toEqual({ added: 1, removed: 1 })
  })

  it('keeps the old header rule for hunks without line ranges', () => {
    expect(countDiffLines(patch(
      '*** Update File: a.ts',
      '@@',
      '-old',
      '+new',
      '+-- comment',
    ))).toEqual({ added: 2, removed: 1 })
  })

  it('counts bare +/- lines with no headers at all', () => {
    expect(countDiffLines(patch('-old', '+new', '+more'))).toEqual({ added: 2, removed: 1 })
  })
})

describe('filePatchFromPayload line counts', () => {
  it('uses the hunk lengths when the provider sends no counts', () => {
    const file = filePatchFromPayload({
      path: 'db/schema.sql',
      patch: patch(
        '--- a/db/schema.sql',
        '+++ b/db/schema.sql',
        '@@ -1,2 +1,2 @@',
        '--- TODO: add email',
        '+-- email is required',
        ' SELECT 1;',
      ),
    })
    expect({ linesAdded: file?.linesAdded, linesRemoved: file?.linesRemoved }).toEqual({ linesAdded: 1, linesRemoved: 1 })
  })
})
