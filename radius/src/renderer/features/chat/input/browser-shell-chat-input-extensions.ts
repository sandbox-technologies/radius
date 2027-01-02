import { createChatInputExtensions } from '@inspector/chat-ui/composer'
import { t } from '@shared/i18n'

import { BrowserShellMentionNode } from './browser-shell-mention-node'
import { type BrowserShellMentionTab } from './browser-shell-mention-tabs'
import {
  createBrowserShellSlashCommandSuggestion,
  slashCommandSuggestion as defaultSlashCommandSuggestion,
  type BrowserShellSlashCommandOptions,
} from './browser-shell-skill-suggestion'
import { createBrowserTabMentionSuggestion } from './browser-shell-tab-mention-suggestion'
import type { BrowserShellMentionWorkspaceRoot } from './workspace-file-mention-search'

export const DEFAULT_BROWSER_SHELL_CHAT_PLACEHOLDER = 'Plan, @ for context, / for skills, ...'

export type CreateBrowserShellChatInputExtensionsOptions = {
  placeholder?: string | (() => string)
  enableSlashCommands?: boolean
  enableBrowserTabMentions?: boolean
  getMentionTabs?: () => readonly BrowserShellMentionTab[]
  /** Workspace roots searched by the shared file-mention provider. */
  getMentionWorkspaceRoots?: () => readonly BrowserShellMentionWorkspaceRoot[]
  /** Tab ids in the active split; surfaces the "This split (N)" synthetic mention. */
  getSplitTabIds?: () => readonly number[]
  /**
   * Called after the user picks the currently active tab from the `@`
   * suggestion menu. The chat surface uses this to clear a dismissed
   * current-tab card so it reappears above the composer.
   */
  onActiveTabMentioned?: () => void
  /**
   * Called as keyboard or pointer selection moves through the `@` tab
   * suggestion menu, so browser chrome can mirror the previewed tab.
   */
  onMentionTabPreviewChange?: (tabId: number | null) => void
  /**
   * Provider slash-command wiring for the `/` menu (e.g. Claude Code's
   * /compact): current provider, streaming gate, and the immediate dispatcher.
   */
  slashCommandOptions?: BrowserShellSlashCommandOptions
  /** Surface-specific slash menu; used by new-tab's host-backed skill loader. */
  slashCommandSuggestion?: unknown
}

export function createBrowserShellChatInputExtensions(
  options: CreateBrowserShellChatInputExtensionsOptions = {},
): ReturnType<typeof createChatInputExtensions> {
  const {
    placeholder = () => t('chat.placeholder'),
    enableSlashCommands = true,
    enableBrowserTabMentions = true,
    getMentionTabs,
    getMentionWorkspaceRoots,
    getSplitTabIds,
    onActiveTabMentioned,
    onMentionTabPreviewChange,
    slashCommandOptions,
    slashCommandSuggestion,
  } = options

  return createChatInputExtensions({
    placeholder,
    slashCommandSuggestion: enableSlashCommands
      ? slashCommandSuggestion ?? (slashCommandOptions
        ? createBrowserShellSlashCommandSuggestion(slashCommandOptions)
        : defaultSlashCommandSuggestion)
      : undefined,
    mentionSuggestion: enableBrowserTabMentions || getMentionWorkspaceRoots
      ? createBrowserTabMentionSuggestion(
          getMentionTabs,
          getSplitTabIds,
          onActiveTabMentioned,
          onMentionTabPreviewChange,
          getMentionWorkspaceRoots,
        )
      : undefined,
    mentionNodeView: BrowserShellMentionNode,
    enableSlashCommands,
  })
}
