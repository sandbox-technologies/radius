import type { NativeWindowSession } from './native-window-session'
import {
  NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
  NATIVE_BROWSER_SHELL_SIDEBAR_MINIMUM_WIDTH,
  NATIVE_BROWSER_SHELL_SIDEBAR_WIDTH,
  type NativeBrowserShellAddressBarPresentation,
  type NativeBrowserShellIntent,
  type NativeBrowserShellState,
} from '@shared/native-shell/contracts'
import { EMPTY_NATIVE_PANE_TOOLBAR_LAYOUT } from '@renderer/features/native-shell/native-single-pane-layout-store'
import { flattenLeaves } from '@renderer/features/tabs/lib/tab-slots'
import type { NativeBrowserShellSessionController } from '@renderer/features/native-shell/native-browser-shell-session'
import type { NativeBrowserShellIntentDispatchOutcome } from '@renderer/features/native-shell/native-browser-shell-intents'

export interface AppKitWindowPresentation {
  shellId: string
  profileName: string
  accentColor: string
  dark: boolean
  privateWindow: boolean
  newTabOptions: BrowserShellElectronWebContentsCreateActiveTabOptions
}

/**
 * Core AppKit adapter. Browser state is only a projection of native snapshots;
 * optional Radius services are deliberately not imported by this boot path.
 * The window owns this adapter, not the React compatibility tree.
 */
export class AppKitWindowAdapter {
  private unsubscribe: (() => void) | null = null
  private snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot
  private revision = 0
  private sidebarWidth = NATIVE_BROWSER_SHELL_SIDEBAR_WIDTH
  private sidebarCollapsed = false
  private active = false

  constructor(
    private readonly runtime: NativeWindowSession,
    private readonly shell: Pick<NativeBrowserShellSessionController, 'update' | 'stop' | 'flush'>,
    private presentation: AppKitWindowPresentation,
    private readonly onUnavailable: (reason: string) => void,
  ) {
    this.snapshot = runtime.getNativeSnapshot()
  }

  start(): void {
    if (this.active) return
    this.active = true
    this.unsubscribe = this.runtime.subscribeNativeSnapshots((snapshot) => {
      if (!this.active || !snapshot.membershipComplete) return
      this.snapshot = snapshot
      this.publish()
    })
  }

  updatePresentation(presentation: AppKitWindowPresentation): void {
    this.presentation = presentation
    if (this.active) this.publish()
  }

  /** Transfer presentation to the richer adapter without hiding native views. */
  detach(): void {
    this.active = false
    this.unsubscribe?.()
    this.unsubscribe = null
  }

  dispose(): void {
    const owned = this.active
    this.detach()
    if (owned) this.shell.stop()
  }

  flush(): Promise<boolean> { return this.shell.flush() }

  private publish(): void {
    if (!this.active) return
    this.shell.update({
      state: this.getState(),
      onIntent: this.dispatch,
      onUnavailable: this.onUnavailable,
    })
  }

  private address(tabId: number | null): NativeBrowserShellAddressBarPresentation {
    const tab = this.snapshot.states.find((state) => state.id === tabId)
    return {
      tabId, url: tab?.url ?? '', loading: Boolean(tab?.loading),
      loadProgress: Number(tab?.loadProgress ?? 0),
      displayTitle: null, displaySubtitle: null, displayPathLabel: null,
      displayPathLabelTrailingSlash: false,
      zoomPercent: null, zoomSequence: null, zoomCommand: null, zoomOccurredAtMs: null,
    }
  }

