import { flattenLeaves, type TabSlotView } from '@renderer/features/tabs/lib/tab-slots'
import type {
  NativeBrowserShellAddressBarPresentation,
  NativeBrowserShellExtensionAction,
  NativeBrowserShellSplitPaneToolbar,
} from '@shared/native-shell/contracts'

import {
  nativeSinglePaneTargetWebContentsId,
  type NativeSinglePanePresentation,
} from './native-single-pane-layout-store'

export interface NativeSplitPaneToolbarInput {
  activeTabId: number | null
  addressBarPresentation: NativeBrowserShellAddressBarPresentation
  addressBarPresentations?: ReadonlyMap<number, NativeBrowserShellAddressBarPresentation>
  focusedCellId: string | null
  nativeSplitControlEnabled: boolean
  presentation: NativeSinglePanePresentation
  readyTabIds?: ReadonlySet<number>
  tabSlots: readonly TabSlotView[]
  trailingOccupancies?: ReadonlyMap<number, NativeSplitPaneTrailingOccupancy>
}

export interface NativeSplitPaneTrailingOccupancy {
  bookmarksVisible: boolean
  bookmarkActionVisible: boolean
  bookmarkActionEnabled: boolean
  bookmarkActionBookmarked: boolean
  permissionPromptHost?: string | null
  permissionPromptId?: string | null
  permissionPromptKind?: string | null
  siteMenuVisible?: boolean
  siteActionEnabled?: boolean
  siteActionPrivateBrowsing?: boolean
  pwaInstallActionVisible?: boolean
  pwaInstallActionEnabled?: boolean
  pwaInstallAppName?: string | null
  extensionToolbarVisible?: boolean
  extensionActions?: readonly NativeBrowserShellExtensionAction[]
  extensionActionCount: number
  terminalActionVisible: boolean
  terminalActionEnabled?: boolean
  diffActionVisible: boolean
  diffActionEnabled?: boolean
  closeSplitVisible: boolean
}

function normalizedTrailingOccupancy(
  occupancy: NativeSplitPaneTrailingOccupancy | undefined,
): Required<NativeSplitPaneTrailingOccupancy> {
  const extensionActionCount = Number(occupancy?.extensionActionCount)
  return {
    bookmarksVisible: occupancy?.bookmarksVisible === true,
    bookmarkActionVisible: occupancy?.bookmarkActionVisible === true,
    bookmarkActionEnabled: occupancy?.bookmarkActionEnabled === true,
    bookmarkActionBookmarked: occupancy?.bookmarkActionBookmarked === true,
    permissionPromptHost: occupancy?.permissionPromptHost?.trim() || null,
    permissionPromptId: occupancy?.permissionPromptId?.trim() || null,
    permissionPromptKind: occupancy?.permissionPromptKind?.trim() || null,
    siteMenuVisible: occupancy?.siteMenuVisible === true,
    siteActionEnabled: occupancy?.siteActionEnabled === true,
    siteActionPrivateBrowsing: occupancy?.siteActionPrivateBrowsing === true,
    pwaInstallActionVisible: occupancy?.pwaInstallActionVisible === true,
    pwaInstallActionEnabled: occupancy?.pwaInstallActionEnabled === true,
    pwaInstallAppName: occupancy?.pwaInstallAppName?.trim().slice(0, 160) || null,
    extensionToolbarVisible: occupancy?.extensionToolbarVisible === true,
    extensionActions: [...(occupancy?.extensionActions ?? [])],
    extensionActionCount: Number.isFinite(extensionActionCount)
      ? Math.min(50, Math.max(0, Math.floor(extensionActionCount)))
      : 0,
    terminalActionVisible: occupancy?.terminalActionVisible === true,
    terminalActionEnabled: occupancy?.terminalActionEnabled === true,
    diffActionVisible: occupancy?.diffActionVisible === true,
    diffActionEnabled: occupancy?.diffActionEnabled === true,
    closeSplitVisible: occupancy?.closeSplitVisible === true,
  }
}

export interface NativeSplitPaneTarget {
  cellId: string
  tabId: number
}

function activeToolbarSlot(
  input: Pick<NativeSplitPaneToolbarInput, 'activeTabId' | 'tabSlots'>,
): TabSlotView | null {
  return (
    input.activeTabId === null
      ? null
      : input.tabSlots.find((slot) => slot.leaves.some((leaf) => leaf.tabId === input.activeTabId))
  ) ?? input.tabSlots.find((slot) => slot.active) ?? input.tabSlots[0] ?? null
}

export function nativeSplitPaneToolbarTargets(
  input: Pick<NativeSplitPaneToolbarInput, 'activeTabId' | 'tabSlots'>,
): NativeSplitPaneTarget[] {
  const activeSlot = activeToolbarSlot(input)
  const leaves = activeSlot ? flattenLeaves(activeSlot.root) : []
  return leaves.length < 2
    ? []
    : leaves.map((leaf) => ({ cellId: leaf.id, tabId: leaf.tabId }))
}

