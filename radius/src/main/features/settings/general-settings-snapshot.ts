import type { NativeSettingsInfoRowSnapshot } from '@shared/settings/types'
import type { BrowserShellUpdateState } from '@shared/updates/contracts'
import { WRECKING_BALL_UPDATE_CHANNEL } from '@shared/updates/channels'
import { generalSettingsUpdateRow, UPDATE_CHANNEL_ROW_ID, withUpdateChannelSelection } from '@shared/updates/native-update-presentation'
import type { NativeSettingsPreferences } from './settings-preferences-store'

const UPDATE_CHANNEL_DESCRIPTIONS: Record<string, string> = {
  stable: 'Recommended releases.',
  nightly: 'Install new builds before Stable.',
  [WRECKING_BALL_UPDATE_CHANNEL]: 'Experimental builds from the wrecking-ball branch. Expect breakage.',
}

export function buildGeneralSettingsRows(preferences: Pick<NativeSettingsPreferences,
  'keepMacAwake' | 'warnBeforeQuitting' | 'updateAutomatically' | 'spaceSwipeHaptics' | 'fitPdfsInSplitView' | 'animatePaneInsertion'>, updates: BrowserShellUpdateState, runtime: {
  downloads: { defaultDirectory: string; promptForDownload: boolean; defaultDirectoryPref?: { userModifiable?: boolean }; promptForDownloadPref?: { userModifiable?: boolean } }
  openAtLogin: boolean
  loginSupported: boolean
  updateChannels: Array<{ id: string; label: string }>
}): NativeSettingsInfoRowSnapshot[] {
  const toggle = (id: string, label: string, key: 'keepMacAwake' | 'warnBeforeQuitting' | 'updateAutomatically' | 'spaceSwipeHaptics' | 'fitPdfsInSplitView' | 'animatePaneInsertion', description?: string): NativeSettingsInfoRowSnapshot => ({
    id, label, kind: 'checkbox', description, checkboxValue: preferences[key],
    actionPayload: { type: 'update-preference', key, value: !preferences[key] },
  })
  return [
    generalSettingsUpdateRow(updates),
    // 100 pt per segment fits "Wrecking Ball" and leaves the caption more room than native auto-sizing.
    withUpdateChannelSelection({ id: UPDATE_CHANNEL_ROW_ID, label: 'Update channel', segmentControlWidth: runtime.updateChannels.length * 100,
      segmentOptions: runtime.updateChannels.map(({ id, label }) => ({ id, label, description: UPDATE_CHANNEL_DESCRIPTIONS[id],
        actionPayload: { type: 'set-update-channel', channel: id } })) }, updates),
    { ...toggle('update-automatically', 'Update automatically', 'updateAutomatically', 'Restart Radius to install updates while your Mac is idle.'), enabled: updates.updateChecksEnabled },
    { id: 'general-startup', label: '', kind: 'section-header' },
    { id: 'open-at-login', label: 'Open at Login', kind: 'checkbox', checkboxValue: runtime.openAtLogin,
      enabled: runtime.loginSupported, description: runtime.loginSupported ? undefined : 'Available in the installed macOS app.',
      actionPayload: { type: 'update-preference', key: 'openAtLogin', value: !runtime.openAtLogin } },
    toggle('keep-mac-awake', 'Keep Mac Awake', 'keepMacAwake', 'While plugged in, so tasks keep running.'),
    toggle('warn-before-quitting', 'Warn Before Quitting', 'warnBeforeQuitting'),
    toggle('space-swipe-haptics', 'Space Swipe Haptics', 'spaceSwipeHaptics', 'Feel a subtle tick when swiping between spaces.'),
    toggle('animate-pane-insertion', 'Animate new split panes', 'animatePaneInsertion', 'Make room for new panes with a brief scale and fade. Respects Reduce Motion.'),
    toggle('fit-pdfs-in-split-view', 'Fit PDFs to split pane width', 'fitPdfsInSplitView', 'Keep the full page width visible when tabs are split. Restore the previous zoom when unsplit.'),
    { id: 'general-downloads', label: '', kind: 'section-header' },
    { id: 'default-download-directory', label: 'Save downloads to', description: runtime.downloads.defaultDirectory,
      buttonLabel: 'Change…', buttonEnabled: runtime.downloads.defaultDirectoryPref?.userModifiable !== false,
      actionPayload: { type: 'choose-default-download-directory' } },
    { id: 'ask-download-location', label: 'Ask where to save each file', kind: 'checkbox', checkboxValue: runtime.downloads.promptForDownload,
      enabled: runtime.downloads.promptForDownloadPref?.userModifiable !== false,
      actionPayload: { type: 'set-ask-download-location', value: !runtime.downloads.promptForDownload } },
    { id: 'finder-file-uploads', label: 'Choose files to upload in Finder', kind: 'checkbox', checkboxValue: true,
      enabled: false, description: 'Radius currently uses the macOS file picker for all uploads.' },
  ]
}
