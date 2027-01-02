import { useComposerKeybindings } from '@renderer/features/chat/runtime/use-composer-keybindings'
import { useChatModelFavorites } from '@renderer/features/chat/runtime/use-chat-model-favorites'
import type { ChatInputModelSelection } from '@inspector/chat-ui'
import React from 'react'
import { useTranslation } from '@shared/i18n/react'
import {
  isRuntimeIntelligenceLevel,
  isRuntimeSpeed,
} from '@shared/agent-runtime/model-controls'
import { isBrowserShellPermissionMode } from '@shared/chat/agent-permission-settings'
import { permissionOptionsForRuntimeProvider } from '@renderer/features/chat/runtime/permission-options'
import { presentationRuntimeForSelection } from '@renderer/features/tabs/runtime/newtab-presentation-seed'
import { rememberChatRuntimePresentation } from '@shared/chat/chat-runtime-presentation-memory'
import { buildProviderConnectionStatus } from '@renderer/features/chat/components/chat-surface.helpers'
import {
  chatModeOptionsForProvider, clampPermissionModeForRuntimeProvider,
  clampRuntimeIntelligenceLevelForRuntimeModel, clampRuntimeSpeedForRuntimeModel,
  intelligenceOptionsForRuntimeModel, isRuntimeProvider, modelGroupsForRuntimeModel,
  modelGroupsWithProviderConnectionStatus, modelOptionsWithProviderConnectionStatus,
  modelsForRuntimeModel, useRuntimeProviderCatalogsVersion, providerForRuntimeModel,
  runtimeModelForProvider, modelPickerIdForRuntimeModel,
  shouldShowIntelligenceControlForRuntimeModel, speedOptionsForRuntimeModel,
} from '@renderer/features/chat/runtime/browser-shell-runtime-providers'
import { debugHarnessSelection } from '@renderer/features/chat/debug/harness-selection-debug-log'
import { getPresentationSeedStorage } from './chat-runtime-seeds'
import type { ChatRuntimeSelection } from './use-chat-runtime-selection'
import type { ChatPageBridge } from './use-chat-page-bridge'
import type { ChatHistory } from './use-chat-history'
import type { ChatComposerState } from './use-chat-composer-state'

export type ChatModelControls = ReturnType<typeof useChatModelControls>

