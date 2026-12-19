/**
 * ToolEventRenderer — central dispatch for rich tool views.
 *
 * Promoted from `inspector/app/app/components/ui/chat/agent/tools/ToolEventView.tsx`.
 * Both the desktop app and browser shell now use this renderer; host-specific
 * behaviors (MCP approvals, "open in editor", inspector navigate/screenshot)
 * are read from the `ToolHostContext` so each surface only injects the chrome
 * it actually has.
 */

import * as React from 'react'

import { resolveHarnessBrand, type ToolItem } from '@inspector/chat-core'

import { PlanUpdateRow } from '../agent-items/PlanUpdateRow'
import { StandaloneCommandRow } from '../agent-items/StandaloneCommandRow'
import { BackgroundWaitTool, extractBackgroundWaitPayload } from './BackgroundWait'
import { BashLsTool } from './BashLs'
import { CodexLsTool } from './CodexLs'
import { CompactionTool } from './Compaction'
import { CommandOutputArchive } from './CommandOutputArchive'
import { CodexReadTool } from './CodexRead'
import { CodexSearchTool, type CodexSearchPayload } from './CodexSearch'
import { EditTool } from './Edit'
import { FindTool } from './Find'
import { GenericTool } from './Generic'
import { GrepTool } from './Grep'
import { LintsTool } from './Lints'
import { LsTool } from './Ls'
import { McpTool } from './Mcp'
import { PlanDocumentTool, extractPlanDocumentPayload } from './PlanDocument'
import { PlanModeTool } from './PlanMode'
import { ReadTool } from './Read'
import { SemanticSearchTool } from './SemanticSearch'
import { SkillTool } from './Skill'
import { SubagentTool, SubagentToolPresentation } from './Subagent'
import { WebFetchTool } from './WebFetch'
import { WebSearchTool } from './WebSearch'
import { WriteTool } from './Write'
import {
  detectToolTypeForItem,
  findMatchingPendingMcpToolCall,
  getCodexCommandViewKind,
  hasEditableContent,
  isBashFindCommand,
  isBashLsCommand,
  isCommandExecutionTool,
  isCompactionTool,
  isGenericFileWrite,
  isImageProcessingEdit,
  isPlanTool,
  isQuestionTool,
  isSkillTool,
  isSubagentTool,
} from './helpers'
import { PermissionApprovalCard } from './PermissionApproval'
import { QuestionPromptCard } from './QuestionPrompt'
import { QuestionHistory } from './QuestionHistory'
import { useToolHostContext } from './ToolHostContext'

