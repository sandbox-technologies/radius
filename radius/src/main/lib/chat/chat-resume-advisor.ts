// Stale-resume advisor.
//
// The Claude Code CLI warns interactively before resuming a long-idle, large
// session because the resume re-ingests the whole transcript uncached and can
// burn a substantial share of subscription usage limits. That warning never
// crosses the SDK wire, so Radius replicates the same heuristic host-side and the
// composer asks here before dispatching a send.
//
// Everything on this path must stay cheap (two SQLite point reads at worst,
// plus the harness's file/preference-backed billing check): it runs on every
// send for providers that declare the `resume` capability.
//
// Default dependencies resolve lazily so this module stays import-light for
// hermetic tests (the settings store pulls in electron; the extension registry
// pulls in every bundled harness).

import type { RuntimeAgentResumeCapability } from '@main/lib/agent-runtime/extensions/types.ts'
import type {
  BrowserShellChatResumeAdviceRequest,
  BrowserShellChatResumeAdviceResponse,
  BrowserShellChatResumeWarningDismissRequest,
  BrowserShellChatResumeWarningDismissResponse,
} from '@shared/chat/contracts'

/** Rough chars-per-token divisor, matching the CLI's transcript estimate. */
const CHARS_PER_TOKEN = 4

export interface ChatResumeAdvisorConversation {
  sessionId: string
  scopeId: string
  persistenceRootPath: string
  lastMessageAt?: number
}

export interface ChatResumeAdvisorDependencies {
  getResumeCapability(provider: string): Promise<RuntimeAgentResumeCapability | null> | RuntimeAgentResumeCapability | null
  getConversation(conversationId: string): Promise<ChatResumeAdvisorConversation | null> | ChatResumeAdvisorConversation | null
  estimateTranscriptChars(input: {
    scopeId: string
    sessionId: string
    persistenceRootPath: string
  }): Promise<number> | number
  isWarningDismissed(provider: string): Promise<boolean> | boolean
  now(): number
}

const defaultDependencies: ChatResumeAdvisorDependencies = {
  getResumeCapability: async (provider) => {
    const { getRuntimeManagedAgentExtensionForProvider } = await import('@main/lib/agent-runtime/extensions/service.ts')
    return getRuntimeManagedAgentExtensionForProvider(provider)?.resume ?? null
  },
  getConversation: async id => (await import('../../radiusd/desktop')).call('lookupConversation', id),
  estimateTranscriptChars: async input => (await import('../../radiusd/desktop')).call('estimateTranscriptChars', input),
  isWarningDismissed: async (provider) => {
    const { getNativeSettingsPreferences } = await import('@main/features/settings/settings-preferences-store')
    return getNativeSettingsPreferences().staleResumeWarningDismissedProviders.includes(provider)
  },
  now: () => Date.now(),
}

const NO_WARNING: BrowserShellChatResumeAdviceResponse = { warn: false }

/**
 * Decide whether the composer should warn before this send. Checks run
 * cheapest-first; the transcript size scan only happens once the conversation
 * is already known to be stale.
 */
export async function adviseChatResume(
  request: BrowserShellChatResumeAdviceRequest,
  dependencies: ChatResumeAdvisorDependencies = defaultDependencies,
): Promise<BrowserShellChatResumeAdviceResponse> {
  const provider = request.provider?.trim()
  const conversationId = request.conversationId?.trim()
  if (!provider || !conversationId) return NO_WARNING

  const capability = await dependencies.getResumeCapability(provider)
  if (!capability) return NO_WARNING
  if (await dependencies.isWarningDismissed(provider)) return NO_WARNING

  const conversation = await dependencies.getConversation(conversationId)
  if (!conversation?.lastMessageAt) return NO_WARNING

  const idleMinutes = (dependencies.now() - conversation.lastMessageAt) / 60_000
  if (idleMinutes < capability.policy.staleAfterMinutes) return NO_WARNING

  if (!(await capability.billsAgainstUsageLimits())) return NO_WARNING

  const estimatedTokens = Math.round(await dependencies.estimateTranscriptChars({
    scopeId: conversation.scopeId,
    sessionId: conversation.sessionId,
    persistenceRootPath: conversation.persistenceRootPath,
  }) / CHARS_PER_TOKEN)
  if (estimatedTokens < capability.policy.minEstimatedTokens) return NO_WARNING

  return {
    warn: true,
    idleMinutes: Math.round(idleMinutes),
    estimatedTokens,
    ...(capability.summarizeCommand ? { summarizeCommand: capability.summarizeCommand } : {}),
  }
}

/** Persist a "Don't ask again" choice for one provider's stale-resume warning. */
export async function dismissChatResumeWarning(
  request: BrowserShellChatResumeWarningDismissRequest,
): Promise<BrowserShellChatResumeWarningDismissResponse> {
  const provider = request.provider?.trim()
  if (!provider) return { ok: false, error: 'A provider is required.' }
  const { getNativeSettingsPreferences, updateNativeSettingsPreferences } =
    await import('@main/features/settings/settings-preferences-store')
  const current = getNativeSettingsPreferences().staleResumeWarningDismissedProviders
  if (!current.includes(provider)) {
    updateNativeSettingsPreferences({
      staleResumeWarningDismissedProviders: [...current, provider],
    })
  }
  return { ok: true }
}
