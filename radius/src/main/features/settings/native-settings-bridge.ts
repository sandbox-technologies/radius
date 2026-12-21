import { parseSpaceLook, type SpaceLook } from '@shared/profiles/space-look'
import { parseSpaceIcon } from '@shared/profiles/spaces'
import type {
  NativeSettingsAction,
  NativeSettingsActionReply,
  NativeSettingsSnapshot,
} from '@shared/settings/contracts'
import type { AppearanceSnapshot } from '@shared/appearance/contracts'
import { loadNativeModule, parseNativeAction } from '@main/lib/native/load-native-module'
import { CHROME_ACCESS_OUTCOMES, type ChromeAccessOutcome } from '@shared/observability/browser-import-flow-telemetry'

type NativeBridgeModule = {
  showSpaceIconEditor?: (handle: Buffer, json: string, onAction: (json: string) => void) => boolean
  closeSpaceIconEditor?: () => boolean
  showSpaceThemeEditor?: (handle: Buffer, json: string, onAction: (json: string) => void) => boolean
  closeSpaceThemeEditor?: () => boolean
  showSettingsWindow: (
    snapshotJson: string,
    callbacks?: { onAction?: (actionJson: string) => string | void; onClose?: () => void },
  ) => boolean
  updateSettingsWindow: (snapshotJson: string) => boolean
  updateSettingsAppearance: (appearanceJson: string) => boolean
  focusSettingsWindow: () => boolean
  closeSettingsWindow: () => boolean
  showProfileMenu: (
    dataJson: string,
  ) => { action: string | null; profileId: string | null }
  showExtensionActionsMenu: (
    dataJson: string,
  ) => { action: string | null; extensionId: string | null }
  showSiteMenu: (dataJson: string) => { action: string | null }
  showCertificatePanel: (certificateChainDer: Buffer[]) => boolean
  showDeviceCodeDialog: (code: string, url: string) => boolean
  showBrowserImportDialog: (
    dataJson: string,
    onChromeAccessEvent?: (outcome: string, elapsedMs: number) => void,
  ) => {
    confirmed: boolean
    rediscover?: boolean
    chromeAccessGranted?: boolean
    importPasswords: boolean
    selectedBrowsers?: string[]
    selectedProfileIds?: string[]
    safariArchivePath?: string
  }
  showBrowserImportProgress: (dataJson: string) => boolean
  requestChromeImportAccess?: (defaultPath: string) => boolean
  restoreChromeImportAccess?: () => boolean
  showBrowserImportOverwriteConfirmation?: (dataJson: string) => boolean
  closeBrowserImportDialog: () => boolean
  cancelBrowserImportDialog?: (ownerId: string) => Promise<boolean>
  showBrowserImportPrompt?: (dataJson: string) => { response: number }
}

export type BrowserImportDialogProfile = {
  id: string
  name: string
  detail?: string
  colorHex?: string
  look?: import('@shared/profiles/space-look').SpaceLook
  icon?: string
  previewItems?: {
    url?: string
    title?: string
    domain?: string
    faviconDataUrl?: string
    pinned?: boolean
  }[]
  folderNames?: string[]
}

export type BrowserImportDialogItem = {
  id: string
  label: string
  symbolName?: string
  requiresPasswordImport?: boolean
}

export type BrowserImportDialogCard = {
  browser: string
  browserName: string
  profileCount: number
  profileNames: string[]
  profiles?: BrowserImportDialogProfile[]
  importItems?: BrowserImportDialogItem[]
  iconImagePath?: string
  iconSize?: number
  colorHex?: number
}

export type BrowserImportDialogPresentationMode = 'standalone'

export type ProfileMenuData = {
  profiles: { id: string; name: string; isActive: boolean; colorHex?: string }[]
  screenX: number
  screenY: number
}

export type ProfileMenuResult = {
  action: string | null
  profileId: string | null
}

export type ExtensionActionsMenuAction = 'execute' | 'pin' | 'unpin'

