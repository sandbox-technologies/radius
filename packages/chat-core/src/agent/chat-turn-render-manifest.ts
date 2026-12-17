import type { AgentEventItem, AgentRunEntry, ToolItem } from './output-types'
import { isCompactionItem, isPlanItem } from './tool-semantics'

const MAX_TEXT_BLOCKS = 64
const MAX_CODE_BLOCKS_PER_TEXT = 32
const MAX_WORK_BLOCKS = 32
const TURN_WORKTREE_DIFF_TOOL_NAME = 'turnworktreediff'

/** Compact, string-free markdown geometry used by historical turn placeholders. */
export interface ChatTextRenderManifest {
  proseCharacterCount: number
  proseExplicitLineCount: number
  codeBlockLineCounts: number[]
  imageCount: number
  blockBreakCount: number
  headingCount: number
  listItemCount: number
  tableRowCount: number
}

/** Geometry of one Worked disclosure. Completed error blocks remain expanded. */
export interface ChatWorkBlockRenderManifest {
  itemCount: number
  toolRowCount: number
  hasError: boolean
  /** Completed duration used by the pending Worked header. */
  durationMs?: number
  expandedTextBlocks: ChatTextRenderManifest[]
  pinnedStatusBlocks: ChatTextRenderManifest[]
  /** Ordered visible structure inside the Worked disclosure. */
  segments: ChatWorkBlockSegmentRenderManifest[]
}

export type ChatWorkBlockSegmentRenderManifest =
  | { kind: 'work' }
  | { kind: 'context-compaction' }
  | { kind: 'compaction-tool' }
  | {
      kind: 'steering'
      /** Zero-based index into the turn's steering user messages. */
      steerOrdinal: number
      steeringSource?: string
      status: ChatTextRenderManifest
    }
  | { kind: 'reconnecting'; status: ChatTextRenderManifest }

export type ChatTurnRenderBlockManifest =
  | { kind: 'work'; blockIndex: number }
  | { kind: 'final-assistant'; blockIndex: number }
  | { kind: 'top-level-status'; blockIndex: number }
  | { kind: 'plan-document'; blockIndex: number }
  | { kind: 'context-compaction' }
  | { kind: 'compaction-tool' }
  | { kind: 'file-summary'; blockIndex: number }

/**
 * A bounded, serializable description of the surfaces a completed turn renders.
 * It intentionally contains no transcript strings or tool payloads.
 */
export interface ChatTurnRenderManifest {
  version: 2
  finalAssistantBlocks: ChatTextRenderManifest[]
  topLevelStatusBlocks: ChatTextRenderManifest[]
  planDocumentBlocks: ChatTextRenderManifest[]
  workBlocks: ChatWorkBlockRenderManifest[]
  contextCompactionCount: number
  compactionToolCount: number
  fileSummaryCounts: number[]
  /** Top-level presentation order shared by pending and rich rows. */
  orderedBlocks: ChatTurnRenderBlockManifest[]
}

/** Exact text-bearing presentation model used to prepare deterministic layout. */
export interface ChatWorkBlockRenderSource {
  itemCount: number
  toolRowCount: number
  hasError: boolean
  durationMs?: number
  expandedTextBlocks: string[]
  pinnedStatusBlocks: string[]
  segments: ChatWorkBlockSegmentRenderSource[]
}

export type ChatWorkBlockSegmentRenderSource =
  | { kind: 'work' }
  | { kind: 'context-compaction' }
  | { kind: 'compaction-tool' }
  | { kind: 'steering'; steerOrdinal: number; steeringSource?: string; status: string }
  | { kind: 'reconnecting'; status: string }

/**
 * Canonical transcript presentation before text is measured. This is built
 * from the same event semantics as the compact historical manifest, but is
 * normally local-only. Restoration can retain a bounded copy of visible text
 * via buildChatTurnRestorationSource; collapsed tool output is never retained.
 */
