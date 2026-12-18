export function getFileName(filePath?: string): string {
  if (!filePath) return ''
  const lastSlash = filePath.lastIndexOf('/')
  return lastSlash === -1 ? filePath : filePath.substring(lastSlash + 1)
}

export function getDirectoryName(path: string): string {
  const parts = path.split('/').filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : path || '.'
}

export function getDirectoryPath(filePath: string): string | null {
  const lastSlash = filePath.lastIndexOf('/')
  if (lastSlash === -1) return null
  return filePath.substring(0, lastSlash)
}

export function getDomain(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

/**
 * "Is this edit creating a brand new file?" — same rule used everywhere
 * we render an Edit/Write tool result: prefer the inferred answer (no
 * before-content + non-empty after-content), and fall back to whatever
 * the tool itself reported via `success.newFile` when we can't infer.
 */
export function deriveIsNewFile(
  beforeContent: string | undefined,
  afterContent: string | undefined,
  explicitNewFile?: unknown,
): boolean {
  if (!beforeContent && afterContent) return true
  return Boolean(explicitNewFile)
}

/**
 * Multi-file edits arrive as `success.files = [{ path, ... }, ...]`.
 * Return the array (filtered to plain objects) or an empty array; an
 * empty result is the renderer's signal to fall back to the single-file
 * branch.
 */
export function extractFileResults(success: unknown): Record<string, unknown>[] {
  if (!success || typeof success !== 'object') return []
  const candidate = (success as { files?: unknown }).files
  if (!Array.isArray(candidate)) return []
  return candidate.filter(
    (file): file is Record<string, unknown> => Boolean(file) && typeof file === 'object',
  )
}

/**
 * Per-file view-model derived from a single entry in `success.files`.
 * Centralizes the (slightly tedious) shape-and-fallback unwrapping the
 * UI components used to do inline.
 */
export interface FileResultViewModel {
  filePath: string
  beforeContent: string
  afterContent: string
  diffContent: string
  isNewFile: boolean
  linesAdded: number | undefined
  linesRemoved: number | undefined
  replacements: number | undefined
}

function readString(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key]
  return typeof value === 'string' ? value : undefined
}

function textFromContentBlock(value: unknown): string {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  const record = value as Record<string, unknown>
  if (typeof record.text === 'string') return record.text
  if (typeof record.content === 'string') return record.content
  if (typeof record.value === 'string') return record.value
  return ''
}

export function toolContentToString(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  if (Array.isArray(value)) {
    return value
      .map(textFromContentBlock)
      .filter((part) => part.length > 0)
      .join('\n')
  }
  return textFromContentBlock(value)
}

function isEmptyToolContentEnvelope(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (!Array.isArray(record.content) || record.content.length > 0) return false

  return Object.entries(record).every(([key, entry]) => {
    if (key === 'content') return true
    if (key === 'isError' && entry === false) return true
    return entry === undefined || entry === null
  })
}

function parseJsonValue(value: string): unknown {
  const trimmed = value.trim()
  if (!trimmed || !/^[{[]/.test(trimmed)) return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return undefined
  }
}

function parseLeadingJsonValue(value: string): { parsed: unknown; endIndex: number } | null {
  const startIndex = value.search(/\S/)
  if (startIndex === -1) return null

  const opening = value[startIndex]
  const closing = opening === '{' ? '}' : opening === '[' ? ']' : ''
  if (!closing) return null

  let depth = 0
  let inString = false
  let escaping = false

  for (let index = startIndex; index < value.length; index += 1) {
    const char = value[index]

    if (inString) {
      if (escaping) {
        escaping = false
      } else if (char === '\\') {
        escaping = true
      } else if (char === '"') {
        inString = false
      }
      continue
    }

    if (char === '"') {
      inString = true
      continue
    }
    if (char === opening) {
      depth += 1
    } else if (char === closing) {
      depth -= 1
      if (depth === 0) {
        const endIndex = index + 1
        try {
          return { parsed: JSON.parse(value.slice(startIndex, endIndex)), endIndex }
        } catch {
          return null
        }
      }
    }
  }

  return null
}

export function commandOutputToString(value: unknown): string {
  if (isEmptyToolContentEnvelope(value)) return ''

  if (typeof value === 'string') {
    const leading = parseLeadingJsonValue(value)
    if (leading && isEmptyToolContentEnvelope(leading.parsed)) {
      return commandOutputToString(value.slice(leading.endIndex).replace(/^\s+/, ''))
    }

    const parsed = parseJsonValue(value)
    return isEmptyToolContentEnvelope(parsed) ? '' : value
  }

  return toolContentToString(value)
}

export function singleFileSuccess(success: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(success.files) || success.files.length !== 1) return success
  const [file] = success.files
  return file && typeof file === 'object' && !Array.isArray(file)
    ? { ...(file as Record<string, unknown>), ...success }
    : success
}

export function mergeToolResultDetails(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const record = value as Record<string, unknown>
  const details = record.details
  if (!details || typeof details !== 'object' || Array.isArray(details)) return value
  return { ...record, ...(details as Record<string, unknown>) }
}

const FILE_WRITE_STATUS_RE =
  /^(?:successfully\s+)?(?:wrote|written|created|updated)\s+([\d,]+)\s+bytes?\s+to\s+.+$/i
const FILE_EDIT_STATUS_RE =
  /^(?:successfully\s+)?replaced\s+[\d,]+\s+block(?:s|\(s\))?\s+in\s+.+\.?$/i

export function isFileWriteStatusMessage(value: unknown): boolean {
  const text = toolContentToString(value).trim()
  return FILE_WRITE_STATUS_RE.test(text)
}

export function isFileEditStatusMessage(value: unknown): boolean {
  const text = toolContentToString(value).trim()
  return FILE_EDIT_STATUS_RE.test(text)
}

export function fileContentFromToolContent(value: unknown): string {
  return isFileWriteStatusMessage(value) || isFileEditStatusMessage(value)
    ? ''
    : toolContentToString(value)
}

export function bytesWrittenFromToolContent(value: unknown): number | undefined {
  const text = toolContentToString(value).trim()
  const match = text.match(FILE_WRITE_STATUS_RE)
  if (!match) return undefined
  const bytes = Number(match[1].replace(/,/g, ''))
  return Number.isFinite(bytes) ? bytes : undefined
}

function readNumber(source: Record<string, unknown>, key: string): number | undefined {
  const value = source[key]
  return typeof value === 'number' ? value : undefined
}

export function deriveFileResultViewModel(
  fileSuccess: Record<string, unknown>,
  index: number,
): FileResultViewModel {
  const filePath = String(fileSuccess.path ?? `file-${index + 1}`)
  const beforeContent = toolContentToString(fileSuccess.beforeFullFileContent)
  const afterContent =
    toolContentToString(fileSuccess.afterFullFileContent) ||
    fileContentFromToolContent(fileSuccess.content)
  const diffContent =
    readString(fileSuccess, 'diffString') ?? readString(fileSuccess, 'diff') ?? ''

  return {
    filePath,
    beforeContent,
    afterContent,
    diffContent,
    isNewFile: deriveIsNewFile(beforeContent, afterContent, fileSuccess.newFile),
    linesAdded: readNumber(fileSuccess, 'linesAdded'),
    linesRemoved: readNumber(fileSuccess, 'linesRemoved'),
    replacements: readNumber(fileSuccess, 'replacements'),
  }
}
