import { flattenLeaves, type TabSlotView } from '@renderer/features/tabs/lib/tab-slots'
import type {
  NativeBrowserShellExtensionAction,
  NativeBrowserShellPaneToolbarLayout,
  NativeBrowserShellSinglePaneLayout,
} from '@shared/native-shell/contracts'

export type NativeSinglePanePresentation = {
  ready: boolean
  bookmarksVisible: boolean
  extensionToolbarVisible: boolean
  extensionActions?: readonly NativeBrowserShellExtensionAction[]
  terminalActionVisible: boolean
  terminalActionEnabled: boolean
  diffActionVisible: boolean
  diffActionEnabled: boolean
  pwaInstallActionVisible: boolean
  pwaInstallActionEnabled: boolean
  pwaInstallAppName: string | null
  bookmarkActionVisible?: boolean
  bookmarkActionEnabled?: boolean
  bookmarkActionBookmarked?: boolean
  permissionPromptHost?: string | null
  permissionPromptId?: string | null
  permissionPromptKind?: string | null
  siteMenuVisible: boolean
  siteActionEnabled?: boolean
  siteActionMenuOpen?: boolean
  siteActionPrivateBrowsing?: boolean
}

export interface NativeSinglePaneLayoutInputOptions {
  activeTabId: number | null
  presentation: NativeSinglePanePresentation
  tabSlots: readonly TabSlotView[]
}

export type NativeSinglePaneLayoutStoreInput = NativeSinglePaneLayoutInputOptions

function activeToolbarSlot(
  input: Pick<NativeSinglePaneLayoutInputOptions, 'activeTabId' | 'tabSlots'>,
): TabSlotView | null {
  return (
    input.activeTabId === null
      ? null
      : input.tabSlots.find((slot) => slot.leaves.some((leaf) => leaf.tabId === input.activeTabId))
  ) ?? input.tabSlots.find((slot) => slot.active) ?? input.tabSlots[0] ?? null
}

export function nativeSinglePaneTargetWebContentsId(
  input: Pick<NativeSinglePaneLayoutInputOptions, 'activeTabId' | 'tabSlots'>,
): number | null {
  const activeSlot = activeToolbarSlot(input)
  const leaves = activeSlot ? flattenLeaves(activeSlot.root) : []
  return leaves.length === 1 ? leaves[0]?.tabId ?? null : null
}

function resolveNativePaneToolbarLayout(
  targetWebContentsId: number | null,
  presentation: NativeSinglePanePresentation,
): Omit<NativeBrowserShellPaneToolbarLayout, 'layoutRevision'> {
  const enabled = presentation.ready && targetWebContentsId !== null
  return {
    enabled,
    targetWebContentsId: enabled ? targetWebContentsId : null,
    bookmarksVisible: presentation.bookmarksVisible,
    extensionToolbarVisible: presentation.extensionToolbarVisible,
    extensionActions: [...(presentation.extensionActions ?? [])],
    terminalActionVisible: presentation.terminalActionVisible,
    terminalActionEnabled: Boolean(presentation.terminalActionEnabled),
    diffActionVisible: presentation.diffActionVisible,
    diffActionEnabled: Boolean(presentation.diffActionEnabled),
    pwaInstallActionVisible: Boolean(presentation.pwaInstallActionVisible),
    pwaInstallActionEnabled: Boolean(presentation.pwaInstallActionEnabled),
    pwaInstallAppName: presentation.pwaInstallAppName?.trim() || null,
    bookmarkActionVisible: Boolean(presentation.bookmarkActionVisible),
    bookmarkActionEnabled: Boolean(presentation.bookmarkActionEnabled),
    bookmarkActionBookmarked: Boolean(presentation.bookmarkActionBookmarked),
    permissionPromptHost: presentation.permissionPromptHost?.trim() || null,
    permissionPromptId: presentation.permissionPromptId?.trim() || null,
    permissionPromptKind: presentation.permissionPromptKind?.trim() || null,
    siteMenuVisible: presentation.siteMenuVisible,
    siteActionEnabled: Boolean(presentation.siteActionEnabled),
    siteActionMenuOpen: Boolean(presentation.siteActionMenuOpen),
    siteActionPrivateBrowsing: Boolean(presentation.siteActionPrivateBrowsing),
  }
}