export interface ChatTurnRenderSource {
  version: 1
  finalAssistantBlocks: string[]
  topLevelStatusBlocks: string[]
  planDocumentBlocks: string[]
  workBlocks: ChatWorkBlockRenderSource[]
  contextCompactionCount: number
  compactionToolCount: number
  fileSummaryCounts: number[]
  orderedBlocks: ChatTurnRenderBlockManifest[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function boundedPush<T>(values: T[], value: T, max: number): void {
  if (values.length < max) values.push(value)
}

/** Split fenced code from wrapping prose without retaining either string. */
export function buildChatTextRenderManifest(text: string): ChatTextRenderManifest {
  const codeBlockLineCounts: number[] = []
  const proseLines: string[] = []
  let codeLineCount = 0
  let inFence = false

  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      if (inFence) {
        boundedPush(codeBlockLineCounts, Math.max(1, codeLineCount), MAX_CODE_BLOCKS_PER_TEXT)
        codeLineCount = 0
      }
      inFence = !inFence
      continue
    }
    if (inFence) codeLineCount += 1
    else proseLines.push(line)
  }
  if (inFence) {
    boundedPush(codeBlockLineCounts, Math.max(1, codeLineCount), MAX_CODE_BLOCKS_PER_TEXT)
  }

  const prose = proseLines.join('\n')
  return {
    proseCharacterCount: prose.length,
    proseExplicitLineCount: Math.max(1, proseLines.length),
    codeBlockLineCounts,
    imageCount: Math.min(16, (prose.match(/!\[[^\]]*\]\([^)]*\)/g) ?? []).length),
    blockBreakCount: Math.min(128, (prose.match(/\n\s*\n/g) ?? []).length),
    headingCount: Math.min(64, proseLines.filter((line) => /^\s{0,3}#{1,6}\s+/.test(line)).length),
    listItemCount: Math.min(256, proseLines.filter((line) => /^\s*(?:[-+*]|\d+[.)])\s+/.test(line)).length),
    tableRowCount: Math.min(128, proseLines.filter((line) => /^\s*\|.*\|\s*$/.test(line)).length),
  }
}

function isContextCompactionItem(item: AgentEventItem): boolean {
  if (item.kind !== 'system') return false
  const message = item.message.trim().toLowerCase()
  return message === '[compacting]'
    || message === '[compacted]'
    || message === 'automatically compacting context'
    || message === 'context automatically compacted'
}

function isStatusItem(item: AgentEventItem): boolean {
  return item.kind === 'system' && item.display === 'status'
}

function isSteeringStatus(item: AgentEventItem): boolean {
  return isStatusItem(item)
    && item.kind === 'system'
    && (item.presentation === 'steering' || item.message.trim() === 'Steered conversation')
}

function isReconnectStatus(item: AgentEventItem): boolean {
  return isStatusItem(item) && item.kind === 'system' && item.presentation === 'reconnecting'
}

function toolPayload(item: ToolItem): {
  args: Record<string, unknown>
  success: Record<string, unknown>
  failed: boolean
} {
  const payload = isPlainObject(item.payload) ? item.payload : {}
  const result = isPlainObject(payload.result) ? payload.result : {}
  return {
    args: isPlainObject(payload.args) ? payload.args : {},
    success: isPlainObject(result.success) ? result.success : {},
    failed: result.error !== undefined && result.error !== null,
  }
}

function planMarkdown(item: ToolItem): string | null {
  if (!isPlanItem(item.tool, item.toolName)) return null
  const { args, success } = toolPayload(item)
  const value = success.markdown ?? args.markdown ?? args.plan
  if (typeof value !== 'string' || !value.trim()) return null
  return value
}

function isTurnDiffTool(item: ToolItem): boolean {
  return item.toolName?.trim().toLowerCase() === TURN_WORKTREE_DIFF_TOOL_NAME
}

