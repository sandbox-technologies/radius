export { UserMessage } from './UserMessage'
export { useUserMessageState, type UserMessageState } from './useUserMessageState'
export {
  ConfirmResubmitDialog,
  getResubmitDefaultAction,
  getResubmitSkipPreference,
  setResubmitDefaultAction,
  setResubmitSkipPreference,
  type ResubmitAction,
} from './ConfirmResubmitDialog'
export { getAutomaticResubmitAction } from './resubmitState'
export { mapExistingAttachments } from './utils'
export { MAX_CONSOLE_LOG_SNAPSHOTS, EMPTY_ATTACHMENTS } from './constants'
export type {
  AttachedImageLike,
  ConsoleLogsLike,
  ConsoleLogsSnapshot,
  ExistingAttachmentEntry,
  ExtractMentionContexts,
  FormatConsoleLogsSnapshot,
  PageReferenceLike,
  ResubmitMessageMetadata,
  ResubmitMessageRequest,
  SessionLifecycleLike,
  SessionLifecyclePhase,
  UserMessageAttachmentsFeature,
  UserMessageProps,
} from './UserMessage.types'
