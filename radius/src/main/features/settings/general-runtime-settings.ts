import { onAppQuit } from '../../browser-runtime/window-lifetime'
import { app, powerMonitor, powerSaveBlocker } from 'electron'
import { getNativeSettingsPreferences, getNativeSettingsPreferenceOverrides, type NativeSettingsPreferences } from './settings-preferences-store'
import { KeepAwakePreference } from './general-runtime-policy'
import { initializePdfSplitView } from '../pdf/pdf-split-view'
const awake = new KeepAwakePreference({
  start: () => powerSaveBlocker.start('prevent-app-suspension'),
  stop: id => powerSaveBlocker.stop(id),
  onBattery: () => powerMonitor.isOnBatteryPower(),
})
let installed = false
export function applyGeneralRuntimeSettings(updates: Partial<NativeSettingsPreferences>): void {
  if (!app.isReady()) return
  if ('openAtLogin' in updates && app.isPackaged && process.platform === 'darwin') {
    app.setLoginItemSettings({ openAtLogin: updates.openAtLogin === true })
  }
  awake.apply(getNativeSettingsPreferences().keepMacAwake)
  initializePdfSplitView(getNativeSettingsPreferences().fitPdfsInSplitView)
}
export function initializeGeneralRuntimeSettings(): void {
  if (installed) return
  installed = true
  applyGeneralRuntimeSettings(getNativeSettingsPreferenceOverrides())
  powerMonitor.on('on-ac', () => awake.apply(getNativeSettingsPreferences().keepMacAwake))
  powerMonitor.on('on-battery', () => awake.apply(getNativeSettingsPreferences().keepMacAwake))
  onAppQuit(app, () => awake.apply(false))
}
