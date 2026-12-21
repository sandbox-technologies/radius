export type NativeBrowserShellPreference = 'auto' | 'native' | 'react'

export type NativeBrowserShellModeReason =
  | 'default-native'
  | 'forced-native'
  | 'forced-react'
  | 'react-fallback-disabled'
  | 'runtime-unavailable'
  | 'standalone-window'
  | 'unsupported-platform'

export interface NativeBrowserShellModeResolution {
  mode: 'native' | 'react'
  preference: NativeBrowserShellPreference
  reason: NativeBrowserShellModeReason
}

export interface ResolveNativeBrowserShellModeOptions {
  allowLegacyReactFallback?: boolean
  isStandaloneWindow: boolean
  pagePopupWindow?: boolean
  platform: string
  runtimeUnavailableReason?: string | null
  value?: unknown
}

export interface RendererNativeBrowserShellModeConfiguration {
  allowLegacyReactFallback?: boolean
  isStandaloneWindow: boolean
  pagePopupWindow?: boolean
  nativeShellPreference?: unknown
  nativeSplitControlPreference?: unknown
  platform: string
}

export interface RendererNativeBrowserShellModeSnapshot
  extends NativeBrowserShellModeResolution {
  nativeSplitControlEnabled: boolean
  nativePaneHeaders: boolean
  revision: number
}

export function normalizeNativeBrowserShellPreference(
  value: unknown,
): NativeBrowserShellPreference {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (normalized === '1' || normalized === 'true' || normalized === 'native' || normalized === 'on') {
    return 'native'
  }
  if (
    normalized === '0'
    || normalized === 'false'
    || normalized === 'react'
    || normalized === 'legacy'
    || normalized === 'off'
  ) {
    return 'react'
  }
  return 'auto'
}

export function resolveNativeSplitControlEnabled(
  nativeShellActive: boolean,
  value: unknown,
): boolean {
  if (!nativeShellActive) return false
  if (typeof value !== 'string') return true
  const normalized = value.trim().toLowerCase()
  return normalized !== '0'
    && normalized !== 'false'
    && normalized !== 'off'
    && normalized !== 'react'
    && normalized !== 'legacy'
}

/**
 * AppKit is the default sidebar presentation on macOS. This resolver is kept
 * pure so release tests can prove every fallback without loading the native
 * addon or creating a browser window.
 */
export function resolveNativeBrowserShellMode({
  allowLegacyReactFallback = false,
  isStandaloneWindow,
  pagePopupWindow = false,
  platform,
  runtimeUnavailableReason,
  value,
}: ResolveNativeBrowserShellModeOptions): NativeBrowserShellModeResolution {
  const preference = normalizeNativeBrowserShellPreference(value)

  if (isStandaloneWindow && !pagePopupWindow) {
    return { mode: 'react', preference, reason: 'standalone-window' }
  }
  if (platform !== 'darwin') {
    return { mode: 'react', preference, reason: 'unsupported-platform' }
  }
  if (preference === 'react' && allowLegacyReactFallback) {
    return { mode: 'react', preference, reason: 'forced-react' }
  }
  if (runtimeUnavailableReason) {
    return { mode: 'react', preference, reason: 'runtime-unavailable' }
  }
  return {
    mode: 'native',
    preference,
    reason: preference === 'native'
      ? 'forced-native'
      : preference === 'react'
        ? 'react-fallback-disabled'
        : 'default-native',
  }
}

/**
 * Renderer-window owner of native-shell availability and fallback policy.
 * AppKit bootstrap observes this store directly; React only updates window-mode
 * inputs while the surrounding application shell remains renderer-owned.
 */
export class RendererNativeBrowserShellModeStore {
  private configuration: RendererNativeBrowserShellModeConfiguration = {
    isStandaloneWindow: false,
    platform: 'unknown',
  }
  private runtimeUnavailableReason: string | null = null
  private snapshot: RendererNativeBrowserShellModeSnapshot = {
    ...resolveNativeBrowserShellMode({
      isStandaloneWindow: false,
      platform: 'unknown',
    }),
    nativeSplitControlEnabled: false,
    nativePaneHeaders: false,
    revision: 0,
  }
  private readonly listeners = new Set<() => void>()

  readonly getSnapshot = (): RendererNativeBrowserShellModeSnapshot => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly reportUnavailable = (reason: string): boolean => {
    const normalized = reason.trim() || 'Native browser shell unavailable.'
    if (this.runtimeUnavailableReason === normalized) return false
    this.runtimeUnavailableReason = normalized
    return this.recompute()
  }

  configure(configuration: RendererNativeBrowserShellModeConfiguration): boolean {
    this.configuration = configuration
    return this.recompute()
  }

  private recompute(): boolean {
    const resolution = resolveNativeBrowserShellMode({
      allowLegacyReactFallback: this.configuration.allowLegacyReactFallback,
      isStandaloneWindow: this.configuration.isStandaloneWindow,
      pagePopupWindow: this.configuration.pagePopupWindow,
      platform: this.configuration.platform,
      runtimeUnavailableReason: this.runtimeUnavailableReason,
      value: this.configuration.nativeShellPreference,
    })
    const nativePaneHeaders = resolution.mode === 'native' && !this.configuration.pagePopupWindow
    const nativeSplitControlEnabled = resolveNativeSplitControlEnabled(
      nativePaneHeaders,
      this.configuration.nativeSplitControlPreference,
    )
    if (
      this.snapshot.mode === resolution.mode
      && this.snapshot.preference === resolution.preference
      && this.snapshot.reason === resolution.reason
      && this.snapshot.nativePaneHeaders === nativePaneHeaders
      && this.snapshot.nativeSplitControlEnabled === nativeSplitControlEnabled
    ) return false
    this.snapshot = {
      ...resolution,
      nativePaneHeaders,
      nativeSplitControlEnabled,
      revision: this.snapshot.revision + 1,
    }
    for (const listener of this.listeners) listener()
    return true
  }
}

export const rendererNativeBrowserShellModeStore =
  new RendererNativeBrowserShellModeStore()
