/**
 * @inspector/chat-core
 *
 * Framework-agnostic chat engine, agent event processor, agent adapter
 * framework (no concrete adapters), context-window subsystem, and supporting
 * utilities. Concrete adapters live in `@inspector/chat-agents`.
 */

import type { UIMessageChunk } from '@inspector/contracts'
export * from './agent/subagents'

// ============================================================================
// Diff & snippet utilities
// ============================================================================

export interface LineRange {
  startLine: number
  endLine: number
}

export interface DiffHunk {
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  oldContent: string
  newContent: string
}

export interface SnippetPatch {
  beforeContent: string
  afterContent: string
  range?: LineRange
}

export function parseDiffHunks(diffString: string): DiffHunk[] {
  if (!diffString || typeof diffString !== 'string') {
    return []
  }

  const lines = diffString.split('\n')
  const hunks: DiffHunk[] = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index]
    if (!line.startsWith('@@')) {
      index += 1
      continue
    }

    const hunkMatch = line.match(/@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/)
    let oldStart = 1
    let oldCount = 0
    let newStart = 1
    let newCount = 0

    if (hunkMatch) {
      oldStart = parseInt(hunkMatch[1], 10)
      oldCount = hunkMatch[2] ? parseInt(hunkMatch[2], 10) : 1
      newStart = parseInt(hunkMatch[3], 10)
      newCount = hunkMatch[4] ? parseInt(hunkMatch[4], 10) : 1
    }

    index += 1
    const oldLines: string[] = []
    const newLines: string[] = []

    while (index < lines.length && !lines[index].startsWith('@@')) {
      const contentLine = lines[index]

      if (contentLine.startsWith('-')) {
        oldLines.push(contentLine.slice(1))
      } else if (contentLine.startsWith('+')) {
        newLines.push(contentLine.slice(1))
      } else if (contentLine.startsWith(' ')) {
        oldLines.push(contentLine.slice(1))
        newLines.push(contentLine.slice(1))
      } else if (contentLine === '') {
        if (index < lines.length - 1 && !lines[index + 1].startsWith('@@')) {
          oldLines.push('')
          newLines.push('')
        }
      } else if (
        !contentLine.startsWith('---') &&
        !contentLine.startsWith('+++') &&
        !contentLine.startsWith('diff ')
      ) {
        oldLines.push(contentLine)
        newLines.push(contentLine)
      }

      index += 1
    }

    if (oldLines.length > 0 || newLines.length > 0) {
      hunks.push({
        oldStart,
        oldCount: oldCount || oldLines.length,
        newStart,
        newCount: newCount || newLines.length,
        oldContent: oldLines.join('\n'),
        newContent: newLines.join('\n'),
      })
    }
  }

  return hunks
}

export function hunksToSnippetPatches(hunks: DiffHunk[]): SnippetPatch[] {
  return hunks.map((hunk) => ({
    beforeContent: hunk.oldContent,
    afterContent: hunk.newContent,
    range: {
      startLine: hunk.newStart,
      endLine: hunk.newStart + Math.max(0, hunk.newCount - 1),
    },
  }))
}

export function parseDiffToPatches(diffString: string): SnippetPatch[] {
  return hunksToSnippetPatches(parseDiffHunks(diffString))
}

