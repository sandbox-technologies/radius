import { buildNewtabPresentationSeed } from '@shared/internal-pages/newtab-presentation-policy'
import { applyRuntimeProviderModelsFromSettingsPreferences } from '@shared/chat/browser-shell-runtime-provider-data'
import { parseChatLastUsedRuntimeMemory } from '@shared/chat/last-used-runtime'
import type { DeclaredRuntimeDefaults, NewChatRuntimeScope } from '@shared/chat/browser-shell-runtime-selection'
import type { BrowserShellProfileRecord } from '@shared/profiles/contracts'

/** Demand-loaded for tab creation (or explicit prewarming). Provider catalogs
 * include model SDK data, so merely creating a native window must not load it.
 * Once loaded, input uses cached policy rather than reading files. */
export function createWindowNewtabPolicy(profile: () => BrowserShellProfileRecord, initial: Record<string, unknown>) {
  let preferences = initial
  const update = (next: Record<string, unknown>) => {
    preferences = next
    applyRuntimeProviderModelsFromSettingsPreferences(next)
  }
  update(initial)
  return {
    update,
    seed: (scope?: NewChatRuntimeScope) => buildNewtabPresentationSeed(profile(), {
      declaredChatDefaults: preferences.radiusChatDefaults as DeclaredRuntimeDefaults | null ?? null,
      chatLastUsedRuntime: parseChatLastUsedRuntimeMemory(preferences.chatLastUsedRuntime),
    }, undefined, scope),
  }
}