function isTurnDiffSurface(item: AgentEventItem): boolean {
  if (item.kind === 'tool') return isTurnDiffTool(item)
  if (item.kind === 'explore') return item.items.length > 0 && item.items.every(isTurnDiffTool)
  if (item.kind !== 'interleaved-explore') return false
  let found = false
  for (const child of item.items) {
    if (child.kind === 'thinking-segment') {
      if (child.text.trim()) return false
      continue
    }
    if (!isTurnDiffTool(child)) return false
    found = true
  }
  return found
}

function isRenderable(item: AgentEventItem): boolean {
  if (isTurnDiffSurface(item)) return false
  switch (item.kind) {
    case 'assistant':
      return Boolean(item.asyncQuestions?.length) || item.text.trim().length > 0
    case 'thinking':
      return item.text.trim().length > 0 || (item.kind === 'thinking' && Boolean(item.children?.some(isRenderable)))
    case 'system':
    case 'error':
      return item.message.trim().length > 0
    case 'log':
      return item.text.trim().length > 0
    case 'tool':
      return true
    case 'explore':
      return item.items.some(isRenderable)
    case 'interleaved-explore':
      return item.items.some((child) => child.kind === 'thinking-segment'
        ? child.text.trim().length > 0
        : isRenderable(child))
  }
}

function visitTools(item: AgentEventItem, visit: (tool: ToolItem) => void): void {
  if (item.kind === 'tool') {
    visit(item)
    return
  }
  if (item.kind === 'thinking') {
    for (const child of item.children ?? []) visitTools(child, visit)
    return
  }
  if (item.kind === 'explore') {
    for (const child of item.items) visitTools(child, visit)
    return
  }
  if (item.kind === 'interleaved-explore') {
    for (const child of item.items) {
      if (child.kind === 'tool') visit(child)
    }
  }
}

function isFileChangeTool(item: ToolItem): boolean {
  const { failed } = toolPayload(item)
  if (failed) return false
  const name = item.toolName?.toLowerCase() ?? ''
  return isTurnDiffTool(item)
    || item.tool?.kind === 'edit'
    || item.tool?.kind === 'write'
    || /(?:^|_)(write|create|edit|patch|applypatch|filechange)(?:$|_)/.test(name)
    || name === 'str_replace'
    || name === 'str_replace_editor'
    || name === 'apply_diff'
}

function fileChangeCount(items: readonly AgentEventItem[]): number {
  const tools: ToolItem[] = []
  for (const item of items) visitTools(item, (tool) => {
    if (isFileChangeTool(tool)) tools.push(tool)
  })
  const turnSnapshots = tools.filter((tool) => toolPayload(tool).success.snapshotScope === 'turn')
  const summaryTools = turnSnapshots.length > 0 ? [turnSnapshots[turnSnapshots.length - 1]] : tools
  const paths = new Set<string>()
  summaryTools.forEach((tool, toolIndex) => {
    const { args, success } = toolPayload(tool)
    const files = Array.isArray(success.files) ? success.files.filter(isPlainObject) : []
    if (files.length > 0) {
      files.forEach((file, fileIndex) => {
        const path = file.path ?? args.path ?? args.file_path ?? args.filePath ?? args.target_file ?? args.targetFile
        paths.add(typeof path === 'string' && path.trim() ? path.trim() : `${toolIndex}:${fileIndex}`)
      })
      return
    }
    if (Array.isArray(success.files)) return
    const path = success.path ?? args.path ?? args.file_path ?? args.filePath ?? args.target_file ?? args.targetFile
    paths.add(typeof path === 'string' && path.trim() ? path.trim() : `${toolIndex}:0`)
  })
  return paths.size
}