export type ExtensionActionsMenuData = {
  kind?: 'actions' | 'pinning'
  actions: {
    extensionId: string
    extensionName: string
    title: string
    enabled: boolean
    pinned: boolean
  }[]
  screenX: number
  screenY: number
}

export type ExtensionActionsMenuResult = {
  action: ExtensionActionsMenuAction | null
  extensionId: string | null
}

export type SiteMenuAction =
  | 'share'
  | 'copy-link'
  | 'toggle-ads'
  | 'toggle-auto-pip'
  | 'clear-cache'
  | 'clear-cookies'
  | 'open-advanced-settings'
  | 'open-threat-protection-settings'
  | 'prune-expired-threat-rules'
  | 'show-certificate'

export type SiteMenuData = {
  url: string
  host: string
  secure: boolean
  adsBlocked: boolean
  autoPip: boolean
  threatProtection?: {
    enabled: boolean
    threatRuleCount: number
    allowRuleCount: number
    lookalikeTargetCount: number
    visitedLookalikeTargetCount: number
  }
  screenX: number
  screenY: number
}

export type SiteMenuResult = {
  action: SiteMenuAction | null
}

export type SpaceThemeEditorAction = { type: 'preview' | 'commit'; look: SpaceLook | null }

export type MacNativeSettingsBridge = {
  showSpaceIconEditor: (handle: Buffer, icon: string, onChoose: (icon: string) => void) => boolean
  closeSpaceIconEditor: () => boolean
  showSpaceThemeEditor: (handle: Buffer, look: SpaceLook, onAction: (action: SpaceThemeEditorAction) => void) => boolean
  closeSpaceThemeEditor: () => boolean
  showWindow: (
    snapshot: NativeSettingsSnapshot,
    callbacks?: { onAction?: (action: NativeSettingsAction) => NativeSettingsActionReply | void; onClose?: () => void },
  ) => boolean
  updateWindow: (snapshot: NativeSettingsSnapshot) => boolean
  updateAppearance: (appearance: AppearanceSnapshot) => boolean
  focusWindow: () => boolean
  closeWindow: () => boolean
  isAvailable: () => boolean
  showProfileMenu: (data: ProfileMenuData) => ProfileMenuResult
  showExtensionActionsMenu: (data: ExtensionActionsMenuData) => ExtensionActionsMenuResult
  showSiteMenu: (data: SiteMenuData) => SiteMenuResult
  showCertificatePanel: (certificateChainDer: Buffer[]) => boolean
  showDeviceCodeDialog: (code: string, url: string) => boolean
  showBrowserImportDialog: (data: {
    /** Opaque run identity for optional cancellation; never a profile ID. */
    importOwnerId?: string
    profileCount?: number
    browserCount?: number
    browserCards?: BrowserImportDialogCard[]
    chromeProfileCount?: number
    passwordPromptCount: number
    chromeLogoImagePath?: string
    passwordPromptImagePath: string
    safariExportImagePath?: string
    targetAppName?: string
    presentationMode?: BrowserImportDialogPresentationMode
    warnings?: string[]
    chromeAccessRequired?: boolean
    resumeChromeImport?: boolean
    safariArchivePath?: string
  }, onChromeAccessEvent?: (outcome: ChromeAccessOutcome, elapsedMs: number) => void) => {
    confirmed: boolean
    rediscover?: boolean
    chromeAccessGranted?: boolean
    importPasswords: boolean
    selectedBrowsers?: string[]
    selectedProfileIds?: string[]
    safariArchivePath?: string
  }
  showBrowserImportProgress: (data: {
    /** Keep the Keychain explanation visible until authorization has resolved. */
    stage?: 'keychain' | 'transfer'
    includeSecrets?: boolean
    importItemIds?: string[]
    importItems?: BrowserImportDialogItem[]
  }) => boolean
  requestChromeImportAccess: (defaultPath: string) => boolean
  restoreChromeImportAccess: () => boolean
  showBrowserImportOverwriteConfirmation: (data: {
    profileNames: string[]
    targetAppName?: string
  }) => boolean
  closeBrowserImportDialog: () => boolean
  cancelBrowserImportDialog: (ownerId: string) => Promise<boolean>
  showBrowserImportPrompt: (data: { importOwnerId: string; message: string; detail: string; buttons: string[]; cancelId: number }) => { response: number }
}

