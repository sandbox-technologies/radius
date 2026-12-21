import type { ChatPageCommand } from './contracts/chat'

/**
 * Outcome of dispatching a chat:command in the internal-page bridge. A handler
 * returns `{ handled: true }` when it acted, or `{ handled: false, reason }` to
 * surface a gap (an unwired capability, or a transient failure such as a
 * missing session) loudly instead of silently doing nothing.
 */
export type CommandOutcome = { handled: true } | { handled: false; reason: string }

/**
 * Declarative source of truth for which chat:command variants the internal-page
 * bridge actually wires. `true` = handled; a string = an explicit, known gap
 * (the reason).
 *
 * This `Record<ChatPageCommand['type'], …>` is exhaustive, so adding a new
 * command variant to the contract forces an entry here. Together with the
 * mapped-type handler map in `chat-command-bridge.ts`, a capability
 * can no longer be silently dropped the way `steer`/`continue`/`pick-files`
 * were. The bridge-coverage test reads this to report the live gap list.
 */
export const CHAT_COMMAND_HANDLING: Record<ChatPageCommand['type'], true | string> = {
  ready: true,
  send: true,
  steer: true,
  queue: true,
  'queue-steer': true,
  'queue-remove': true,
  'queue-clear': true,
  cancel: true,
  'preview-tab': true,
  'open-link': true,
  'focus-chat-action': true,
  'select-start-runtime': true,
  'select-runtime': true,
  'update-runtime': true,
  'generate-title': true,
  'set-draft': true,
  'permission-reply': true,
  'open-review-diff': true,
  'open-settings': true,
  'set-default-chat-model': true,
  'set-default-chat-effort': true,
  'set-default-chat-permissions': true,
}

export function chatCommandGap(type: ChatPageCommand['type']): CommandOutcome {
  const status = CHAT_COMMAND_HANDLING[type]
  return status === true ? { handled: true } : { handled: false, reason: status }
}