function collectExpandedWorkSource(item: AgentEventItem, block: ChatWorkBlockRenderSource): void {
  block.itemCount += 1
  if (item.kind === 'tool') {
    block.toolRowCount += 1
    return
  }
  if (item.kind === 'thinking') {
    if (item.text.trim()) {
      boundedPush(block.expandedTextBlocks, item.text, MAX_TEXT_BLOCKS)
    }
    for (const child of item.children ?? []) collectExpandedWorkSource(child, block)
    return
  }
  if (item.kind === 'explore') {
    for (const child of item.items) collectExpandedWorkSource(child, block)
    return
  }
  if (item.kind === 'interleaved-explore') {
    for (const child of item.items) {
      if (child.kind === 'thinking-segment') {
        if (child.text.trim()) {
          boundedPush(block.expandedTextBlocks, child.text, MAX_TEXT_BLOCKS)
        }
      } else collectExpandedWorkSource(child, block)
    }
    return
  }
  const text = item.kind === 'assistant'
    ? item.asyncQuestions?.length ? item.asyncQuestions.map((question) => question.question).join('\n\n') : item.text
    : item.kind === 'error'
      ? [typeof item.details?.title === 'string' ? item.details.title : item.message,
          typeof item.details?.guidance === 'string' ? item.details.guidance : ''].filter(Boolean).join('\n')
      : item.kind === 'log'
        ? item.text
        : item.kind === 'system'
          ? item.message
          : ''
  if (text.trim()) boundedPush(block.expandedTextBlocks, text, MAX_TEXT_BLOCKS)
  if (item.kind === 'error') block.hasError = true
}

function nextWorkIndex(items: readonly AgentEventItem[], afterIndex: number): number {
  for (let index = afterIndex + 1; index < items.length; index += 1) {
    const item = items[index]
    if (!isRenderable(item) || isTurnDiffSurface(item)) continue
    if (isContextCompactionItem(item)) continue
    if (item.kind === 'tool' && (isCompactionItem(item.tool, item.toolName) || planMarkdown(item))) continue
    if (isStatusItem(item) && !isSteeringStatus(item) && !isReconnectStatus(item)) continue
    if (item.kind !== 'assistant') return index
  }
  return items.length
}

function itemTiming(item: AgentEventItem): { startedAtMs?: number; completedAtMs?: number } {
  let startedAtMs = 'startedAtMs' in item && typeof item.startedAtMs === 'number'
    ? item.startedAtMs
    : undefined
  let completedAtMs = 'completedAtMs' in item && typeof item.completedAtMs === 'number'
    ? item.completedAtMs
    : undefined
  const include = (child: AgentEventItem) => {
    const timing = itemTiming(child)
    if (timing.startedAtMs !== undefined) {
      startedAtMs = startedAtMs === undefined ? timing.startedAtMs : Math.min(startedAtMs, timing.startedAtMs)
    }
    if (timing.completedAtMs !== undefined) {
      completedAtMs = completedAtMs === undefined
        ? timing.completedAtMs
        : Math.max(completedAtMs, timing.completedAtMs)
    }
  }
  if (item.kind === 'thinking') {
    for (const child of item.children ?? []) include(child)
  } else if (item.kind === 'explore') {
    for (const child of item.items) include(child)
  } else if (item.kind === 'interleaved-explore') {
    for (const child of item.items) {
      if (child.kind === 'tool') include(child)
    }
  }
  return { startedAtMs, completedAtMs }
}

