export const NATIVE_BROWSER_TABS_GET_SNAPSHOT_CHANNEL = 'browser-shell:native-browser-tabs:get-snapshot'
export const NATIVE_BROWSER_TABS_SET_ACTIVE_CHANNEL = 'browser-shell:native-browser-tabs:set-active'
export const NATIVE_BROWSER_TABS_SET_PINNED_CHANNEL = 'browser-shell:native-browser-tabs:set-pinned'
export const NATIVE_BROWSER_TABS_SET_MUTED_CHANNEL = 'browser-shell:native-browser-tabs:set-muted'
export const NATIVE_BROWSER_TABS_SET_HIGHLIGHTED_CHANNEL = 'browser-shell:native-browser-tabs:set-highlighted'
export const NATIVE_BROWSER_TABS_SET_FROZEN_CHANNEL = 'browser-shell:native-browser-tabs:set-frozen'
export const NATIVE_BROWSER_TABS_SET_AUTO_DISCARDABLE_CHANNEL = 'browser-shell:native-browser-tabs:set-auto-discardable'
export const NATIVE_BROWSER_TABS_MOVE_CHANNEL = 'browser-shell:native-browser-tabs:move'
export const NATIVE_BROWSER_TABS_CLOSE_CHANNEL = 'browser-shell:native-browser-tabs:close'
export const NATIVE_BROWSER_TABS_DUPLICATE_CHANNEL = 'browser-shell:native-browser-tabs:duplicate'
export const NATIVE_BROWSER_TABS_NAVIGATE_CHANNEL = 'browser-shell:native-browser-tabs:navigate'
export const NATIVE_BROWSER_TABS_RELOAD_CHANNEL = 'browser-shell:native-browser-tabs:reload'
export const NATIVE_BROWSER_TABS_GO_BACK_CHANNEL = 'browser-shell:native-browser-tabs:go-back'
export const NATIVE_BROWSER_TABS_GO_FORWARD_CHANNEL = 'browser-shell:native-browser-tabs:go-forward'
export const NATIVE_BROWSER_TABS_STOP_CHANNEL = 'browser-shell:native-browser-tabs:stop'
export const NATIVE_BROWSER_TABS_GROUP_CHANNEL = 'browser-shell:native-browser-tabs:group'
export const NATIVE_BROWSER_TABS_UNGROUP_CHANNEL = 'browser-shell:native-browser-tabs:ungroup'
export const NATIVE_BROWSER_TABS_UPDATE_GROUP_CHANNEL = 'browser-shell:native-browser-tabs:update-group'
export const NATIVE_BROWSER_TABS_MOVE_GROUP_CHANNEL = 'browser-shell:native-browser-tabs:move-group'
export const NATIVE_BROWSER_SESSION_GET_CHANNEL = 'browser-shell:native-browser-session:get'
export const NATIVE_BROWSER_SESSION_GET_WINDOW_CHANNEL = 'browser-shell:native-browser-session:get-window'
export const NATIVE_BROWSER_SESSION_GET_WINDOWS_CHANNEL = 'browser-shell:native-browser-session:get-windows'
export const NATIVE_BROWSER_SESSION_SET_WINDOW_CHANNEL = 'browser-shell:native-browser-session:set-window'
export const NATIVE_BROWSER_RECENTLY_CLOSED_GET_CHANNEL = 'browser-shell:native-browser-session:get-recently-closed'
export const NATIVE_BROWSER_SAVED_GROUPS_GET_CHANNEL = 'browser-shell:native-browser-session:get-saved-groups'
export const NATIVE_BROWSER_SAVED_GROUPS_SAVE_CHANNEL = 'browser-shell:native-browser-session:save-group'
export const NATIVE_BROWSER_SAVED_GROUPS_OPEN_CHANNEL = 'browser-shell:native-browser-session:open-saved-group'
export const NATIVE_BROWSER_SAVED_GROUPS_REMOVE_CHANNEL = 'browser-shell:native-browser-session:remove-saved-group'
export const NATIVE_BROWSER_CREDENTIALS_GET_SUGGESTIONS_CHANNEL = 'browser-shell:native-browser-credentials:get-suggestions'
export const NATIVE_BROWSER_CREDENTIALS_CHOOSE_CHANNEL = 'browser-shell:native-browser-credentials:choose'
export const NATIVE_BROWSER_CREDENTIALS_FILL_CHANNEL = 'browser-shell:native-browser-credentials:fill'