export function useChatModelControls({ selection, bridge, history, composerState }: {
  selection: ChatRuntimeSelection
  bridge: ChatPageBridge
  history: Pick<ChatHistory, 'shouldUpdateSharedRuntimeDefaults'>
  composerState: Pick<ChatComposerState, 'agentConnectGateRef'>
}) {
  const { t, i18n } = useTranslation()
  const activeLanguage = i18n.language
  const {
    runtime, localRuntimeOverride, rememberedChatRuntime, applyOptimisticRuntimePatch,
    stageNextTabRuntimeDefaults,
  } = selection
  const {
    snapshot, resolvedChatId, runtimeDefaultsReady, newtabGlobalSnapshot, postChatCommand, mutateConversation,
  } = bridge
  const { shouldUpdateSharedRuntimeDefaults } = history
  const { agentConnectGateRef } = composerState

  // These memos read the module-level catalog registry, which the async
  // newtab snapshot mutates after first render — the version dep is what
  // recomputes them when host catalogs (e.g. the fetched Cursor account
  // model list) arrive without runtime.model/provider changing.
  const runtimeCatalogsVersion = useRuntimeProviderCatalogsVersion()
  const modelOptions = React.useMemo(
    () => modelsForRuntimeModel(runtime.model),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runtime.model, runtimeCatalogsVersion],
  )
  const modelGroups = React.useMemo(
    () => modelGroupsForRuntimeModel(runtime.model, runtime.provider),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runtime.model, runtime.provider, runtimeCatalogsVersion],
  )
  const intelligenceOptions = React.useMemo(
    () => intelligenceOptionsForRuntimeModel(runtime.model).map((option) => {
      const keyById: Record<string, string> = {
        off: 'chat.controls.effortOff',
        minimal: 'chat.controls.effortMinimal',
        low: 'chat.controls.effortLow',
        medium: 'chat.controls.effortMedium',
        high: 'chat.controls.effortHigh',
        xhigh: 'chat.controls.effortXhigh',
        max: 'chat.controls.effortMax',
        ultra: 'chat.controls.effortUltra',
      }
      const key = keyById[option.id]
      return key ? { ...option, label: String(t(key)) } : option
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runtime.model, runtimeCatalogsVersion, activeLanguage, t],
  )
  const speedOptions = React.useMemo(
    () => speedOptionsForRuntimeModel(runtime.model).map((option) => {
      if (option.id === 'standard') {
        return {
          ...option,
          label: t('chat.controls.speedStandard'),
          description: t('chat.controls.speedStandardDescription'),
        }
      }
      if (option.id === 'fast') {
        return {
          ...option,
          label: t('chat.controls.speedFast'),
          description: t('chat.controls.speedFastDescription'),
        }
      }
      return option
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runtime.model, runtimeCatalogsVersion, activeLanguage, t],
  )
  const showIntelligence = shouldShowIntelligenceControlForRuntimeModel(runtime.model)
  const showSpeed = speedOptions.some((option) => option.id === 'fast')
  const hasHostRuntime = Boolean(snapshot?.runtime)
  React.useEffect(() => {
    // Only a host-confirmed chat is remembered: before the first snapshot the
    // presented runtime may still be the default this memory exists to replace.
    if (!resolvedChatId || !hasHostRuntime) return
    const presentation = presentationRuntimeForSelection(runtime)
    // No label yet means this provider's catalog has not arrived. The catalog
    // version reruns this once it has, so a raw model id is never remembered.
    if (presentation.modelLabel === runtime.model) return
    rememberChatRuntimePresentation(getPresentationSeedStorage(), resolvedChatId, presentation)
  }, [hasHostRuntime, resolvedChatId, runtime, runtimeCatalogsVersion])

  // Runtime identity is trustworthy when it comes from the conversation
  // itself or an explicit user pick. A fresh start surface is only showing
  // `defaultRuntime`, which holds hardcoded fallbacks until a real settings
  // source lands — and even then the first payload's catalogs can be
  // incomplete (harness extensions still registering), which renders chips
  // with failed label lookups for a commit. So on the defaults path the
  // identity controls (model/effort/speed/permissions) render only once the
  // declared defaults have landed AND the resolved model is present in the
  // current catalog options; the first paint never shows a default the user
  // didn't declare (the effort-flash bug) nor an empty/degenerate chip.
  const pickerModelId = modelPickerIdForRuntimeModel(runtime.model)
  const runtimeIdentityReady = Boolean(snapshot?.runtime)
    || Boolean(localRuntimeOverride)
    // A restored chat's remembered runtime is the conversation's own identity.
    || Boolean(rememberedChatRuntime)
    || (runtimeDefaultsReady && modelOptions.some((option) => option.id === pickerModelId))

  const providerConnectionStatus = React.useMemo(
    () => buildProviderConnectionStatus(newtabGlobalSnapshot.agentAuthStatuses ?? null),
    [newtabGlobalSnapshot.agentAuthStatuses],
  )
  const gatedModelGroups = React.useMemo(
    () => modelGroupsWithProviderConnectionStatus(modelGroups, providerConnectionStatus),
    [modelGroups, providerConnectionStatus],
  )
  const gatedModelOptions = React.useMemo(
    () => modelOptionsWithProviderConnectionStatus(modelOptions, runtime.provider, providerConnectionStatus),
    [modelOptions, providerConnectionStatus, runtime.provider],
  )

  const handleModelChange = React.useCallback((nextModel: string, selection?: ChatInputModelSelection) => {
    const inferredProvider = providerForRuntimeModel(nextModel)
    const nextProvider = selection?.provider && isRuntimeProvider(selection.provider)
      ? selection.provider
      : inferredProvider && isRuntimeProvider(inferredProvider)
        ? inferredProvider
        : runtime.provider
    const runtimePatch = {
      provider: nextProvider,
      model: nextModel,
      credentialSource: selection?.credentialSource,
      intelligenceLevel: clampRuntimeIntelligenceLevelForRuntimeModel(nextModel, runtime.intelligenceLevel),
      speed: clampRuntimeSpeedForRuntimeModel(nextModel, runtime.speed),
    }
    debugHarnessSelection('internal-chat:model-selected', {
      chatId: resolvedChatId,
      previousProvider: runtime.provider,
      previousModel: runtime.model,
      nextProvider,
      nextModel,
      selectionProvider: selection?.provider ?? null,
      inferredProvider: inferredProvider ?? null,
      credentialSource: selection?.credentialSource ?? null,
    })
    applyOptimisticRuntimePatch(runtimePatch, 'model')
    if (!resolvedChatId) return
    mutateConversation({
      type: 'select-runtime',
      conversationId: resolvedChatId,
      runtime: runtimePatch,
      userPick: true,
    })
  }, [
    applyOptimisticRuntimePatch,
    mutateConversation,
    resolvedChatId,
    runtime.intelligenceLevel,
    runtime.model,
    runtime.provider,
    runtime.speed,
  ])

  const handleDefaultModelChange = React.useCallback((nextModel: string) => {
    const trimmedModel = nextModel.trim()
    if (!trimmedModel) return
    postChatCommand({ type: 'set-default-chat-model', model: trimmedModel })
  }, [postChatCommand])

  const handleIntelligenceChange = React.useCallback((nextLevel: string) => {
    if (!isRuntimeIntelligenceLevel(nextLevel)) return
    const runtimePatch = {
      intelligenceLevel: clampRuntimeIntelligenceLevelForRuntimeModel(runtime.model, nextLevel),
    }
    applyOptimisticRuntimePatch(runtimePatch, 'intelligence')
    // Thinking is a page/conversation choice, even before the first message.
    // Writing the shared default here changes other untouched split panes.
    // Unbound start pages carry their local override into the first send.
    if (!resolvedChatId) return
    mutateConversation({
      type: 'select-runtime',
      conversationId: resolvedChatId,
      runtime: runtimePatch,
      userPick: true,
    })
  }, [applyOptimisticRuntimePatch, mutateConversation, resolvedChatId, runtime.model])

  const handleSpeedChange = React.useCallback((nextSpeed: string) => {
    if (!isRuntimeSpeed(nextSpeed)) return
    const runtimePatch = {
      speed: clampRuntimeSpeedForRuntimeModel(runtime.model, nextSpeed),
    }
    applyOptimisticRuntimePatch(runtimePatch, 'speed')
    if (!resolvedChatId) return
    mutateConversation({
      type: 'select-runtime',
      conversationId: resolvedChatId,
      runtime: runtimePatch,
      userPick: true,
    })
  }, [applyOptimisticRuntimePatch, mutateConversation, resolvedChatId, runtime.model])

  const handlePermissionModeChange = React.useCallback((nextPermissionMode: string) => {
    if (!isBrowserShellPermissionMode(nextPermissionMode)) return
    const runtimePatch = { permissionMode: nextPermissionMode }
    applyOptimisticRuntimePatch(runtimePatch, 'permissions')
    if (shouldUpdateSharedRuntimeDefaults) {
      stageNextTabRuntimeDefaults(runtimePatch)
      postChatCommand({
        type: 'set-default-chat-permissions',
        permissionMode: nextPermissionMode,
      })
    }
    // Keep a pre-bound blank conversation aligned with the default it changed.
    if (!resolvedChatId) return
    mutateConversation({
      type: 'select-runtime',
      conversationId: resolvedChatId,
      runtime: runtimePatch,
    })
  }, [applyOptimisticRuntimePatch, mutateConversation, postChatCommand, resolvedChatId, shouldUpdateSharedRuntimeDefaults, stageNextTabRuntimeDefaults])

  const handleChatModeChange = React.useCallback((nextMode: string) => {
    if (nextMode !== 'agent' && nextMode !== 'plan') return
    debugHarnessSelection('internal-chat:chat-mode-selected', {
      chatId: resolvedChatId,
      provider: runtime.provider,
      model: runtime.model,
      previousChatMode: runtime.chatMode ?? 'agent',
      nextChatMode: nextMode,
    })
    applyOptimisticRuntimePatch({ chatMode: nextMode }, 'chat-mode')
    if (!resolvedChatId) return
    mutateConversation({ type: 'select-runtime', conversationId: resolvedChatId, runtime: { chatMode: nextMode } })
  }, [applyOptimisticRuntimePatch, mutateConversation, resolvedChatId, runtime.chatMode, runtime.model, runtime.provider])

  const chatModeOptions = React.useMemo(
    () => chatModeOptionsForProvider(runtime.provider).map((option) => ({
      ...option,
      label: option.id === 'plan'
        ? t('chat.controls.modePlan')
        : option.id === 'agent'
          ? t('chat.controls.modeAgent')
          : option.label,
    })),
    [runtime.provider, t],
  )
  const modesFeature = React.useMemo(
    () => ({
      value: runtime.chatMode ?? 'agent',
      options: chatModeOptions,
      onChange: handleChatModeChange,
      presentation: 'plan-toggle' as const,
      settingsLabel: t('chat.controls.chatSettings'),
      openDirection: 'up' as const,
    }),
    [chatModeOptions, handleChatModeChange, runtime.chatMode, t],
  )
  const composerKeybindings = useComposerKeybindings()
  const modelFavorites = useChatModelFavorites()
  const modelsFeature = React.useMemo(
    () => runtimeIdentityReady ? ({
      value: modelPickerIdForRuntimeModel(runtimeModelForProvider(runtime.provider, runtime.model)),
      defaultModel: modelPickerIdForRuntimeModel(newtabGlobalSnapshot.defaultRuntimeSelection.model),
      options: gatedModelOptions,
      groups: gatedModelGroups,
      onChange: handleModelChange,
      onDefaultModelChange: handleDefaultModelChange,
      favorites: modelFavorites,
      keybindings: composerKeybindings,
      onOpenSettings: () => window.browserShell.openSettings({ section: 'chat' }),
      // Same sign-in and banner a held message gets, not a trip to Settings.
      onConnectProvider: (provider: string) => agentConnectGateRef.current?.requestConnect(provider),
      settingsLabel: t('chat.controls.harnesses'),
      openDirection: 'up' as const,
    }) : false as const,
    [
      runtimeIdentityReady,
      runtime.provider,
      runtime.model,
      newtabGlobalSnapshot.defaultRuntimeSelection.model,
      gatedModelOptions,
      gatedModelGroups,
      handleModelChange,
      handleDefaultModelChange,
      modelFavorites,
      composerKeybindings,
      agentConnectGateRef,
      t,
    ],
  )
  const intelligenceFeature = React.useMemo(
    () => showIntelligence && runtimeIdentityReady ? ({
      value: runtime.intelligenceLevel,
      options: intelligenceOptions,
      defaultValue: clampRuntimeIntelligenceLevelForRuntimeModel(runtime.model),
      onChange: handleIntelligenceChange,
    }) : false as const,
    [handleIntelligenceChange, intelligenceOptions, runtime.intelligenceLevel, runtime.model, runtimeIdentityReady, showIntelligence],
  )
  const speedFeature = React.useMemo(
    () => showSpeed && runtimeIdentityReady ? ({
      value: runtime.speed,
      options: speedOptions,
      onChange: handleSpeedChange,
    }) : false as const,
    [handleSpeedChange, runtime.speed, runtimeIdentityReady, showSpeed, speedOptions],
  )
  const permissionsFeature = React.useMemo(
    () => runtimeIdentityReady ? ({
      value: clampPermissionModeForRuntimeProvider(runtime.provider, runtime.permissionMode ?? 'default'),
      options: permissionOptionsForRuntimeProvider(runtime.provider),
      onChange: handlePermissionModeChange,
      openDirection: 'up' as const,
      // Keep the active approval policy visible in the composer toolbar.
      hideText: false,
      shortText: false,
    }) : false as const,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [handlePermissionModeChange, runtime.permissionMode, runtime.provider, runtimeCatalogsVersion, runtimeIdentityReady, activeLanguage],
  )

  return {
    providerConnectionStatus, gatedModelOptions, handleModelChange, modesFeature, modelsFeature,
    intelligenceFeature, speedFeature, permissionsFeature,
  }
}