function appendRunSource(
  run: AgentRunEntry,
  source: ChatTurnRenderSource,
  state: { nextSteerOrdinal: number },
): void {
  const items = run.items
  // The forward pass asks in increasing index order. Reuse each match
  // until we pass it; items.length also caches an exhausted suffix.
  let nextWork = -1
  const hasLaterWork = (index: number) => {
    if (nextWork <= index) nextWork = nextWorkIndex(items, index)
    return nextWork < items.length
  }
  const firstRunWorkBlockIndex = source.workBlocks.length
  let lastAssistantIndex = -1
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const candidate = items[index]
    if (candidate.kind === 'assistant' && candidate.text.trim()) {
      lastAssistantIndex = index
      break
    }
  }

  let pendingWork: ChatWorkBlockRenderSource | null = null
  let pendingWorkStartedAtMs: number | undefined
  let pendingWorkCompletedAtMs: number | undefined
  let runHasFinalAssistant = false
  let runHasError = false
  const flushWork = () => {
    if (!pendingWork || pendingWork.segments.length === 0) {
      pendingWork = null
      return
    }
    if (pendingWorkStartedAtMs !== undefined && pendingWorkCompletedAtMs !== undefined) {
      pendingWork.durationMs = Math.max(0, pendingWorkCompletedAtMs - pendingWorkStartedAtMs)
    }
    const blockIndex = source.workBlocks.length
    boundedPush(source.workBlocks, pendingWork, MAX_WORK_BLOCKS)
    if (source.workBlocks.length > blockIndex) {
      source.orderedBlocks.push({ kind: 'work', blockIndex })
    }
    pendingWork = null
    pendingWorkStartedAtMs = undefined
    pendingWorkCompletedAtMs = undefined
  }
  const workBlock = (): ChatWorkBlockRenderSource => {
    if (!pendingWork) {
      pendingWork = {
        itemCount: 0,
        toolRowCount: 0,
        hasError: false,
        expandedTextBlocks: [],
        pinnedStatusBlocks: [],
        segments: [],
      }
    }
    return pendingWork
  }
  const recordWorkTiming = (item: AgentEventItem) => {
    const timing = itemTiming(item)
    if (timing.startedAtMs !== undefined) {
      pendingWorkStartedAtMs = pendingWorkStartedAtMs === undefined
        ? timing.startedAtMs
        : Math.min(pendingWorkStartedAtMs, timing.startedAtMs)
    }
    if (timing.completedAtMs !== undefined) {
      pendingWorkCompletedAtMs = pendingWorkCompletedAtMs === undefined
        ? timing.completedAtMs
        : Math.max(pendingWorkCompletedAtMs, timing.completedAtMs)
    }
  }
  const ensureWorkSegment = (block: ChatWorkBlockRenderSource) => {
    if (block.segments[block.segments.length - 1]?.kind !== 'work') {
      block.segments.push({ kind: 'work' })
    }
  }

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (!isRenderable(item)) continue

    if (isContextCompactionItem(item)) {
      source.contextCompactionCount += 1
      if (pendingWork) {
        workBlock().segments.push({ kind: 'context-compaction' })
        recordWorkTiming(item)
      } else source.orderedBlocks.push({ kind: 'context-compaction' })
      continue
    }
    if (item.kind === 'tool' && isCompactionItem(item.tool, item.toolName)) {
      source.compactionToolCount += 1
      if (pendingWork) {
        workBlock().segments.push({ kind: 'compaction-tool' })
        recordWorkTiming(item)
      } else source.orderedBlocks.push({ kind: 'compaction-tool' })
      continue
    }
    if (item.kind === 'tool') {
      const markdown = planMarkdown(item)
      if (markdown) {
        flushWork()
        const blockIndex = source.planDocumentBlocks.length
        boundedPush(source.planDocumentBlocks, markdown, MAX_TEXT_BLOCKS)
        if (source.planDocumentBlocks.length > blockIndex) {
          source.orderedBlocks.push({ kind: 'plan-document', blockIndex })
        }
        continue
      }
    }
    if (item.kind === 'system'
      && isStatusItem(item)
      && !isSteeringStatus(item)
      && !isReconnectStatus(item)) {
      flushWork()
      const blockIndex = source.topLevelStatusBlocks.length
      boundedPush(source.topLevelStatusBlocks, item.message, MAX_TEXT_BLOCKS)
      if (source.topLevelStatusBlocks.length > blockIndex) {
        source.orderedBlocks.push({ kind: 'top-level-status', blockIndex })
      }
      continue
    }

    if (item.kind === 'assistant'
      && !item.asyncQuestions?.length
      && item.delivery !== 'async'
      && item.text.trim().length > 0
      && (item.phase === 'partial_answer'
        || ((item.isFinal || index === lastAssistantIndex) && !hasLaterWork(index)))) {
      flushWork()
      const blockIndex = source.finalAssistantBlocks.length
      boundedPush(source.finalAssistantBlocks, item.text, MAX_TEXT_BLOCKS)
      if (source.finalAssistantBlocks.length > blockIndex) {
        source.orderedBlocks.push({ kind: 'final-assistant', blockIndex })
      }
      runHasFinalAssistant = true
      continue
    }

    if (item.kind === 'system' && (isSteeringStatus(item) || isReconnectStatus(item))) {
      const block = workBlock()
      const status = item.message
      if (isSteeringStatus(item)) {
        const visibleStatus = item.details?.steeringSource === 'question-answer' ? '' : status
        if (visibleStatus) {
          block.itemCount += 1
          boundedPush(block.pinnedStatusBlocks, visibleStatus, MAX_TEXT_BLOCKS)
        }
        block.segments.push({
          kind: 'steering', steerOrdinal: state.nextSteerOrdinal, status: visibleStatus,
          ...(typeof item.details?.steeringSource === 'string' ? { steeringSource: item.details.steeringSource } : {}),
        })
        state.nextSteerOrdinal += 1
      } else {
        block.itemCount += 1
        boundedPush(block.pinnedStatusBlocks, status, MAX_TEXT_BLOCKS)
        block.segments.push({ kind: 'reconnecting', status })
      }
      recordWorkTiming(item)
      continue
    }
    const block = workBlock()
    ensureWorkSegment(block)
    collectExpandedWorkSource(item, block)
    recordWorkTiming(item)
    runHasError = runHasError || block.hasError
  }
  flushWork()

  // The transcript currently treats an error as run-wide: every Worked
  // disclosure in that run is labelled Failed and remains expanded. Mirror
  // that presentation contract so pending geometry does not reserve collapsed
  // headers for earlier blocks and then grow when the rich row mounts.
  if (runHasError) {
    for (let index = firstRunWorkBlockIndex; index < source.workBlocks.length; index += 1) {
      source.workBlocks[index].hasError = true
    }
  }

  if (runHasFinalAssistant) {
    const count = fileChangeCount(items)
    if (count > 0) {
      const blockIndex = source.fileSummaryCounts.length
      source.fileSummaryCounts.push(count)
      source.orderedBlocks.push({ kind: 'file-summary', blockIndex })
    }
  }
}

