/**
 * Convert files dropped on a terminal into paste-able shell text, mirroring
 * how native terminal emulators insert dropped file paths at the prompt.
 */

const SHELL_SAFE_PATH_PATTERN = /^[A-Za-z0-9_\-./~+@%:,]+$/
/**
 * Drop data types that carry native file paths. Electron writes them only for
 * a page registered with `nativeDropPaths` (see `surfaces.json`). The second
 * is the name older Electron builds used; newer builds write both.
 */
const NATIVE_FILE_PATHS_TYPES = [
  'application/x-electron-native-file-paths',
  'application/x-radius-native-file-paths',
] as const

export function quotePathForShellPaste(path: string): string {
  if (SHELL_SAFE_PATH_PATTERN.test(path)) return path
  return `'${path.replaceAll("'", "'\\''")}'`
}

/** Collect native files from both drag payload representations used by macOS. */
export function getDroppedFilesFromDataTransfer(dataTransfer: DataTransfer | null): File[] {
  if (!dataTransfer) return []
  const files: File[] = []
  const seen = new Set<File>()
  const append = (file: File | null) => {
    if (!file || seen.has(file)) return
    seen.add(file)
    files.push(file)
  }
  for (const file of Array.from(dataTransfer.files ?? [])) append(file)
  for (const item of Array.from(dataTransfer.items ?? [])) {
    if (item.kind === 'file') append(item.getAsFile())
  }
  return files
}

function parseNativeFilePaths(serialized: string): string[] {
  if (!serialized) return []
  try {
    const paths = JSON.parse(serialized) as unknown
    if (!Array.isArray(paths)) return []
    return paths.filter((path): path is string => typeof path === 'string' && path.length > 0)
  } catch {
    return []
  }
}

/** Read the native paths Electron adds to a drop on a page that opted in. */
export function getNativeDroppedFilePaths(dataTransfer: DataTransfer | null): string[] {
  if (!dataTransfer || typeof dataTransfer.getData !== 'function') return []
  for (const type of NATIVE_FILE_PATHS_TYPES) {
    let serialized = ''
    try {
      serialized = dataTransfer.getData(type)
    } catch {
      continue
    }
    const paths = parseNativeFilePaths(serialized)
    if (paths.length > 0) return paths
  }
  return []
}

export function buildDroppedPathsPasteText(paths: readonly string[]): string | null {
  const quoted: string[] = []
  const seenPaths = new Set<string>()
  for (const path of paths) {
    if (!path || seenPaths.has(path)) continue
    seenPaths.add(path)
    quoted.push(quotePathForShellPaste(path))
  }
  if (quoted.length === 0) return null
  return `${quoted.join(' ')} `
}

/**
 * Resolve dropped Files to quoted absolute paths joined for a single paste.
 * Returns null when no file has a filesystem path (e.g. images dragged from
 * a web page) or the preload does not expose getPathForFile.
 */
export function buildDroppedFilesPasteText(files: readonly File[]): string | null {
  const getPathForFile = window.browserShell?.getPathForFile
  if (typeof getPathForFile !== 'function') return null
  const paths: string[] = []
  for (const file of files) {
    let path = ''
    try {
      path = getPathForFile(file)
    } catch {
      continue
    }
    if (path) paths.push(path)
  }
  return buildDroppedPathsPasteText(paths)
}
