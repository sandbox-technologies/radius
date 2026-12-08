import type { BrowserShellReadTextFileRequest, BrowserShellReadTextFileResponse } from '@shared/files/contracts'

type ReadFile = (request: BrowserShellReadTextFileRequest) => Promise<BrowserShellReadTextFileResponse>

export function createWorktreeLinkResolver(readFile: ReadFile) {
  const results = new Map<string, Promise<boolean>>()

  async function checkWorktree(path: string) {
    try {
      // Linked checkouts have a .git file pointing into the common repo's worktrees directory.
      const result = await readFile({ path: `${path}/.git`, maxBytes: 8192 })
      return result.success && result.previewKind === 'text' && !result.truncated
        && /^gitdir: (?:.*[/\\])?worktrees[/\\][^/\\\r\n]+$/u.test(result.content.trimEnd())
    } catch {
      return false
    }
  }

  return (filePath: string) => {
    // Rendering a message should never initiate a network-share lookup.
    if (/^[/\\]{2}/u.test(filePath)) return Promise.resolve(false)
    const path = filePath.replace(/\/+$/u, '')
    const cached = results.get(path)
    if (cached) return cached
    if (results.size >= 512) {
      const oldest = results.keys().next()
      if (!oldest.done) results.delete(oldest.value)
    }
    const result = checkWorktree(path)
    results.set(path, result)
    return result
  }
}