export function buildChatTurnRenderSource(runs: readonly AgentRunEntry[]): ChatTurnRenderSource {
  const source: ChatTurnRenderSource = {
    version: 1,
    finalAssistantBlocks: [],
    topLevelStatusBlocks: [],
    planDocumentBlocks: [],
    workBlocks: [],
    contextCompactionCount: 0,
    compactionToolCount: 0,
    fileSummaryCounts: [],
    orderedBlocks: [],
  }
  const state = { nextSteerOrdinal: 0 }
  for (const run of runs) appendRunSource(run, source, state)
  return source
}

function buildWorkManifest(block: ChatWorkBlockRenderSource): ChatWorkBlockRenderManifest {
  const pinnedStatusBlocks = block.pinnedStatusBlocks.map(buildChatTextRenderManifest)
  return {
    itemCount: block.itemCount,
    toolRowCount: block.toolRowCount,
    hasError: block.hasError,
    ...(block.durationMs === undefined ? {} : { durationMs: block.durationMs }),
    expandedTextBlocks: block.expandedTextBlocks.map(buildChatTextRenderManifest),
    pinnedStatusBlocks,
    segments: block.segments.map((segment) => {
      if (segment.kind === 'work' || segment.kind === 'context-compaction' || segment.kind === 'compaction-tool') return segment
      const status = buildChatTextRenderManifest(segment.status)
      return segment.kind === 'steering'
        ? { ...segment, status }
        : { kind: 'reconnecting' as const, status }
    }),
  }
}