export function nativeFocusedSplitPaneTarget({
  activeTabId,
  tabSlots,
}: Pick<
  NativeSplitPaneToolbarInput,
  'activeTabId' | 'focusedCellId' | 'tabSlots'
>): NativeSplitPaneTarget | null {
  const activeSlot = activeToolbarSlot({ activeTabId, tabSlots })
  const leaves = activeSlot ? flattenLeaves(activeSlot.root) : []
  if (leaves.length < 2 || activeTabId === null) return null
  const focusedLeaf = leaves.find((leaf) => leaf.tabId === activeTabId)
  if (!focusedLeaf) return null
  return { cellId: focusedLeaf.id, tabId: focusedLeaf.tabId }
}

export function nativePaneToolbarTargetWebContentsId(
  input: Pick<
    NativeSplitPaneToolbarInput,
    'activeTabId' | 'focusedCellId' | 'tabSlots'
  >,
): number | null {
  return nativeSinglePaneTargetWebContentsId(input)
    ?? nativeFocusedSplitPaneTarget(input)?.tabId
    ?? null
}

function resolvedToolbar(
  input: NativeSplitPaneToolbarInput,
): Omit<NativeBrowserShellSplitPaneToolbar, 'presentationRevision'> | null {
  const target = nativeFocusedSplitPaneTarget(input)
  if (
    !target ||
    !input.presentation.ready ||
    input.addressBarPresentation.tabId !== target.tabId
  ) return null
  const trailingOccupancy = normalizedTrailingOccupancy(
    input.trailingOccupancies?.get(target.tabId),
  )

  return {
    ...target,
    bookmarksVisible: input.presentation.bookmarksVisible,
    viewportHostingEligible: true,
    addressBarPresentation: { ...input.addressBarPresentation },
    extensionToolbarVisible: input.presentation.extensionToolbarVisible,
    extensionActions: [...(input.presentation.extensionActions ?? [])],
    terminalActionVisible: input.presentation.terminalActionVisible,
    terminalActionEnabled: input.presentation.terminalActionEnabled,
    diffActionVisible: input.presentation.diffActionVisible,
    diffActionEnabled: input.presentation.diffActionEnabled,
    pwaInstallActionVisible: input.presentation.pwaInstallActionVisible,
    pwaInstallActionEnabled: input.presentation.pwaInstallActionEnabled,
    pwaInstallAppName: input.presentation.pwaInstallAppName?.trim() || null,
    // The sidebar acts on the focused pane, independently of visual pane order.
    bookmarkActionVisible: Boolean(input.presentation.bookmarkActionVisible),
    bookmarkActionEnabled: Boolean(input.presentation.bookmarkActionEnabled),
    bookmarkActionBookmarked: Boolean(input.presentation.bookmarkActionBookmarked),
    permissionPromptHost: input.presentation.permissionPromptHost?.trim() || null,
    permissionPromptId: input.presentation.permissionPromptId?.trim() || null,
    permissionPromptKind: input.presentation.permissionPromptKind?.trim() || null,
    siteMenuVisible: input.presentation.siteMenuVisible,
    siteActionEnabled: Boolean(input.presentation.siteActionEnabled),
    siteActionMenuOpen: Boolean(input.presentation.siteActionMenuOpen),
    siteActionPrivateBrowsing: Boolean(input.presentation.siteActionPrivateBrowsing),
    splitActionVisible: input.nativeSplitControlEnabled,
    splitActionEnabled: input.nativeSplitControlEnabled,
    closeSplitVisible: true,
    closeSplitEnabled: true,
    trailingExtensionActionCount: Math.max(
      input.presentation.extensionActions?.length ?? 0,
      trailingOccupancy.extensionActionCount,
    ),
    trailingTerminalActionVisible:
      input.presentation.terminalActionVisible || trailingOccupancy.terminalActionVisible,
    trailingDiffActionVisible:
      input.presentation.diffActionVisible || trailingOccupancy.diffActionVisible,
    trailingCloseSplitVisible: true,
  }
}

function presentationMatches(
  current: NativeBrowserShellSplitPaneToolbar | null,
  resolved: Omit<NativeBrowserShellSplitPaneToolbar, 'presentationRevision'> | null,
): boolean {
  if (!current || !resolved) return current === null && resolved === null
  const { presentationRevision: _, ...currentPresentation } = current
  return JSON.stringify(currentPresentation) === JSON.stringify(resolved)
}

