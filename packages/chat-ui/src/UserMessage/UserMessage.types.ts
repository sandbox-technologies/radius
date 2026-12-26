import type * as React from 'react'
import type { ChatAttachment, ChatQuoteAttachment, MentionContextDescriptor } from '@inspector/contracts'
import type { UseEditorOptions } from '@tiptap/react'

import type {
  ChatInputModelOption,
  ChatInputProviderOption,
  ChatInputProviderStatusMap,
} from '../composer/composerTypes'
import type { ResubmitAction } from './ConfirmResubmitDialog'

export type ResubmitMessageMetadata = {
  htmlContent?: string
  attachments?: ChatAttachment[]
  imageAttachments?: ChatAttachment[]
  pageReferences?: PageReferenceLike[]
  quoteAttachments?: ChatQuoteAttachment[]
  provider?: string
  model?: string
}

export type ResubmitMessageRequest = {
  messageIndex: number
  combinedMessage: string
  metadata?: ResubmitMessageMetadata
  body: {
    model: string
    provider?: string
    mentionContexts?: MentionContextDescriptor[]
    attachments?: ChatAttachment[]
    imageAttachments?: ChatAttachment[]
    quoteAttachments?: ChatQuoteAttachment[]
  }
  action: Exclude<ResubmitAction, 'cancel'>
}

export type ExistingAttachmentEntry = ChatAttachment & {
  id: string
}

export type PageReferenceLike = {
  id: string
  path: string
  kind?: MentionContextDescriptor['kind']
  tabId?: string
  workspacePath?: string
  label: string
  favicon?: string
  url?: string
}

export type AttachedImageLike = {
  id: string
  file?: File
  previewUrl?: string
  mediaUrl?: string
  originalName: string
  attachmentKind?: ChatAttachment['attachmentKind']
  status: 'pending' | 'ready' | 'error'
  absolutePath?: string
  relativePath?: string
  metadata?: ChatAttachment
}

export type ConsoleLogsSnapshot = {
  label: string
  logsText: string
  snapshotId: string
  statusColor?: string
}

export type ConsoleLogsLike = {
  entries: ReadonlyArray<unknown>
  statusColor?: string
}

export type FormatConsoleLogsSnapshot = (logs: ConsoleLogsLike) => ConsoleLogsSnapshot

export type ExtractMentionContexts = (editorJSON: unknown) => MentionContextDescriptor[]

/**
 * Lifecycle phases used to detect whether a turn is mid-flight. Plain
 * strings keep the shared component independent of chat-core internals.
 */
export type SessionLifecyclePhase =
  | 'idle'
  | 'preflighting'
  | 'submitted'
  | 'streaming'
  | 'completed'
  | 'errored'
  | 'cancelled'
  | string

export type SessionLifecycleLike = {
  phase: SessionLifecyclePhase
  activeTurnIndex?: number | null
}

/**
 * Bag of attachment-management callbacks injected by the host. Decoupling
 * this from the desktop's `useImageAttachments` lets the browser-shell
 * (or any other consumer) wire its own attachment store while reusing the
 * same UI.
 */
export type UserMessageAttachmentsFeature = {
  attachments: AttachedImageLike[]
  readyAttachments: AttachedImageLike[]
  hasPendingAttachments: boolean
  handleRemoveAttachment: (id: string) => void
  clearAttachments: () => void
  isDragOver: boolean
  handleDragEnter: React.DragEventHandler<HTMLDivElement>
  handleDragOver: React.DragEventHandler<HTMLDivElement>
  handleDragLeave: React.DragEventHandler<HTMLDivElement>
  handleDrop: React.DragEventHandler<HTMLDivElement>
  handlePaste: (event: ClipboardEvent) => void
  addFiles?: (files: File[] | FileList) => void
  materializeAttachment?: (
    attachment: ExistingAttachmentEntry | AttachedImageLike,
  ) => ChatAttachment | null | Promise<ChatAttachment | null>
}

export type UserMessageRenderSelectorApi = {
  value: string
  onChange: (next: string) => void
  disabled: boolean
}

export type RenderProviderSelector = (
  api: UserMessageRenderSelectorApi & {
    options: ChatInputProviderOption[]
    connectionStatus?: ChatInputProviderStatusMap
    onBeforeOpen?: () => void
    shortText?: boolean
  },
) => React.ReactNode

export type RenderModelSelector = (
  api: UserMessageRenderSelectorApi & {
    options: ReadonlyArray<ChatInputModelOption>
  },
) => React.ReactNode

export interface UserMessageProps {
  text: string
  className?: string
  visualStyle?: 'default' | 'inline-start'

  // Provider / model state seed
  providerOptions: ChatInputProviderOption[]
  modelOptions: ReadonlyArray<ChatInputModelOption>
  defaultProvider?: string
  defaultModel?: string
  providerConnectionStatus?: ChatInputProviderStatusMap
  refreshConnectionStatus?: () => Promise<void> | void
  /**
   * Called when the provider value changes inside the bubble. Hosts may use
   * this to refresh the model list for the new provider; if not provided the
   * shared component leaves modelOptions unchanged.
   */
  onProviderChange?: (provider: string) => ReadonlyArray<ChatInputModelOption> | void

  // Content
  /** Structured display content; text remains the accessible copy representation. */
  readOnlyContent?: React.ReactNode
  contentAsHTML?: boolean
  showToolbar?: boolean
  attachments?: ChatAttachment[]
  quoteAttachments?: ChatQuoteAttachment[]
  pageReferences?: PageReferenceLike[]
  sentAt?: Date | number | string
  /** Optional host-provided copy body for the read-only message action. */
  copyText?: string
  /** Optional lazy copy body for hosts where building the copy payload is expensive. */
  getCopyText?: () => string | undefined

  // Identity
  messageKey?: string
  messageIndex?: number
  historyIndex?: number
  turnIndex: number

  // Behavior
  enableEditing?: boolean
  onResubmitMessage?: (payload: ResubmitMessageRequest) => Promise<void>
  sessionLifecycle?: SessionLifecycleLike

  // Element selection / screenshot / console-logs toolbar
  onRequestElementSelector?: () => void
  isElementSelectorActive?: boolean
  onRequestScreenshotSelector?: () => void
  isScreenshotSelectorActive?: boolean
  consoleLogs?: ConsoleLogsLike
  onRequestConsoleLogs?: () => void

  // Host injections
  attachmentsFeature?: UserMessageAttachmentsFeature
  /**
   * Resolve a preview URL for an existing-message attachment. Receives the
   * full attachment so hosts that store images by `id` (browser-shell's
   * IndexedDB) or by `absolutePath` (desktop file://) can both work.
   */
  resolveAttachmentUrl?: (attachment: ExistingAttachmentEntry) => string
  extractMentionContexts?: ExtractMentionContexts
  formatConsoleLogsSnapshot?: FormatConsoleLogsSnapshot
  getInlineSpacer?: (text: string) => string | null
  /**
   * If set, the shared component listens for this window event and forwards
   * any `event.detail: File[]` payload to the attachments host.
   */
  imagesEventName?: string

  // TipTap configuration
  workspacePath?: string
  editorExtensions?: UseEditorOptions['extensions']

  // Slots / overrides
  /**
   * Absolutely-positioned content rendered in the top-right corner of the
   * bubble (e.g. desktop checkpoint Undo button). The shared component
   * reserves the necessary right padding when this is present.
   */
  endAdornment?: React.ReactNode
  renderProviderSelector?: RenderProviderSelector
  renderModelSelector?: RenderModelSelector
}