export function buildChatTurnRenderManifest(runs: readonly AgentRunEntry[]): ChatTurnRenderManifest {
  return buildChatTurnRenderManifestFromSource(buildChatTurnRenderSource(runs))
}

export function buildChatTurnRenderManifestFromSource(source: ChatTurnRenderSource): ChatTurnRenderManifest {
  return {
    version: 2,
    finalAssistantBlocks: source.finalAssistantBlocks.map(buildChatTextRenderManifest),
    topLevelStatusBlocks: source.topLevelStatusBlocks.map(buildChatTextRenderManifest),
    planDocumentBlocks: source.planDocumentBlocks.map(buildChatTextRenderManifest),
    workBlocks: source.workBlocks.map(buildWorkManifest),
    contextCompactionCount: source.contextCompactionCount,
    compactionToolCount: source.compactionToolCount,
    fileSummaryCounts: source.fileSummaryCounts,
    orderedBlocks: source.orderedBlocks,
  }
}

export const CHAT_TURN_RESTORATION_SOURCE_MAX_CHARS = 64_000

/** Preserve exact visible Markdown, not the potentially huge collapsed work body. */
export function buildChatTurnRestorationSource(runs: readonly AgentRunEntry[]): ChatTurnRenderSource | null {
  const source = buildChatTurnRenderSource(runs)
  source.workBlocks = source.workBlocks.map((block) => (
    block.hasError ? block : { ...block, expandedTextBlocks: [] }
  ))
  // Reject an oversized source as a unit: truncating Markdown changes geometry.
  return JSON.stringify(source).length <= CHAT_TURN_RESTORATION_SOURCE_MAX_CHARS ? source : null
}

/** Validate disposable persisted geometry before giving it to the compiler. */
export function isChatTurnRestorationSource(value: unknown): value is ChatTurnRenderSource {
  if (!isPlainObject(value) || value.version !== 1) return false
  const count = (entry: unknown) => typeof entry === 'number' && Number.isFinite(entry) && entry >= 0
  const strings = (entries: unknown) => Array.isArray(entries) && entries.every((entry) => typeof entry === 'string')
  if (!strings(value.finalAssistantBlocks) || !strings(value.topLevelStatusBlocks) || !strings(value.planDocumentBlocks)
    || !count(value.contextCompactionCount) || !count(value.compactionToolCount)
    || !Array.isArray(value.fileSummaryCounts) || !value.fileSummaryCounts.every(count)
    || !Array.isArray(value.workBlocks) || !Array.isArray(value.orderedBlocks)) return false
  if (!value.workBlocks.every((block) => isPlainObject(block)
    && count(block.itemCount) && count(block.toolRowCount) && typeof block.hasError === 'boolean'
    && (block.durationMs === undefined || count(block.durationMs))
    && strings(block.expandedTextBlocks) && strings(block.pinnedStatusBlocks)
    && Array.isArray(block.segments) && block.segments.every((segment) => isPlainObject(segment)
      && (segment.kind === 'work' || segment.kind === 'context-compaction' || segment.kind === 'compaction-tool' || (typeof segment.status === 'string'
        && (segment.kind === 'reconnecting' || (segment.kind === 'steering' && count(segment.steerOrdinal)))))))) return false
  const arrays: Record<string, unknown> = {
    work: value.workBlocks, 'final-assistant': value.finalAssistantBlocks,
    'top-level-status': value.topLevelStatusBlocks, 'plan-document': value.planDocumentBlocks,
    'file-summary': value.fileSummaryCounts,
  }
  return value.orderedBlocks.every((block) => {
    if (!isPlainObject(block)) return false
    if (block.kind === 'context-compaction' || block.kind === 'compaction-tool') return true
    const entries = arrays[String(block.kind)]
    return Array.isArray(entries) && typeof block.blockIndex === 'number'
      && Number.isInteger(block.blockIndex) && block.blockIndex >= 0 && block.blockIndex < entries.length
  })
}
