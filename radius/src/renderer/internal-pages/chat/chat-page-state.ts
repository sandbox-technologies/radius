import type { ChatAttachment } from '@inspector/contracts'
import { createInternalPageStateStore } from '../shared/page-state-store'

export interface PersistedQuoteAttachment {
  id: string
  text: string
}

export interface PersistedChatPageState {
  version: 1
  chatId: string
  updatedAt: number
  composer: {
    draft: string
    imageAttachments: ChatAttachment[]
    quoteAttachments: PersistedQuoteAttachment[]
    dismissedPageContextId?: string
  }
  ui: {
    terminalOpen: boolean
    terminalHeightPx: number
    dismissedErrorMessage: string | null
  }
}

export type ChatPageStatePatch = Partial<{
  composer: Partial<PersistedChatPageState['composer']>
  ui: Partial<PersistedChatPageState['ui']>
}>

const STORAGE_NAMESPACE = 'browser-shell.chat.page-state.v1'
const DEFAULT_TERMINAL_HEIGHT_PX = 240

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readPositiveNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

function readAttachments(value: unknown): ChatAttachment[] {
  return Array.isArray(value)
    ? value.filter((item): item is ChatAttachment => isRecord(item))
    : []
}

function readQuoteAttachments(value: unknown): PersistedQuoteAttachment[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!isRecord(item)) return []
    const id = readString(item.id)
    const text = readString(item.text).trim()
    return id && text ? [{ id, text }] : []
  })
}

function emptyState(chatId: string): PersistedChatPageState {
  return {
    version: 1,
    chatId,
    updatedAt: 0,
    composer: {
      draft: '',
      imageAttachments: [],
      quoteAttachments: [],
    },
    ui: {
      terminalOpen: false,
      terminalHeightPx: DEFAULT_TERMINAL_HEIGHT_PX,
      dismissedErrorMessage: null,
    },
  }
}

export function normalizeChatPageState(chatId: string, value: unknown): PersistedChatPageState {
  const fallback = emptyState(chatId)
  if (!isRecord(value)) return fallback

  const composer = isRecord(value.composer) ? value.composer : {}
  const ui = isRecord(value.ui) ? value.ui : {}

  return {
    version: 1,
    chatId,
    updatedAt: readPositiveNumber(value.updatedAt, 0),
    composer: {
      draft: readString(composer.draft),
      imageAttachments: readAttachments(composer.imageAttachments),
      quoteAttachments: readQuoteAttachments(composer.quoteAttachments),
      ...(readString(composer.dismissedPageContextId)
        ? { dismissedPageContextId: readString(composer.dismissedPageContextId) }
        : {}),
    },
    ui: {
      terminalOpen: ui.terminalOpen === true,
      terminalHeightPx: readPositiveNumber(ui.terminalHeightPx, DEFAULT_TERMINAL_HEIGHT_PX),
      dismissedErrorMessage:
        typeof ui.dismissedErrorMessage === 'string'
          ? ui.dismissedErrorMessage
          : null,
    },
  }
}

const chatPageStateStore = createInternalPageStateStore<PersistedChatPageState>({
  namespace: STORAGE_NAMESPACE,
  normalize: normalizeChatPageState,
})

function storageKey(chatId: string, surfaceId?: string | null): string {
  const normalizedSurfaceId = surfaceId?.trim() ?? ''
  return normalizedSurfaceId ? `${normalizedSurfaceId}\u0000${chatId}` : chatId
}

export function loadChatPageState(
  chatId: string | null | undefined,
  surfaceId?: string | null,
): PersistedChatPageState | null {
  const normalizedChatId = chatId?.trim() ?? ''
  if (!normalizedChatId) return null
  const state = chatPageStateStore.load(storageKey(normalizedChatId, surfaceId))
  return state ? { ...state, chatId: normalizedChatId } : null
}

export function saveChatPageState(
  chatId: string,
  patch: ChatPageStatePatch,
  surfaceId?: string | null,
): PersistedChatPageState | null {
  const normalizedChatId = chatId.trim()
  if (!normalizedChatId) return null
  return chatPageStateStore.update(storageKey(normalizedChatId, surfaceId), (current) => ({
    ...current,
    chatId: normalizedChatId,
    updatedAt: Date.now(),
    composer: {
      ...current.composer,
      ...patch.composer,
    },
    ui: {
      ...current.ui,
      ...patch.ui,
    },
  }))
}