export function resolveNativeSinglePaneLayoutInput({
  activeTabId,
  presentation,
  tabSlots,
}: NativeSinglePaneLayoutInputOptions): Omit<NativeBrowserShellSinglePaneLayout, 'layoutRevision'> {
  const targetWebContentsId = nativeSinglePaneTargetWebContentsId({ activeTabId, tabSlots })
  return resolveNativePaneToolbarLayout(targetWebContentsId, presentation)
}

function layoutsEqual(
  left: NativeBrowserShellPaneToolbarLayout,
  right: NativeBrowserShellPaneToolbarLayout,
): boolean {
  return left.enabled === right.enabled &&
    left.targetWebContentsId === right.targetWebContentsId &&
    left.bookmarksVisible === right.bookmarksVisible &&
    left.extensionToolbarVisible === right.extensionToolbarVisible &&
    JSON.stringify(left.extensionActions) === JSON.stringify(right.extensionActions) &&
    left.terminalActionVisible === right.terminalActionVisible &&
    left.terminalActionEnabled === right.terminalActionEnabled &&
    left.diffActionVisible === right.diffActionVisible &&
    left.diffActionEnabled === right.diffActionEnabled &&
    left.pwaInstallActionVisible === right.pwaInstallActionVisible &&
    left.pwaInstallActionEnabled === right.pwaInstallActionEnabled &&
    left.pwaInstallAppName === right.pwaInstallAppName &&
    left.bookmarkActionVisible === right.bookmarkActionVisible &&
    left.bookmarkActionEnabled === right.bookmarkActionEnabled &&
    left.bookmarkActionBookmarked === right.bookmarkActionBookmarked &&
    left.permissionPromptHost === right.permissionPromptHost &&
    left.permissionPromptId === right.permissionPromptId &&
    left.permissionPromptKind === right.permissionPromptKind &&
    left.siteMenuVisible === right.siteMenuVisible &&
    left.siteActionEnabled === right.siteActionEnabled &&
    left.siteActionMenuOpen === right.siteActionMenuOpen &&
    left.siteActionPrivateBrowsing === right.siteActionPrivateBrowsing
}

export const EMPTY_NATIVE_PANE_TOOLBAR_LAYOUT: NativeBrowserShellPaneToolbarLayout = {
  layoutRevision: 0,
  enabled: false,
  targetWebContentsId: null,
  bookmarksVisible: false,
  extensionToolbarVisible: false,
  extensionActions: [],
  terminalActionVisible: false,
  terminalActionEnabled: false,
  diffActionVisible: false,
  diffActionEnabled: false,
  pwaInstallActionVisible: false,
  pwaInstallActionEnabled: false,
  pwaInstallAppName: null,
  bookmarkActionVisible: false,
  bookmarkActionEnabled: false,
  bookmarkActionBookmarked: false,
  permissionPromptHost: null,
  permissionPromptId: null,
  permissionPromptKind: null,
  siteMenuVisible: false,
  siteActionEnabled: false,
  siteActionMenuOpen: false,
  siteActionPrivateBrowsing: false,
}

class NativePaneToolbarLayoutStore<Input> {
  private snapshot = EMPTY_NATIVE_PANE_TOOLBAR_LAYOUT
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly resolve: (
      input: Input,
    ) => Omit<NativeBrowserShellPaneToolbarLayout, 'layoutRevision'>,
  ) {}

  readonly getSnapshot = (): NativeBrowserShellPaneToolbarLayout => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  update(input: Input): boolean {
    const resolved = this.resolve(input)
    const next = {
      layoutRevision: this.snapshot.layoutRevision,
      ...resolved,
    }
    if (layoutsEqual(this.snapshot, next)) return false
    this.snapshot = {
      ...next,
      layoutRevision: this.snapshot.layoutRevision + 1,
    }
    for (const listener of this.listeners) listener()
    return true
  }
}

/**
 * Owns the revisioned semantic input for AppKit's single-pane browser
 * geometry. It deliberately has no DOM host: layout eligibility and toolbar
 * occupancy are published by their product-state owners, while AppKit owns all
 * coordinate and sizing decisions.
 */
export class NativeSinglePaneLayoutStore extends NativePaneToolbarLayoutStore<
  NativeSinglePaneLayoutStoreInput
> {
  constructor() {
    super(resolveNativeSinglePaneLayoutInput)
  }
}

export const nativeSinglePaneLayoutStore = new NativeSinglePaneLayoutStore()