export const ToolEventRenderer: React.FC<{ item: ToolItem; nestedInSharedHeading?: boolean }> = ({
  item,
  nestedInSharedHeading = false,
}) => {
  const toolType = detectToolTypeForItem(item)
  const payload = item.payload

  const { pendingMcpToolCalls, inspector, isGlobalStreaming, shimmerStyle, brandForProvider } = useToolHostContext()

  // A permission prompt the runner attached to this tool call. Render
  // the approval card in place of the regular tool view; the runner
  // dispels the prompt by emitting the next lifecycle event (which
  // clears `permissionRequest` in `IncrementalAgentProcessor`).
  // Requests with `kind: 'question'` render the question card instead;
  // older journaled events carry no kind and default to the approval card.
  if (item.permissionRequest) {
    return item.permissionRequest.kind === 'question'
      ? <QuestionPromptCard item={item} />
      : <PermissionApprovalCard item={item} />
  }

  // Question rows render like a subagent row (brand mark, shimmering label).
  // This must precede the command-exec dispatch: the permission projection
  // stamps bash/terminal metadata on AskUserQuestion items, which would
  // otherwise route them to the command view below.
  if (isQuestionTool(item)) {
    if (item.questionResponse) return <QuestionHistory item={item} />
    const questionPending = item.status === 'pending' || item.status === 'started' || item.status === 'streaming'
    return (
      <SubagentToolPresentation
        active={questionPending && isGlobalStreaming}
        label={item.label || (questionPending ? 'Asking a question' : 'Asked a question')}
        wasCancelled={item.status === 'cancelled' || (questionPending && !isGlobalStreaming)}
        shimmerStyle={shimmerStyle}
        brand={resolveHarnessBrand(item.tool?.provider, item.toolName, brandForProvider)}
      />
    )
  }

  if (isCommandExecutionTool(item)) {
    let commandView: React.ReactNode
    switch (getCodexCommandViewKind(item, payload)) {
      case 'search':
        commandView = <CodexSearchTool item={item} payload={payload as CodexSearchPayload} />
        break
      case 'find':
        commandView = <FindTool item={item} payload={payload} />
        break
      case 'ls':
        commandView = <CodexLsTool item={item} payload={payload} />
        break
      case 'read':
        commandView = <CodexReadTool item={item} payload={payload} />
        break
      default:
        // The output panel already links the archived output when it's open.
        return <StandaloneCommandRow item={item} isStreaming={isGlobalStreaming} />
    }
    return <>{commandView}<CommandOutputArchive payload={payload} /></>
  }

  if (isCompactionTool(item)) {
    return <CompactionTool item={item} payload={payload} />
  }

  if (isSubagentTool(item)) {
    // The trailing background-wait row rides the Agent identity (so it renders
    // standalone) but is a calm status line, not a live subagent: plain text
    // instead of shimmer, expandable into the tasks it is waiting on.
    const backgroundWait = extractBackgroundWaitPayload(payload)
    if (backgroundWait) {
      return <BackgroundWaitTool item={item} payload={payload} tasks={backgroundWait.tasks} />
    }
    return <SubagentTool item={item} payload={payload} />
  }

  if (isSkillTool(item)) {
    return <SkillTool item={item} payload={payload} />
  }

  if (isPlanTool(item)) {
    // Plan-document rows (authored markdown plans, e.g. CodexPlan) render the
    // document card; plan-mode lifecycle rows (Enter/ExitPlanMode) render the
    // inline status line.
    return extractPlanDocumentPayload(item, payload)
      ? <PlanDocumentTool item={item} payload={payload} />
      : <PlanModeTool item={item} payload={payload} />
  }

  // Legacy fallback for journaled CodexPlan rows that predate the `plan`
  // kind (payload-shape detection keyed on the codexplan name).
  if (extractPlanDocumentPayload(item, payload)) {
    return <PlanDocumentTool item={item} payload={payload} />
  }

  if (isBashFindCommand(payload)) {
    return <FindTool item={item} payload={payload} />
  }

  if (isBashLsCommand(payload)) {
    return <BashLsTool item={item} payload={payload} />
  }

  // Suppress image-processing edit events once they've completed (empty path
  // edits from attached screenshots). Active streaming Edit events still show
  // through so the "Editing ..." placeholder appears.
  if (item.status === 'completed' && isImageProcessingEdit(toolType, payload)) {
    return null
  }

  if (isGenericFileWrite(payload)) {
    return <WriteTool item={item} payload={payload} nestedInSharedHeading={nestedInSharedHeading} />
  }

  if (inspector?.isNavigateTool?.(item.toolName) && inspector.renderNavigate) {
    const args = (payload as { args?: { url?: string } } | undefined)?.args ?? {}
    const isRunning = item.status === 'started' || item.status === 'streaming'
    return <>{inspector.renderNavigate({ url: args?.url, isRunning })}</>
  }

  switch (toolType) {
    case 'grep':
      return <GrepTool item={item} payload={payload} />
    case 'semantic-search':
      return <SemanticSearchTool item={item} payload={payload} />
    case 'read':
      return <ReadTool item={item} payload={payload} />
    case 'edit':
      return <EditTool item={item} payload={payload} nestedInSharedHeading={nestedInSharedHeading} />
    case 'write': {
      // Brand-new file creations render as a compact "Created file" header
      // (WriteView) — the diff body would otherwise be every line of the
      // new file as `+`, which dominates the transcript with no
      // collapse-able context. Edits to existing files keep the full
      // EditTool with diff body.
      const successData = (payload as { result?: { success?: { newFile?: unknown } } } | undefined)?.result?.success
      const isNewFile = successData?.newFile === true
      if (!isNewFile && hasEditableContent(payload)) {
        return <EditTool item={item} payload={payload} nestedInSharedHeading={nestedInSharedHeading} />
      }
      return <WriteTool item={item} payload={payload} nestedInSharedHeading={nestedInSharedHeading} />
    }
    case 'ls':
      return <LsTool item={item} payload={payload} />
    case 'terminal':
      return <StandaloneCommandRow item={item} isStreaming={isGlobalStreaming} />
    case 'browser':
      return <WebFetchTool item={item} payload={payload} />
    case 'search':
      return <WebSearchTool item={item} payload={payload} />
    case 'todos':
      return <PlanUpdateRow item={item} isStreaming={isGlobalStreaming} />
    // Defense in depth: skill rows normally route via the dedicated check
    // above, but a kind-declared skill from a host that skips it must still
    // reach the skill view rather than the generic renderer.
    case 'skill':
      return <SkillTool item={item} payload={payload} />
    case 'lints':
      return <LintsTool item={item} payload={payload} />
    case 'mcp': {
      const pendingCall = findMatchingPendingMcpToolCall(
        pendingMcpToolCalls,
        item.toolName,
        payload,
        item.runId,
      )
      const effectiveItem = pendingCall
        ? { ...item, status: 'pending' as const, callId: pendingCall.callId }
        : item
      return <McpTool item={effectiveItem} payload={payload} showIcon={!nestedInSharedHeading} />
    }
    default:
      return <GenericTool item={item} payload={payload} />
  }
}