function passiveToolbar(
  cellId: string,
  tabId: number,
  addressBarPresentation: NativeBrowserShellAddressBarPresentation,
  trailingOccupancy: NativeSplitPaneTrailingOccupancy,
  nativeSplitControlEnabled: boolean,
): Omit<NativeBrowserShellSplitPaneToolbar, 'presentationRevision'> {
  const occupancy = normalizedTrailingOccupancy(trailingOccupancy)
  return {
    cellId,
    tabId,
    bookmarksVisible: occupancy.bookmarksVisible,
    viewportHostingEligible: true,
    addressBarPresentation: { ...addressBarPresentation },
    extensionToolbarVisible: occupancy.extensionToolbarVisible,
    extensionActions: [...(occupancy.extensionActions ?? [])],
    terminalActionVisible: occupancy.terminalActionVisible,
    terminalActionEnabled: occupancy.terminalActionEnabled === true,
    diffActionVisible: occupancy.diffActionVisible,
    diffActionEnabled: occupancy.diffActionEnabled === true,
    pwaInstallActionVisible: occupancy.pwaInstallActionVisible,
    pwaInstallActionEnabled: occupancy.pwaInstallActionEnabled,
    pwaInstallAppName: occupancy.pwaInstallAppName,
    bookmarkActionVisible: occupancy.bookmarkActionVisible,
    bookmarkActionEnabled: occupancy.bookmarkActionEnabled,
    bookmarkActionBookmarked: occupancy.bookmarkActionBookmarked,
    permissionPromptHost: occupancy.permissionPromptHost,
    permissionPromptId: occupancy.permissionPromptId,
    permissionPromptKind: occupancy.permissionPromptKind,
    siteMenuVisible: occupancy.siteMenuVisible,
    siteActionEnabled: occupancy.siteActionEnabled || occupancy.permissionPromptId !== null,
    siteActionMenuOpen: false,
    siteActionPrivateBrowsing: occupancy.siteActionPrivateBrowsing,
    splitActionVisible: nativeSplitControlEnabled,
    splitActionEnabled: nativeSplitControlEnabled,
    closeSplitVisible: occupancy.closeSplitVisible,
    closeSplitEnabled: occupancy.closeSplitVisible,
    trailingExtensionActionCount: occupancy.extensionActionCount,
    trailingTerminalActionVisible: occupancy.terminalActionVisible,
    trailingDiffActionVisible: occupancy.diffActionVisible,
    trailingCloseSplitVisible: occupancy.closeSplitVisible,
  }
}

function resolvedToolbars(
  input: NativeSplitPaneToolbarInput,
): Array<Omit<NativeBrowserShellSplitPaneToolbar, 'presentationRevision'>> {
  const activeSlot = activeToolbarSlot(input)
  const leaves = activeSlot ? flattenLeaves(activeSlot.root) : []
  if (leaves.length < 2) return []
  const focusedTarget = nativeFocusedSplitPaneTarget(input)
  const focused = resolvedToolbar(input)
  return leaves.flatMap((leaf) => {
    if (focusedTarget?.cellId === leaf.id && focusedTarget.tabId === leaf.tabId) {
      return focused ? [focused] : []
    }
    const address = input.addressBarPresentations?.get(leaf.tabId)
    const trailingOccupancy = input.trailingOccupancies?.get(leaf.tabId)
    if (
      !address ||
      address.tabId !== leaf.tabId ||
      !trailingOccupancy ||
      input.readyTabIds?.has(leaf.tabId) !== true
    ) return []
    return [passiveToolbar(
      leaf.id,
      leaf.tabId,
      address,
      trailingOccupancy,
      input.nativeSplitControlEnabled,
    )]
  })
}

function toolbarsMatch(
  current: readonly NativeBrowserShellSplitPaneToolbar[],
  resolved: readonly Omit<NativeBrowserShellSplitPaneToolbar, 'presentationRevision'>[],
): boolean {
  if (current.length !== resolved.length) return false
  return current.every((toolbar, index) => {
    const { presentationRevision: _, ...presentation } = toolbar
    return JSON.stringify(presentation) === JSON.stringify(resolved[index])
  })
}

export class NativeSplitPaneToolbarStore {
  private presentationRevision = 0
  private snapshot: NativeBrowserShellSplitPaneToolbar | null = null
  private paneSnapshots: NativeBrowserShellSplitPaneToolbar[] = []
  private readonly listeners = new Set<() => void>()

  readonly getSnapshot = (): NativeBrowserShellSplitPaneToolbar | null => this.snapshot
  readonly getPaneSnapshots = (): readonly NativeBrowserShellSplitPaneToolbar[] => this.paneSnapshots

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  update(input: NativeSplitPaneToolbarInput): boolean {
    const resolved = resolvedToolbars(input)
    const focused = resolvedToolbar(input)
    if (toolbarsMatch(this.paneSnapshots, resolved) && presentationMatches(this.snapshot, focused)) {
      return false
    }
    this.presentationRevision += 1
    this.paneSnapshots = resolved.map((toolbar) => ({
      presentationRevision: this.presentationRevision,
      ...toolbar,
    }))
    this.snapshot = this.paneSnapshots.find((toolbar) => (
      toolbar.cellId === focused?.cellId && toolbar.tabId === focused.tabId
    )) ?? null
    for (const listener of this.listeners) listener()
    return true
  }
}

export const nativeSplitPaneToolbarStore = new NativeSplitPaneToolbarStore()
