import { shellArgPath } from '@inspector/chat-core'

import {
  fileContentFromToolContent,
  getFileName,
  toolContentToString,
} from '../helpers/toolViewUtils'

export type FileChangeVerb = 'created' | 'edited' | 'deleted'

export type FileChangeDescription = {
  verb: FileChangeVerb
  path: string
  fileName: string
  isMultiFile: boolean
  plus?: number
  minus?: number
}

type FileChangePayload = {
  args: Record<string, unknown>
  projectPath?: string
  success: Record<string, unknown>
  streamingOutput?: string
}

function isAbsoluteFilePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:\//u.test(path)
}

function pathSegmentsOverlap(
  projectSegments: string[],
  fileSegments: string[],
  overlap: number,
): boolean {
  const projectStart = projectSegments.length - overlap
  for (let index = 0; index < overlap; index += 1) {
    if (projectSegments[projectStart + index] !== fileSegments[index]) return false
  }
  return true
}

function resolveFileChangePath(path: string, projectPath?: string): string {
  const normalizedPath = path.trim().replace(/\\/g, '/')
  const normalizedProjectPath = projectPath?.trim().replace(/\\/g, '/').replace(/\/+$/u, '') ?? ''
  if (!normalizedPath || !normalizedProjectPath || isAbsoluteFilePath(normalizedPath)) {
    return normalizedPath || path
  }

  const fileSegments = normalizedPath.replace(/^\.\//u, '').split('/').filter(Boolean)
  const projectSegments = normalizedProjectPath.split('/').filter(Boolean)
  let overlap = Math.min(fileSegments.length, projectSegments.length)
  while (overlap > 0 && !pathSegmentsOverlap(projectSegments, fileSegments, overlap)) {
    overlap -= 1
  }

  const relativeSegments = fileSegments.slice(overlap)
  return relativeSegments.length > 0
    ? `${normalizedProjectPath}/${relativeSegments.join('/')}`
    : normalizedProjectPath
}

function countPatchLines(patch: string | undefined, prefix: '+' | '-'): number | undefined {
  if (!patch) return undefined
  let count = 0
  for (const line of patch.split('\n')) {
    if (!line || line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue
    if (line.startsWith(prefix)) count += 1
  }
  return count
}

function singleFileSuccess(success: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(success.files) || success.files.length !== 1) return success
  const [file] = success.files
  return file && typeof file === 'object' && !Array.isArray(file)
    ? { ...(file as Record<string, unknown>), ...success }
    : success
}

function explicitFileKind(file: Record<string, unknown>): string {
  if (typeof file.kind === 'string') return file.kind.toLowerCase()
  if (file.kind && typeof file.kind === 'object' && typeof (file.kind as { type?: unknown }).type === 'string') {
    return (file.kind as { type: string }).type.toLowerCase()
  }
  return ''
}

function fileChangeVerb(
  file: Record<string, unknown>,
  beforeContent: string,
  afterContent: string,
): FileChangeVerb {
  const kind = explicitFileKind(file)
  const explicitlyCreated = kind
    ? kind === 'add' || kind === 'create'
    : file.newFile === true
  const explicitlyDeleted = kind === 'delete' || kind === 'deleted' || kind === 'remove'
  const explicitlyModified = kind === 'modify' || kind === 'modified' || kind === 'update'

  if (explicitlyDeleted || (!explicitlyModified && Boolean(beforeContent && !afterContent && !explicitlyCreated))) {
    return 'deleted'
  }
  if (explicitlyCreated || (!explicitlyModified && !explicitlyDeleted && Boolean(!beforeContent && afterContent))) {
    return 'created'
  }
  return 'edited'
}

export function describeFileChange({
  args,
  projectPath,
  success,
  streamingOutput,
}: FileChangePayload): FileChangeDescription {
  const isMultiFile = Array.isArray(success.files) && success.files.length !== 1
  const file = singleFileSuccess(success)
  const path = resolveFileChangePath(shellArgPath(file) || shellArgPath(args) || 'file', projectPath)
  const beforeContent = toolContentToString(file.beforeFullFileContent)
  const afterContent =
    toolContentToString(file.afterFullFileContent) ||
    fileContentFromToolContent(file.content) ||
    toolContentToString(args.content)
  const diff =
    toolContentToString(file.patch) ||
    toolContentToString(file.diffString) ||
    toolContentToString(file.diff) ||
    fileContentFromToolContent(streamingOutput)

  return {
    verb: fileChangeVerb(file, beforeContent, afterContent),
    path,
    fileName: getFileName(path) || path,
    isMultiFile,
    plus: typeof file.linesAdded === 'number' ? file.linesAdded : countPatchLines(diff, '+'),
    minus: typeof file.linesRemoved === 'number' ? file.linesRemoved : countPatchLines(diff, '-'),
  }
}