export function isContentSnippet(content: string, fileContent?: string): boolean {
  if (!content) return true

  if (fileContent && fileContent.length > 500) {
    return content.length < fileContent.length * 0.5
  }

  if (content.length < 500) return true

  const filePatterns = [
    /^(import|export|const|let|var|function|class|interface|type)\s/m,
    /^(#!|<!DOCTYPE|<\?xml|\{|\[)/m,
    /^(package|using|#include|#pragma)/m,
  ]

  const patternMatches = filePatterns.filter((pattern) => pattern.test(content))
  return patternMatches.length < 2
}

// ============================================================================
// Re-exports from internal helper modules
// ============================================================================

export { generateInstanceId, getSessionKey } from './ids'
export { getAgentErrorDetails, type AgentErrorDetails } from './agent-error'
export { notifyListeners } from './listeners'
export { SyncBus } from './sync-bus'
export { parseSSEStream } from './sse'
export { getActiveUserTurnIndex, isSteeringUserMessage } from './chat-turns'
export type { UIMessageChunk }

// ============================================================================
// Engine
// ============================================================================

export {
  StreamingSessionServiceImpl,
  type StreamingSessionState,
  type StreamingSessionTtftMetrics,
  type StreamingSession,
  type StreamingSessionListener,
  type StreamingSessionStatus,
  type StreamingSessionLifecycle,
  type StreamingSessionLifecyclePhase,
  type SendMessageOptions,
  type SendMessageWithPreflightOptions,
  type StreamingSessionServiceOptions,
  type MessageInput,
} from './StreamingSessionService'

export {
  IncrementalAgentProcessor,
  createIncrementalProcessor,
  buildAgentItemsOnce,
  processAgentDataOnce,
  type IncrementalProcessorOptions,
} from './IncrementalAgentProcessor'

export { ChatSyncBus, ChatSyncBusImpl, type ChatSyncPayload, type ChatSyncListener } from './ChatSyncBus'

// ============================================================================
// Agent framework
// ============================================================================

export * from './agent'
// Explicit value re-export (alongside the `export *` above): the node:test
// runner's ESM loader only surfaces `export *`-chained *types*, not runtime
// values, so modules that import the reducer value from this barrel (e.g. the
// surface chat turn runtime) fail to load under the test runner without it.
export { RadiusAgentEventReducer } from './agent/radius-event-reducer'
export type { FileDelta } from './agent/output-types'
export { collectAgentEvents } from './agent/collect-events'
export { reconcileText } from './agent/reconcile-text'
export {
  createPatchFromDisplayDiff,
  filePatchFromPayload,
  filePatchesFromToolCompletion,
} from './agent/canonical-radius-events'
export type { FilePatchToolCompletionInput, NormalizedFilePatch } from './agent/canonical-radius-events'
export {
  TOOL_TYPE_PATTERNS,
  BASH_EXPLORE_PATTERNS,
  INTERLEAVED_ADAPTER_IDS,
  isInterleavedAdapter,
  detectToolType,
  isBashExploreCommand,
  isExploreTask,
  isImageProcessingEdit,
  isInspectorNativeTool,
  isMcpTool,
  isExploreLikeTool,
  getToolMetadata,
  isToolMcp,
  isToolExploreLike,
  type InterleavedAdapterId,
} from './agent/tool-detection'
export {
  buildMcpToolMetadata,
  parseMcpToolIdentity,
  resolveMcpToolIdentity,
  type ParseMcpToolIdentityOptions,
} from './agent/mcp'
export {
  LEGACY_TOOL_NAME_TO_KIND,
  legacyToolKindForName,
  upgradeLegacyToolMetadata,
  legacyInterleavedModeForSource,
  legacySubagentBrandForToolName,
  resolveHarnessBrand,
  type InterleavedToolGrouping,
} from './agent/legacy-harness-compat'
export {
  isSubagentItem,
  isCompactionItem,
  isSkillItem,
  isPlanItem,
  isQuestionItem,
} from './agent/tool-semantics'
export {
  buildChatTextRenderManifest,
  buildChatTurnRenderSource,
  buildChatTurnRenderManifest,
  buildChatTurnRenderManifestFromSource,
  buildChatTurnRestorationSource,
  isChatTurnRestorationSource,
  type ChatTextRenderManifest,
  type ChatTurnRenderBlockManifest,
  type ChatTurnRenderManifest,
  type ChatTurnRenderSource,
  type ChatWorkBlockRenderSource,
  type ChatWorkBlockSegmentRenderSource,
  type ChatWorkBlockSegmentRenderManifest,
  type ChatWorkBlockRenderManifest,
} from './agent/chat-turn-render-manifest'
export type { ToolProtocol, ToolMetadata, McpToolInfo } from './agent/types'
export { AgentAdapterRegistry, AgentAdapterRegistryImpl } from './agent/registry'
export { groupInterleavedBatches, type GroupInterleavedOptions } from './agent/group-interleaved'

// ============================================================================
// Context window subsystem
// ============================================================================

export * from './context'

// ============================================================================
// Misc subsystems
// ============================================================================

export {
  EditBaselineStore,
  type PendingEdit,
  type ChatEditState,
} from './EditBaselineStore'

export { CheckpointRefStore } from './CheckpointRefStore'

export {
  hasSameContent,
  diffItems,
  hasChanges,
  getChangedItems,
  createRenderState,
  updateRenderState,
  type DiffResult,
  type RenderState,
} from './DiffRenderer'

export {
  createProgressiveState,
  resetProgressiveState,
  getProgressiveRenderRate,
  getProgressiveText,
  countWords,
  createProgressiveRenderer,
  type ProgressiveRenderState,
  type ProgressiveTextResult,
  type ProgressiveRenderer,
} from './ProgressiveTextRenderer'

export { classifyChatError, type ChatErrorCategory, type ClassifiedChatError } from './chat-error-classifier'
export {
  getRetryDelay,
  shouldAutoRetry,
  retryOnReconnect,
  scheduleRetry,
  type RetryState,
} from './chat-retry-manager'
