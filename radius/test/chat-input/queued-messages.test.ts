import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

const repoRoot = join(import.meta.dirname, '../../..')

test('chat input routes Enter to queueing and Command+Enter to steering while streaming', async () => {
  const [typesSource, inputSource, queuedPanelSource, pageAttachmentSource] = await Promise.all([
    readFile(join(repoRoot, 'packages/chat-ui/src/composer/composerTypes.ts'), 'utf8'),
    readFile(join(repoRoot, 'packages/chat-ui/src/composer/ChatInput.tsx'), 'utf8'),
    readFile(join(repoRoot, 'packages/chat-ui/src/composer/QueuedMessagesPanel.tsx'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/renderer/features/chat/input/browser-shell-page-attachment.tsx'), 'utf8'),
  ])

  assert.match(typesSource, /export type ChatInputQueueFeature/)
  assert.match(typesSource, /export type ChatInputPromptHistoryFeature/)
  assert.doesNotMatch(typesSource, /imageCount\?: number/)
  assert.match(typesSource, /countsForSubmit\?: boolean/)
  assert.match(inputSource, /function attachmentCountsForSubmit\(item: ChatInputAttachmentItem\)/)
  assert.match(inputSource, /return item\.countsForSubmit !== false/)
  assert.match(inputSource, /const hasSubmitAttachments = attachmentItems\.some\(attachmentCountsForSubmit\)/)
  assert.match(inputSource, /const canSend = value\.trim\(\)\.length > 0 \|\| hasSubmitAttachments/)
  assert.match(pageAttachmentSource, /countsForSubmit: false/)
  assert.match(typesSource, /onQueueWithContent\?: \(content: ChatInputEditorContent\) => void/)
  assert.match(typesSource, /onSteerWithContent\?: \(content: ChatInputEditorContent\) => void/)
  assert.match(inputSource, /QueuedMessagesPanel/)
  assert.doesNotMatch(inputSource, /message\.imageCount/)
  assert.match(queuedPanelSource, /data-chat-queued-message/)
  assert.match(queuedPanelSource, /mx-auto w-\[calc\(100%-24px\)\] max-w-\[752px\]/)
  assert.match(queuedPanelSource, /className="relative shrink-0 pr-0\.5"/)
  assert.match(queuedPanelSource, /const \[openMenuId, setOpenMenuId\]/)
  assert.match(queuedPanelSource, /data-chat-queued-message-menu-content/)
  assert.match(queuedPanelSource, /data-chat-queued-message-edit/)
  assert.match(queuedPanelSource, /const lastQueuedMessageId = messages\[messages\.length - 1\]\?\.id/)
  assert.match(queuedPanelSource, /disabled=\{!queueFeature\?\.onEdit \|\| message\.id !== lastQueuedMessageId\}/)
  assert.match(queuedPanelSource, /if \(message\.id !== lastQueuedMessageId\) return/)
  assert.match(queuedPanelSource, /queueFeature\?\.onEdit\?\.\(message\.id\)/)
  assert.match(inputSource, /const actionQueuesWhileStreaming = isStreaming && canSend && typeof editor\?\.onQueueWithContent === 'function'/)
  assert.match(inputSource, /const actionIsStop = isStreaming && !actionQueuesWhileStreaming && typeof onStop === 'function'/)
  assert.match(inputSource, /if \(isStreaming\) \{[\s\S]*editor\?\.onQueueWithContent\?\.\(getCurrentEditorContent\(\)\)/)
  assert.match(inputSource, /event\.key === 'Enter'[\s\S]*isStreaming[\s\S]*canSend/)
  assert.match(inputSource, /const nextQueuedMessageId = queuedMessages\[0\]\?\.id/)
  assert.match(inputSource, /const canSteerQueuedMessage = Boolean\(nextQueuedMessageId && queueFeature\?\.onSteer && !queuedMessages\[0\]\?\.steerBlockedReason\)/)
  assert.match(inputSource, /const lastQueuedMessage = queuedMessages\[queuedMessages\.length - 1\]/)
  assert.match(inputSource, /const queuedMessageEditActiveRef = React\.useRef\(false\)/)
  assert.match(inputSource, /editor\.view\.endOfTextblock\(key === 'ArrowUp' \? 'up' : 'down'\)/)
  assert.match(inputSource, /if \(!isPromptHistoryCaretBoundary\(editorRef\.current, event\.key\)\) return false/)
  assert.match(inputSource, /if \(queuedMessageEditActiveRef\.current\) \{[\s\S]*event\.preventDefault\(\)[\s\S]*return true/)
  assert.match(inputSource, /if \(!event\.repeat\) beginQueuedMessageEdit\(lastQueuedMessage\.id\)/)
  assert.match(inputSource, /onEdit: !isQueuedMessageEditActive && queueFeature\.onEdit/)
  assert.match(inputSource, /promptHistoryScratchRef\.current = getCurrentEditorContent\(\)/)
  assert.match(inputSource, /applyPromptHistoryContent\(scratch\)/)
  assert.match(inputSource, /\(canSend \|\| canSteerQueuedMessage\)/)
  assert.match(inputSource, /event\.metaKey[\s\S]*editor\?\.onSteerWithContent/)
  assert.match(inputSource, /if \(!canSend && canSteerQueuedMessage && nextQueuedMessageId && queueFeature\?\.onSteer\) \{[\s\S]*queueFeature\.onSteer\(nextQueuedMessageId\)/)
  assert.match(inputSource, /if \(canSend && !event\.metaKey && !event\.ctrlKey && !event\.altKey && editor\?\.onQueueWithContent\)/)
  assert.match(inputSource, /editor\?\.onQueueWithContent/)
  assert.match(queuedPanelSource, /Edit message/)
  assert.match(queuedPanelSource, /Turn off queueing/)
})

test('transcript renders steer bubbles inside the active agent turn at the steering boundary', async () => {
  const [helpersSource, transcriptSource] = await Promise.all([
    readFile(join(repoRoot, 'radius/src/renderer/features/chat/components/chat-surface.helpers.ts'), 'utf8'),
    readFile(join(repoRoot, 'packages/chat-ui/src/shells/ChatScrollableTranscript.tsx'), 'utf8'),
  ])

  assert.match(helpersSource, /function isSteeringUserMessage/)
  assert.match(helpersSource, /message\.metadata\?\.delivery === 'steer'/)
  assert.match(helpersSource, /function getClientMessageId/)
  assert.match(helpersSource, /const seenSteeringClientMessageIds = new Set<string>\(\)/)
  assert.match(helpersSource, /if \(isSteer\) \{[\s\S]*seenSteeringClientMessageIds\.add\(clientMessageId\)[\s\S]*\} else if \(clientMessageId && seenSteeringClientMessageIds\.has\(clientMessageId\)\) \{[\s\S]*return/)
  assert.match(helpersSource, /delivery: isSteeringUserMessage\(message\) \? 'steer' : undefined/)
  // Steer entries anchor to their run via the stamped turnId; non-steer entries
  // use the run-aligned non-steer ordinal. (Replaces the old turnIndex - 1 hack
  // that desynced from the runs and stacked "Steered conversation" blocks.)
  assert.match(helpersSource, /function getMessageTurnId/)
  assert.match(helpersSource, /function buildTurnOrder/)
  assert.match(helpersSource, /const stampedTurnId = getMessageTurnId\(message\)/)
  assert.match(helpersSource, /entryTurnIndex = resolved \?\? currentTurnIndex/)
  assert.match(helpersSource, /entryTurnIndex = nonSteerCount/)
  assert.match(transcriptSource, /function isSteeringTranscriptUserEntry/)
  assert.match(transcriptSource, /entry\.delivery === 'steer'/)
  assert.match(transcriptSource, /function mergeAgentRunIntoTurn/)
  assert.match(transcriptSource, /items: \[\.\.\.existing\.entry\.items, \.\.\.next\.entry\.items\]/)
  assert.match(transcriptSource, /const topLevelUserEntries = userMessageEntries\.filter\(\(entry\) => !isSteeringTranscriptUserEntry\(entry\)\)/)
  assert.match(transcriptSource, /const intraTurnUserEntriesByTurn = new Map<number, TUser\[\]>\(\)/)
  assert.match(transcriptSource, /intraTurnUserEntries: intraTurnUserEntriesByTurn\.get\(item\.entry\.turnIndex\) \?\? \[\]/)
  assert.match(transcriptSource, /a\.entry\.messageIndex - b\.entry\.messageIndex/)
  assert.match(transcriptSource, /a\.kind === 'agent' && b\.kind === 'agent'[\s\S]*return a\.order - b\.order/)
  assert.match(transcriptSource, /for \(let groupIndex = groups\.length - 1; groupIndex >= 0; groupIndex -= 1\)/)
  assert.match(transcriptSource, /function isTranscriptStatusItem/)
  assert.match(transcriptSource, /item\.kind === 'system' && item\.display === 'status'/)
  assert.match(transcriptSource, /function isSteeringTranscriptStatusItem/)
  assert.match(transcriptSource, /item\.presentation === 'steering' \|\| item\.message\.trim\(\) === 'Steered conversation'/)
  // Codex steering model: the "Steered conversation" notice is a collapsible
  // work item (folds into "Worked for Xs"), not a top-level row.
  assert.match(transcriptSource, /if \(isSteeringTranscriptStatusItem\(item\)\) return true[\s\S]*hasRenderableAgentItemSurface\(item\)/)
  assert.match(transcriptSource, /!isFinalAssistantText &&\s*!isPlanDocumentItem\(orderedAgentItem\) &&[\s\S]*\(!isTranscriptStatusItem\(orderedAgentItem\) \|\|\s*isSteeringTranscriptStatusItem\(orderedAgentItem\)\)/)
  assert.match(transcriptSource, /const flushWorkEntries = \(hasFollowingContent: boolean\)/)
  // One activity region with segments: work collapses under a shared header,
  // pinned steer bubbles stay always-visible (Codex "invisible continuation").
  assert.match(transcriptSource, /type WorkDisclosureSegment/)
  assert.match(transcriptSource, /segment\.kind === 'pinned'/)
  // Steer bubble pinned inline just before its "Steered conversation" notice.
  assert.match(transcriptSource, /if \(isSteeringTranscriptStatusItem\(entry\.agentItem\)\) \{[\s\S]*takeNextIntraTurnUserEntry\(\)[\s\S]*kind: 'pinned'/)
  assert.match(transcriptSource, /pendingSegments\.push\(\{ kind: 'work', entry \}\)/)
  assert.doesNotMatch(transcriptSource, /isSteerAnchorStatusItem/)
  assert.doesNotMatch(transcriptSource, /renderedSteerBubbles/)
  assert.match(transcriptSource, /lastRenderedContentKind = 'intra-turn-user'/)
  assert.match(transcriptSource, /if \(hasIntraTurnUserEntries && lastRenderedContentKind === 'agent'\) \{/)
  assert.match(transcriptSource, /renderTrailingCopyButton=\{!hasIntraTurnUserEntries\}/)
  assert.match(transcriptSource, /flushWorkEntries\(Boolean\(fileChangeSummary\)\)/)
})

test('Radius composer prepares queued payloads once and drains them after the active turn', async () => {
  const [helpersSource, sendHookSource, sessionHookSource, streamingServiceSource, internalPageSource] = await Promise.all([
    readFile(join(repoRoot, 'radius/src/renderer/features/chat/components/chat-surface.helpers.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/renderer/features/chat/host/hooks/use-chat-send.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/renderer/features/chat/host/hooks/use-browser-shell-chat-session.ts'), 'utf8'),
    readFile(join(repoRoot, 'packages/chat-core/src/StreamingSessionService.ts'), 'utf8'),
    readChatPageSource(
      'chat-editor-content.ts', 'use-chat-composer-state.ts', 'use-chat-session.ts',
      'use-chat-history.ts', 'use-chat-submission.ts', 'use-chat-queue.ts',
      'use-chat-composer.tsx',
    ),
  ])

  assert.match(sendHookSource, /export interface PreparedChatSend/)
  assert.match(sendHookSource, /prepareSendText/)
  assert.match(sendHookSource, /handleSendPrepared/)
  assert.match(sendHookSource, /handleSendPrepared: \(prepared: PreparedChatSend\) => Promise<boolean>/)
  assert.match(sendHookSource, /if \(isStreaming\) return false/)
  assert.match(sendHookSource, /handleSteerPrepared/)
  assert.match(helpersSource, /export function canSteerActiveAgentRuns/)
  assert.match(helpersSource, /const ACTIVE_TOOL_STATUSES = new Set<ToolItem\['status'\]>/)
  assert.match(helpersSource, /return !latestTurnRuns\.some\(\(run\) => run\.items\.some\(isFinalAssistantItem\)\)/)
  assert.match(internalPageSource, /function editorHtmlFromContent/)
  assert.match(internalPageSource, /function joinEditorHtmlFragments/)
  assert.match(internalPageSource, /materializeImageAttachmentsForSend\(attachments\.attachments\)/)
  assert.match(internalPageSource, /pageReferencesFromTabAttachments\(tabAttachments\)/)
  assert.match(sendHookSource, /opts\.persistInput\(''\)\s*opts\.clearEditorContent\?\.\(\)\s*opts\.clearAttachments\(\)/)
  assert.match(internalPageSource, /const restoredHtml = joinEditorHtmlFragments\(/)
  assert.match(internalPageSource, /restoreAttachments\(queued\.imageAttachments\)/)
  assert.match(internalPageSource, /setContent\?\.\(restoredHtml \|\| nextDraft/)
  assert.match(internalPageSource, /queue: queueFeature/)
  assert.match(internalPageSource, /const drainingQueuedMessageRef = React\.useRef<string \| null>\(null\)/)
  assert.match(internalPageSource, /drainingQueuedMessageRef\.current = null[\s\S]*setQueuedMessages\(queuedMessagesFromPersisted/)
  const historySource = await readFile(join(repoRoot, 'radius/src/renderer/internal-pages/chat/historical-agent-runs.ts'), 'utf8')
  assert.match(historySource, /if \(message\.metadata\?\.delivery === 'steer'\) \{[\s\S]*?return\s*\}\s*const stampedIndex = message\.metadata\?\.activeTurnIndex/)
  assert.match(internalPageSource, /const canSteerActiveTurn = isStreaming && canSteerActiveAgentRuns\(surfaceAgentRuns, snapshot\?\.session\?\.activeTurnId \?\? null\)/)
  assert.match(internalPageSource, /const submitContent = React\.useCallback\(async \([\s\S]*\): Promise<boolean> =>/)
  assert.match(internalPageSource, /if \(isStreaming && !canSteerActiveTurn\) \{[\s\S]*await queueContent\(content\)[\s\S]*return/)
  assert.match(internalPageSource, /const restoreQueuedMessageAfterFailedDrain = React\.useCallback\(\(message: QueuedComposerMessage\) => \{[\s\S]*current\.some\(\(queuedMessage\) => queuedMessage\.id === message\.id\)[\s\S]*return \[message, \.\.\.current\]/)
  assert.match(internalPageSource, /if \(isStreaming\) \{[\s\S]*drainingQueuedMessageRef\.current = null[\s\S]*return/)
  assert.match(internalPageSource, /if \(queuedMessages\.length === 0\) return[\s\S]*if \(!next \|\| drainingQueuedMessageRef\.current\) return[\s\S]*drainingQueuedMessageRef\.current = next\.id[\s\S]*setQueuedMessages\(\(current\) => current\[0\]\?\.id === next\.id \? current\.slice\(1\) : current\)/)
  assert.match(internalPageSource, /void submitContent\([\s\S]*\.then\(\(sent\) => \{[\s\S]*if \(sent\) return[\s\S]*restoreQueuedMessageAfterFailedDrain\(next\)/)
  assert.match(internalPageSource, /quoteAttachments: next\.quoteAttachments,[\s\S]*includeComposerAttachments: false/)
  assert.match(internalPageSource, /const quoteContext = buildChatQuoteContext\(queued\.quoteAttachments\)/)
  assert.match(internalPageSource, /\.catch\(\(\) => \{[\s\S]*restoreQueuedMessageAfterFailedDrain\(next\)/)
  assert.match(internalPageSource, /if \(isStreaming && !canSteerActiveTurn\) \{[\s\S]*return\s*\}[\s\S]*setQueuedMessages\(\(current\) => current\.filter/)
  // Optimistic steer bubble: steerContent enqueues a pending message flagged as
  // a steer anchored to the active run, so the bubble shows immediately instead
  // of flashing in after the host round-trip.
  assert.match(internalPageSource, /setPendingUserMessages\(\(current\) => \[[\s\S]*delivery: 'steer'/)
  assert.match(sessionHookSource, /const effectiveIsStreaming = baseSession\.isStreaming \|\| radiusTurnSnapshot\.isStreaming/)
  assert.match(sessionHookSource, /stopBrowserShellChatSession\(scopeId, sessionId/)
  const control = await readFile(join(repoRoot, 'radius/src/renderer/features/chat/host/browser-shell-chat-session-control.ts'), 'utf8')
  assert.match(control, /window\.browserShell\.chatTurnCancel/)
  assert.match(sessionHookSource, /isStreaming: effectiveIsStreaming/)
  assert.match(sessionHookSource, /steerActiveBrowserShellChatTurn/)
  assert.match(sessionHookSource, /steerMessage: \(input: MessageInput/)
  assert.match(streamingServiceSource, /case 'append-message': \{[\s\S]*appendChunk\.message\.role === 'user'[\s\S]*assistantMessage = null/)
})
