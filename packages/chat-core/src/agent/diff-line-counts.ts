export interface DiffLineCounts {
  added: number
  removed: number
}

const HUNK_HEADER = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/

/**
 * Lines a unified diff adds and removes.
 *
 * Inside a hunk, `---` and `+++` are ordinary content (a removed SQL `-- note`
 * line, YAML/Markdown `---`), so a hunk is read to the length its `@@` header
 * gives. Outside one (file headers, or a bare `@@` without line ranges) the
 * `---`/`+++` lines are skipped as file headers.
 */
export function countDiffLines(patch: string): DiffLineCounts {
  let added = 0
  let removed = 0
  let oldLeft = 0
  let newLeft = 0
  for (const line of patch.split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith('+')) {
        added += 1
        newLeft -= 1
      } else if (line.startsWith('-')) {
        removed += 1
        oldLeft -= 1
      } else if (!line.startsWith('\\')) {
        // Context line. `\ No newline at end of file` takes no room in the hunk.
        oldLeft -= 1
        newLeft -= 1
      }
      continue
    }
    const hunk = HUNK_HEADER.exec(line)
    if (hunk) {
      oldLeft = hunk[1] === undefined ? 1 : Number(hunk[1])
      newLeft = hunk[2] === undefined ? 1 : Number(hunk[2])
      continue
    }
    if (!line || line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue
    if (line.startsWith('+')) added += 1
    else if (line.startsWith('-')) removed += 1
  }
  return { added, removed }
}
