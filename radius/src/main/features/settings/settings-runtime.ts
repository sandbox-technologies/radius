import { createSettingsRuntime } from './settings-runtime-core'

export const {
  configureProfileSettingsActions,
  connectAgentHarnessFromChat,
  setSpaceProfileFromMenu,
  openSettingsWindow,
  refreshSettingsWindow,
  refreshSyncSettingsWindow,
  refreshSettingsPreferences,
  updateNativeSettingsAppearance,
  shutdownSettingsRouter,
} = createSettingsRuntime(
  () => import('./settings-router'),
  (error) => console.error('[settings-runtime] Settings operation failed', error),
)
