import type { BrowserShellProfileRecord } from '@shared/profiles/contracts'
import type { BrowserShellAgentAuthStatuses } from '@shared/agent-auth/contracts'
import type { BrowserShellRuntimeSelection } from '@shared/chat/contracts'
import { resolveProfileColor } from '@shared/profiles/palette'
import {
  createNewtabPresentationSeed,
  type NewtabPresentationSeed,
} from '@shared/internal-pages/newtab-presentation-seed'
import type { DeclaredRuntimeDefaults } from '@shared/chat/browser-shell-runtime-selection'
import type { ChatLastUsedRuntimeMemory } from '@shared/chat/last-used-runtime'
import thinkingLevelIndicator from '@inspector/chat-core/thinking-level-indicator'
import { runtimeModelIconName } from '@shared/chat/runtime-model-icon'
import {
  newChatRuntimeDefaultsFromSettings,
  resolveBrowserShellRuntimeSelection,
  resolveInitialRuntimeSelection,
  type NewChatRuntimeScope,
} from '@shared/chat/browser-shell-runtime-selection'
import {
  intelligenceOptionsForRuntimeModel,
  modelPickerIdForRuntimeModel,
  modelsForProvider,
  shouldShowIntelligenceControlForRuntimeModel,
  speedOptionsForRuntimeModel,
} from '@shared/chat/browser-shell-runtime-provider-data'

const { thinkingLevelIndicatorState } = thinkingLevelIndicator

export function presentationRuntimeForSelection(
  selection: BrowserShellRuntimeSelection,
): NewtabPresentationSeed['runtime'] {
  const pickerModelId = modelPickerIdForRuntimeModel(selection.model)
  const modelLabel = modelsForProvider(selection.provider)
    .find((model) => model.id === pickerModelId)?.label ?? pickerModelId
  const intelligenceOptions = intelligenceOptionsForRuntimeModel(selection.model)
  const intelligenceLabel = intelligenceOptions
    .find((option) => option.id === selection.intelligenceLevel)?.label ?? selection.intelligenceLevel
  const intelligenceIndicator = thinkingLevelIndicatorState(
    selection.intelligenceLevel,
    intelligenceOptions,
  )
  return {
    selection,
    modelLabel,
    modelIcon: runtimeModelIconName(selection),
    intelligenceLabel,
    intelligenceBars: intelligenceIndicator.filledBars,
    intelligenceTotalBars: intelligenceIndicator.totalBars,
    showIntelligence: shouldShowIntelligenceControlForRuntimeModel(selection.model),
    showSpeed: speedOptionsForRuntimeModel(selection.model)
      .some((option) => option.id === 'fast'),
  }
}

export function newtabPresentationSeedWithRuntimePatch(
  seed: NewtabPresentationSeed,
  patch: Partial<BrowserShellRuntimeSelection>,
): NewtabPresentationSeed {
  const selection = resolveBrowserShellRuntimeSelection({
    patch: {
      ...seed.runtime.selection,
      ...patch,
    },
  })
  return createNewtabPresentationSeed({
    profile: seed.profile,
    runtime: presentationRuntimeForSelection(selection),
  })
}

/** A seed for one specific chat. See `NewtabPresentationSeed['runtime']['scope']`. */
export function tabScopedNewtabPresentationSeed(
  seed: NewtabPresentationSeed,
  selection: BrowserShellRuntimeSelection,
): NewtabPresentationSeed {
  const { revision: _revision, ...runtime } = selection
  return createNewtabPresentationSeed({
    profile: seed.profile,
    runtime: { ...presentationRuntimeForSelection(runtime), scope: 'tab' },
  })
}

export function buildNewtabPresentationSeed(
  profile: BrowserShellProfileRecord,
  settingsPreferences: { declaredChatDefaults: DeclaredRuntimeDefaults | null; chatLastUsedRuntime?: ChatLastUsedRuntimeMemory | null },
  agentAuthStatuses?: BrowserShellAgentAuthStatuses | null,
  /** The project a new chat is born in. Omit for chats outside projects. */
  scope?: NewChatRuntimeScope | null,
): NewtabPresentationSeed {
  const profileColor = resolveProfileColor(profile)
  const selection = resolveInitialRuntimeSelection(newChatRuntimeDefaultsFromSettings(settingsPreferences, scope), {
    agentExecutionMode: 'project',
    agentAuthStatuses,
  })

  return createNewtabPresentationSeed({
    profile: {
      id: profile.id,
      colorId: profileColor.id,
      colorHex: profileColor.hex,
      offTheRecord: profile.offTheRecord === true,
    },
    runtime: presentationRuntimeForSelection(selection),
  })
}
