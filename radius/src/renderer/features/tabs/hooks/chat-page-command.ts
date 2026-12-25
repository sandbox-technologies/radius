import {
  type ChatPageReadyCapabilities,
  type ChatPageCommand,
  type ChatPageReviewDiffFile,
} from '@shared/internal-pages/contracts/chat'
import {
  resolveChatLinkNavigationTarget,
  type ChatLinkNavigationTarget,
} from '@shared/chat/link-navigation'
import { isBrowserShellPermissionMode } from '@shared/chat/agent-permission-settings'
import {
  isRuntimeIntelligenceLevel,
} from '@shared/agent-runtime/model-controls'
import { normalizeRuntimeSelection } from '@shared/internal-pages/newtab-presentation-seed'
import { normalizeTabTitleOverride } from '@shared/tabs/tab-title-override-metadata'

type InternalPageMessagePayload = Record<string, unknown>

export function summarizeChatPageCommand(command: ChatPageCommand | null): Record<string, unknown> {
  if (!command) return { parsed: false }
  if (command.type === 'open-review-diff') {
    return {
      parsed: true,
      type: command.type,
      chatId: command.chatId,
      projectPath: command.projectPath,
      projectLabel: command.projectLabel ?? null,
      turnId: command.turnId ?? null,
      turnIndex: command.turnIndex ?? null,
      initialFilePath: command.initialFilePath ?? null,
      fileCount: command.files.length,
      filePaths: command.files.map((file) => file.path).slice(0, 25),
    }
  }
  if (command.type === 'open-link') {
    return {
      parsed: true,
      type: command.type,
      targetKind: command.target.kind,
      url: command.target.url,
    }
  }
  if (command.type === 'set-default-chat-model') {
    return {
      parsed: true,
      type: command.type,
      model: command.model,
    }
  }
  if (command.type === 'set-default-chat-effort') {
    return {
      parsed: true,
      type: command.type,
      effort: command.effort,
    }
  }
  if (command.type === 'set-default-chat-permissions') {
    return {
      parsed: true,
      type: command.type,
      permissionMode: command.permissionMode,
    }
  }
  if ('chatId' in command) {
    return {
      parsed: true,
      type: command.type,
      chatId: command.chatId,
    }
  }
  return {
    parsed: true,
    type: command.type,
  }
}

function toMessagePayload(payload: unknown): InternalPageMessagePayload {
  return payload !== null && typeof payload === 'object' ? payload as InternalPageMessagePayload : {}
}

function toReviewDiffFiles(value: unknown): ChatPageReviewDiffFile[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const record = toMessagePayload(item)
    const path = typeof record.path === 'string' ? record.path.trim() : ''
    if (!path) return []
    const projectPath = typeof record.projectPath === 'string' ? record.projectPath.trim() : ''
    const additions = Number(record.additions)
    const deletions = Number(record.deletions)
    const firstChangedLine = Number(record.firstChangedLine)
    return [{
      path,
      ...(projectPath ? { projectPath } : {}),
      additions: Number.isFinite(additions) ? additions : 0,
      deletions: Number.isFinite(deletions) ? deletions : 0,
      ...(typeof record.displayDiffContent === 'string' ? { displayDiffContent: record.displayDiffContent } : {}),
      ...(typeof record.diffContent === 'string' ? { diffContent: record.diffContent } : {}),
      ...(Number.isFinite(firstChangedLine) ? { firstChangedLine } : {}),
    }]
  })
}

export function toChatPageCommand(payload: unknown): ChatPageCommand | null {
  const message = toMessagePayload(payload)
  const type = typeof message.type === 'string' ? message.type : ''
  if (type === 'ready') {
    const rawCapabilities = message.capabilities && typeof message.capabilities === 'object'
      ? message.capabilities as Record<string, unknown>
      : null
    const capabilities: ChatPageReadyCapabilities | undefined =
      rawCapabilities?.warmNewtabReset === 1 ? { warmNewtabReset: 1 } : undefined
    return {
      type,
      chatId: typeof message.chatId === 'string' ? message.chatId : null,
      ...(capabilities ? { capabilities } : {}),
    }
  }
  if (type === 'preview-tab') {
    const tabId = typeof message.tabId === 'number' && Number.isFinite(message.tabId)
      ? message.tabId
      : null
    return {
      type,
      tabId,
    }
  }
  if (
    type === 'focus-chat-action' &&
    typeof message.browserTabId === 'number' &&
    Number.isSafeInteger(message.browserTabId) &&
    (message.actionKind === 'question' || message.actionKind === 'plan') &&
    typeof message.actionId === 'string' &&
    message.actionId.trim()
  ) {
    return {
      type,
      browserTabId: message.browserTabId,
      actionKind: message.actionKind,
      actionId: message.actionId.trim(),
    }
  }
  if (type === 'set-draft' && typeof message.chatId === 'string') {
    return { type, chatId: message.chatId, value: typeof message.value === 'string' ? message.value : '' }
  }
  if (type === 'rename-conversation' && typeof message.chatId === 'string' && typeof message.title === 'string') {
    const chatId = message.chatId.trim()
    const title = normalizeTabTitleOverride(message.title)
    if (!chatId || !title) return null
    return { type, chatId, title }
  }
  if (type === 'select-start-runtime') {
    const runtime = normalizeRuntimeSelection(message.runtime)
    const revision = toMessagePayload(message.runtime).revision
    return runtime ? { type, runtime: { ...runtime, ...(typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? { revision } : {}) }, ...(message.userPick === true ? { userPick: true } : {}) } : null
  }
  if (type === 'set-default-chat-model') {
    const model = typeof message.model === 'string' ? message.model.trim() : ''
    if (!model) return null
    return { type, model }
  }
  if (type === 'set-default-chat-effort') {
    if (typeof message.effort !== 'string' || !isRuntimeIntelligenceLevel(message.effort)) return null
    return { type, effort: message.effort }
  }
  if (type === 'set-default-chat-permissions') {
    if (!isBrowserShellPermissionMode(message.permissionMode)) return null
    return { type, permissionMode: message.permissionMode }
  }
  if (type === 'open-link') {
    const target = toMessagePayload(message.target)
    const kind = target.kind
    const url = typeof target.url === 'string' ? target.url.trim() : ''
    if ((kind !== 'web' && kind !== 'internal-split') || !url) return null
    const normalizedTarget = resolveChatLinkNavigationTarget(url)
    if (!normalizedTarget || normalizedTarget.kind !== kind) return null
    return {
      type,
      target: normalizedTarget satisfies ChatLinkNavigationTarget,
    }
  }
  if (type === 'open-review-diff' && typeof message.chatId === 'string') {
    return {
      type,
      chatId: message.chatId,
      projectPath: typeof message.projectPath === 'string' ? message.projectPath : null,
      projectLabel: typeof message.projectLabel === 'string' ? message.projectLabel : null,
      turnId: typeof message.turnId === 'string' ? message.turnId : null,
      turnIndex: typeof message.turnIndex === 'number' && Number.isSafeInteger(message.turnIndex) && message.turnIndex >= 0
        ? message.turnIndex
        : null,
      initialFilePath: typeof message.initialFilePath === 'string' ? message.initialFilePath : null,
      files: toReviewDiffFiles(message.files),
    }
  }
  if (type === 'open-settings') {
    return {
      type,
      ...(typeof message.section === 'string' ? { section: message.section } : {}),
    }
  }
  return null
}