export type NativeBrowserTabSnapshot = {
  active: boolean
  audible: boolean
  autoDiscardable: boolean
  browserSurfaceHosted: boolean
  crashed: boolean
  discarded: boolean
  focused: boolean
  frozen: boolean
  groupId: number
  highlighted: boolean
  id: number
  index: number
  loading: boolean
  muted: boolean
  needsAttention: boolean
  openerTabId: number
  pinned: boolean
  selected: boolean
  title: string
  url: string
  webContentsId: number | null
  windowId: number
}

export type NativeBrowserTabGroupSnapshot = {
  collapsed: boolean
  color: string
  id: number
  shared: boolean
  tabIds: number[]
  title: string
  windowId: number
}

export type NativeBrowserTabsSnapshot = {
  groups: NativeBrowserTabGroupSnapshot[]
  surfaceTabs: NativeBrowserTabSnapshot[]
  tabs: NativeBrowserTabSnapshot[]
  windowId: number
}

export type NativeBrowserTabMutation = {
  tabId: number
}

export type NativeBrowserTabBooleanMutation = NativeBrowserTabMutation & {
  value: boolean
}

export type NativeBrowserTabMoveRequest = NativeBrowserTabMutation & {
  index: number
}

export type NativeBrowserTabNavigateRequest = NativeBrowserTabMutation & {
  url: string
}

export type NativeBrowserTabReloadRequest = NativeBrowserTabMutation & {
  bypassCache?: boolean
}

export type NativeBrowserGroupTabsRequest = {
  groupKey?: string
  tabIds: number[]
  title?: string
  collapsed?: boolean
  color?: string
}

export type NativeBrowserUngroupTabsRequest = {
  groupKey?: string
  tabIds?: number[]
}

export type NativeBrowserUpdateGroupRequest = {
  groupId?: number
  groupKey?: string
  title?: string
  collapsed?: boolean
  color?: string
}

export type NativeBrowserMoveGroupRequest = {
  groupId?: number
  groupKey?: string
  index: number
}

export type NativeBrowserSessionWindowRequest = {
  windowId?: string
}

export type NativeBrowserSetSessionWindowRequest = {
  window: unknown
}

export type NativeBrowserSavedGroupRequest = {
  id: string
}

export type NativeBrowserOpenSavedGroupRequest = NativeBrowserSavedGroupRequest & {
  windowId?: number
}

export type NativeBrowserCredentialSource = 'profile' | 'account' | 'system'

export type NativeBrowserCredentialSuggestion = {
  id: string
  kind: 'password'
  username: string
  displayName?: string
  site: string
  source?: NativeBrowserCredentialSource
  locked?: boolean
}

export type NativeBrowserCredentialSuggestionsRequest = {
  tabId: number
  reason?: 'login'
}

export type NativeBrowserCredentialSuggestionsResponse = {
  suggestions: NativeBrowserCredentialSuggestion[]
}

export type NativeBrowserCredentialChooseRequest = {
  tabId: number
  suggestionId: string
}

export type NativeBrowserCredentialChooseResponse = {
  credentialRef: string
  username: string
  reason?: string
}

export type NativeBrowserCredentialFillRequest = {
  tabId: number
  suggestionId?: string
  username?: string
  credentialRef?: string
  fieldHint?: 'username' | 'password'
  submit?: boolean
}

export type NativeBrowserCredentialFilledFieldKind = 'username' | 'password'

export type NativeBrowserCredentialFillResponse = {
  success: boolean
  reason?: string
  filledFields?: NativeBrowserCredentialFilledFieldKind[]
}
