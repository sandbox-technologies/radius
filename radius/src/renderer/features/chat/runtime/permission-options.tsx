import * as React from 'react'
import { Hand, Lock, PenLine, ShieldCheck, ShieldOff, ShieldQuestion } from 'lucide-react'

import type { ChatInputPermissionOption } from '@inspector/chat-ui'
import type { BrowserShellRuntimeProvider } from '@shared/chat/contracts'
import { t } from '@shared/i18n'

import { runtimeCatalogForProvider } from './browser-shell-runtime-provider-data'

function buildBrowserShellChatPermissionOptions(): ReadonlyArray<ChatInputPermissionOption> {
  return [
    {
      id: 'default',
      label: t('chat.permissions.defaultLabel'),
      description: t('chat.permissions.defaultDescription'),
      shortLabel: t('chat.permissions.defaultShort'),
      icon: <Hand className="size-3.5" strokeWidth={1.8} />,
    },
    {
      id: 'ask',
      label: t('chat.permissions.askLabel'),
      description: t('chat.permissions.askDescription'),
      shortLabel: t('chat.permissions.askShort'),
      icon: <ShieldQuestion className="size-3.5" strokeWidth={1.8} />,
    },
    {
      id: 'auto-approve',
      label: t('chat.permissions.autoLabel'),
      description: t('chat.permissions.autoDescription'),
      shortLabel: t('chat.permissions.autoShort'),
      icon: <ShieldCheck className="size-3.5" strokeWidth={1.8} />,
    },
    {
      id: 'bypass',
      label: t('chat.permissions.bypassLabel'),
      shortLabel: t('chat.permissions.bypassShort'),
      description: t('chat.permissions.bypassDescription'),
      tone: 'warning',
      icon: <ShieldOff className="size-3.5" strokeWidth={1.8} />,
    },
  ]
}

/**
 * Composer permission-mode options, ids matching `BrowserShellPermissionMode`.
 * Shared by the chat surface and the internal chat page composer.
 */
export const BROWSER_SHELL_CHAT_PERMISSION_OPTIONS: ReadonlyArray<ChatInputPermissionOption> =
  buildBrowserShellChatPermissionOptions()

/**
 * Permission options for a specific harness: modes the provider's runtime
 * catalog declares unsupported (`permissions.unsupportedModes`) render
 * disabled with a hover explanation. The declaration lives on the catalog —
 * host code branches only on it, never on provider identity, so extension
 * harnesses get a correct selector for free.
 */
export function permissionOptionsForRuntimeProvider(
  provider: string | undefined,
): ReadonlyArray<ChatInputPermissionOption> {
  const catalog = runtimeCatalogForProvider(provider as BrowserShellRuntimeProvider | undefined)
  const unsupported = new Set<string>(catalog?.permissions?.unsupportedModes ?? [])
  if (provider === 'antigravity') {
    return [
      {
        id: 'default',
        label: t('chat.permissions.supervisedLabel'),
        description: t('chat.permissions.supervisedDescription'),
        icon: <Lock className="size-3.5" strokeWidth={1.8} />,
      },
      {
        id: 'auto-accept-edits',
        label: t('chat.permissions.autoAcceptEditsLabel'),
        description: t('chat.permissions.autoAcceptEditsDescription'),
        icon: <PenLine className="size-3.5" strokeWidth={1.8} />,
      },
      ...(catalog && !unsupported.has('auto-approve') ? [{
        id: 'auto-approve',
        label: t('chat.permissions.autoShort'),
        description: t('chat.permissions.antigravityAutoDescription'),
        icon: <ShieldCheck className="size-3.5" strokeWidth={1.8} />,
      }] : []),
      {
        id: 'bypass',
        label: t('chat.permissions.bypassLabel'),
        description: t('chat.permissions.antigravityBypassDescription'),
        tone: 'warning',
        icon: <ShieldOff className="size-3.5" strokeWidth={1.8} />,
      },
    ]
  }
  const baseOptions = buildBrowserShellChatPermissionOptions()
  if (unsupported.size === 0) return baseOptions
  const reason = t('chat.permissions.unsupportedReason', {
    provider: catalog?.label ?? 'This provider',
  })
  return baseOptions.map((option) =>
    unsupported.has(option.id)
      ? { ...option, disabled: true, disabledReason: reason }
      : option,
  )
}