const NOOP_ACTION: NativeSettingsAction = { type: 'noop', reason: 'invalid-native-action' }

function logNativeSettingsApiKeyAction(action: NativeSettingsAction): void {
  if (action.type === 'save-agent-api-key') {
    console.info('[native-settings-bridge:api-key] received native action', {
      type: action.type,
      agent: action.agent,
      hasApiKey: action.apiKey.trim().length > 0,
    })
    return
  }
  if (action.type !== 'submit-harness-settings') return
  const apiKey = typeof action.values?.apiKey === 'string'
    ? action.values.apiKey
    : typeof action.apiKey === 'string'
      ? action.apiKey
      : undefined
  console.info('[native-settings-bridge:api-key] received native action', {
    type: action.type,
    provider: action.provider,
    harnessId: action.harnessId,
    setupLaneId: action.setupLaneId,
    hasValues: Boolean(action.values),
    hasApiKey: typeof apiKey === 'string' && apiKey.trim().length > 0,
  })
}

function load(): NativeBridgeModule | null {
  return loadNativeModule<NativeBridgeModule>('macos-settings', 'macos_settings_bridge.node')
}

export function createMacNativeSettingsBridge(): MacNativeSettingsBridge {
  return {
    showSpaceIconEditor(handle, icon, onChoose) {
      return load()?.showSpaceIconEditor?.(handle, JSON.stringify({ icon }), json => {
        try {
          const parsed = parseSpaceIcon(JSON.parse(json)?.icon)
          if (parsed !== null) onChoose(parsed)
        } catch { /* Ignore malformed native payloads. */ }
      }) ?? false
    },
    closeSpaceIconEditor() { return load()?.closeSpaceIconEditor?.() ?? false },
    showSpaceThemeEditor(handle, look, onAction) {
      return load()?.showSpaceThemeEditor?.(handle, JSON.stringify({ look }), json => {
        try {
          const action = JSON.parse(json) as { type?: unknown; look?: unknown }
          if (action.type !== 'preview' && action.type !== 'commit') return
          const parsed = parseSpaceLook(action.look)
          if (parsed || (action.type === 'preview' && action.look === null)) onAction({ type: action.type, look: parsed })
        } catch { /* Ignore malformed native payloads. */ }
      }) ?? false
    },
    closeSpaceThemeEditor() { return load()?.closeSpaceThemeEditor?.() ?? false },
    showWindow(snapshot, callbacks) {
      const mod = load()
      if (!mod) return false

      return mod.showSettingsWindow(JSON.stringify(snapshot), {
        onAction: callbacks?.onAction
          ? (actionJson) => {
              const action = parseNativeAction(actionJson, NOOP_ACTION)
              logNativeSettingsApiKeyAction(action)
              const reply = callbacks.onAction?.(action)
              return reply ? JSON.stringify(reply) : undefined
            }
          : undefined,
        onClose: callbacks?.onClose,
      })
    },
    updateWindow(snapshot) {
      const mod = load()
      if (!mod) return false
      return mod.updateSettingsWindow(JSON.stringify(snapshot))
    },
    updateAppearance(appearance) {
      const mod = load()
      if (!mod) return false
      return mod.updateSettingsAppearance(JSON.stringify(appearance))
    },
    focusWindow() {
      return load()?.focusSettingsWindow() ?? false
    },
    closeWindow() {
      return load()?.closeSettingsWindow() ?? false
    },
    isAvailable() {
      return load() !== null
    },
    showProfileMenu(data) {
      const mod = load()
      if (!mod) return { action: null, profileId: null }
      return mod.showProfileMenu(JSON.stringify(data))
    },
    showExtensionActionsMenu(data) {
      const mod = load()
      if (!mod || typeof mod.showExtensionActionsMenu !== 'function') {
        return { action: null, extensionId: null }
      }
      const raw = mod.showExtensionActionsMenu(JSON.stringify(data))
      const action = raw?.action ?? null
      const extensionId = typeof raw?.extensionId === 'string' && raw.extensionId
        ? raw.extensionId
        : null
      const allowed: ExtensionActionsMenuAction[] = ['execute', 'pin', 'unpin']
      const safeAction = allowed.includes(action as ExtensionActionsMenuAction)
        ? (action as ExtensionActionsMenuAction)
        : null
      return {
        action: safeAction,
        extensionId: safeAction ? extensionId : null,
      }
    },
    showSiteMenu(data) {
      const mod = load()
      if (!mod) return { action: null }
      const raw = mod.showSiteMenu(JSON.stringify(data))
      const action = raw?.action ?? null
      const allowed: SiteMenuAction[] = [
        'share',
        'copy-link',
        'toggle-ads',
        'toggle-auto-pip',
        'clear-cache',
        'clear-cookies',
        'open-advanced-settings',
        'open-threat-protection-settings',
        'prune-expired-threat-rules',
        'show-certificate',
      ]
      const safeAction = allowed.includes(action as SiteMenuAction)
        ? (action as SiteMenuAction)
        : null
      return { action: safeAction }
    },
    showCertificatePanel(certificateChainDer) {
      const mod = load()
      if (!mod) return false
      return mod.showCertificatePanel(certificateChainDer)
    },
    showDeviceCodeDialog(code, url) {
      const mod = load()
      if (!mod) return false
      return mod.showDeviceCodeDialog(code, url)
    },
    showBrowserImportDialog(data, onChromeAccessEvent) {
      const mod = load()
      if (!mod) {
        return { confirmed: false, importPasswords: false }
      }
      return mod.showBrowserImportDialog(JSON.stringify(data), (outcome, elapsedMs) => {
        if (!(CHROME_ACCESS_OUTCOMES as readonly string[]).includes(outcome)) return
        try {
          onChromeAccessEvent?.(outcome as ChromeAccessOutcome, Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0)
        } catch { /* Diagnostics must not unwind the native modal loop. */ }
      })
    },
    requestChromeImportAccess(defaultPath) {
      const mod = load()
      if (!mod || typeof mod.requestChromeImportAccess !== 'function') return false
      return mod.requestChromeImportAccess(defaultPath)
    },
    restoreChromeImportAccess() {
      const mod = load()
      if (!mod || typeof mod.restoreChromeImportAccess !== 'function') return false
      return mod.restoreChromeImportAccess()
    },
    showBrowserImportProgress(data) {
      const mod = load()
      if (!mod) return false
      return mod.showBrowserImportProgress(JSON.stringify(data))
    },
    showBrowserImportOverwriteConfirmation(data) {
      const mod = load()
      if (!mod || typeof mod.showBrowserImportOverwriteConfirmation !== 'function') return false
      return mod.showBrowserImportOverwriteConfirmation(JSON.stringify(data))
    },
    closeBrowserImportDialog() {
      const mod = load()
      if (!mod) return false
      return mod.closeBrowserImportDialog()
    },
    cancelBrowserImportDialog(ownerId) {
      const mod = load()
      if (!mod || typeof mod.cancelBrowserImportDialog !== 'function') {
        return Promise.reject(new Error('The native browser import cancellation API is unavailable.'))
      }
      return mod.cancelBrowserImportDialog(ownerId)
    },
    showBrowserImportPrompt(data) {
      const mod = load()
      if (!mod || typeof mod.showBrowserImportPrompt !== 'function') return { response: data.cancelId }
      return mod.showBrowserImportPrompt(JSON.stringify(data))
    },
  }
}