  getState(): NativeBrowserShellState {
    const native = this.snapshot
    const slot = native.layout.slots.find((candidate) => candidate.id === native.layout.activeSlotId)
    const leaves = slot ? flattenLeaves(slot.root) : []
    const singleTabId = leaves.length === 1 ? leaves[0].tabId : null
    const states = new Map(native.states.map((state) => [state.id, state]))
    return {
      protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
      revision: ++this.revision,
      nativeRevision: native.revision, nativeLayoutRevision: native.layoutRevision,
      shellId: this.presentation.shellId, profileName: this.presentation.profileName,
      accentColor: this.presentation.accentColor, dark: this.presentation.dark,
      privateWindow: this.presentation.privateWindow,
      sidebarCollapsed: this.sidebarCollapsed, sidebarWidth: this.sidebarWidth,
      sidebarMinimumWidth: NATIVE_BROWSER_SHELL_SIDEBAR_MINIMUM_WIDTH,
      activeTabId: native.activeTabId,
      contentFullscreen: false, contentFullscreenWebContentsId: null, browserContentHidden: false,
      singlePaneLayout: {
        ...EMPTY_NATIVE_PANE_TOOLBAR_LAYOUT, layoutRevision: this.revision,
        enabled: singleTabId !== null, targetWebContentsId: singleTabId,
      },
      splitPaneToolbars: leaves.length < 2 ? [] : leaves.map((leaf) => ({
        ...EMPTY_NATIVE_PANE_TOOLBAR_LAYOUT,
        presentationRevision: this.revision, cellId: leaf.id, tabId: leaf.tabId,
        viewportHostingEligible: true, addressBarPresentation: this.address(leaf.tabId),
        extensionActions: [], splitActionVisible: false, splitActionEnabled: false,
        closeSplitVisible: true, closeSplitEnabled: true,
        trailingExtensionActionCount: 0, trailingTerminalActionVisible: false,
        trailingDiffActionVisible: false, trailingCloseSplitVisible: true,
      })),
      addressBarPresentation: this.address(native.activeTabId), nativeSplitControlEnabled: true,
      projectsCollapsed: false,
      downloadsPresentation: { visible: false, showProgress: false, progress: 0, progressCompletionMs: 0, shimmering: false },
      updatePresentation: { visible: false, busy: false, label: 'Update', tooltip: '' },
      bookmarkBar: { revision: 0, visibility: 'never', items: [] },
      tabs: native.ids.map((tabId) => {
        const tab = states.get(tabId)
        return {
          tabId, title: tab?.title || tab?.url || 'New Tab', url: tab?.url ?? '',
          active: tabId === native.activeTabId, pinned: Boolean(tab?.pinned),
          loading: Boolean(tab?.loading), canGoBack: Boolean(tab?.canGoBack), canGoForward: Boolean(tab?.canGoForward),
          audible: Boolean(tab?.audible), muted: Boolean(tab?.muted),
          favicons: Array.isArray(tab?.favicons) ? tab.favicons.filter((value): value is string => typeof value === 'string') : [],
        }
      }),
      tabGroups: native.groups.map((group) => ({
        id: `native-${group.id}`, name: group.title ?? '',
        tabIds: native.ids.filter((id) => states.get(id)?.groupId === group.id),
        color: group.color, collapsed: group.collapsed, pinned: false, managed: false,
      })),
      tabSections: [],
      // Copying a native layout is a presentation projection, never a repair.
      splitLayout: native.layout,
    }
  }

  private readonly dispatch = async (intent: NativeBrowserShellIntent): Promise<NativeBrowserShellIntentDispatchOutcome> => {
    if (!this.active) return this.rejected('This presentation adapter has detached.')
    const current = this.runtime.getNativeSnapshot()
    const tab = 'tabId' in intent ? current.handles.find((handle) => handle.id === intent.tabId) : null
    if ('tabId' in intent && !current.ids.includes(intent.tabId)) return this.rejected('This tab is no longer in the window.')
    switch (intent.action) {
      // Main owns real AppKit activation. These cases also serve non-native
      // clients/tests through the same headless command interface.
      case 'activate-tab':
      case 'focus-split-cell':
        await this.runtime.activateTab(intent.tabId)
        break
      case 'close-tab':
      case 'close-split-cell': {
        const result = await this.runtime.closeTabs([intent.tabId], { waitForBeforeUnload: true })
        if (!result.closedTabIds.includes(intent.tabId)) return this.rejected('The page declined to close.')
        break
      }
      case 'new-tab': {
        const groupId = current.states.find(tab => tab.id === current.activeTabId)?.groupId
        await this.runtime.openTab({ ...this.presentation.newTabOptions,
          ...(groupId && groupId > 0 ? { placement: { group: { id: groupId } } } : {}),
        })
        break
      }
      case 'navigate-back': tab?.goBack(); break
      case 'navigate-forward': tab?.goForward(); break
      case 'reload-active-tab':
        if (current.states.find((state) => state.id === intent.tabId)?.loading) tab?.stop()
        else tab?.reload()
        break
      case 'set-sidebar-collapsed': this.sidebarCollapsed = intent.collapsed; this.publish(); break
      case 'resize-sidebar':
        this.sidebarWidth = Math.max(NATIVE_BROWSER_SHELL_SIDEBAR_MINIMUM_WIDTH, intent.width)
        this.publish()
        break
      case 'hover-tab':
      case 'leave-tab': break
      case 'resize-split':
        if (intent.phase === 'commit') await this.runtime.execute({
          expectedRevision: intent.sourceNativeRevision,
          operations: [{ type: 'setSplitSizes', splitId: intent.splitId, sizes: intent.sizes }],
        })
        break
      default: return this.rejected('This optional browser capability has not attached yet.')
    }
    const accepted = this.runtime.getSnapshot().native
    return { status: 'accepted', acceptedRevision: accepted.revision, acceptedLayoutRevision: accepted.layoutRevision, message: null }
  }

  private rejected(message: string): NativeBrowserShellIntentDispatchOutcome {
    return { status: 'rejected', acceptedRevision: null, acceptedLayoutRevision: null, message }
  }
}
