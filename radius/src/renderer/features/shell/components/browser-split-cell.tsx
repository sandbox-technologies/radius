import * as React from 'react'
import { recordBrowserGuestFocus } from '@renderer/features/navigation/lib/browser-focus-intent'

import { useBookmarkState } from '@renderer/features/bookmarks/hooks/use-bookmark-state'
import { useChooserDialogs } from '@renderer/features/permissions/use-chooser-dialogs'
import { usePermissionPrompts } from '@renderer/features/permissions/use-permission-prompts'
import { type TabSlotLeaf } from '@renderer/features/tabs/lib/tab-slots'
import { parseChatPageUrl } from '@shared/chat/chat-url'
import { isNewtabUrl, NEWTAB_URL } from '@shared/internal-pages/urls'

import { useBrowserShellFrame } from '@renderer/features/shell/contexts/browser-shell-frame-context'
import {
  BrowserCellProvider,
  type BrowserCellContextValue,
  type BrowserCellPermissions,
} from '@renderer/features/shell/contexts/browser-cell-context'
import { useBrowserCellActions } from '@renderer/features/shell/hooks/use-browser-cell-actions'
import { BrowserCellTopBar } from '@renderer/features/shell/components/browser-cell-top-bar'
import { BrowserCellContent } from '@renderer/features/shell/components/browser-cell-content'
import { BrowserFrameBenchmarkProfiler } from '@renderer/features/shell/components/browser-frame-benchmark-profiler'
import { recordBenchmarkEvent } from '@renderer/features/tabs/lib/benchmark-diagnostics'
import { useProjectGitDiffPrewarm } from '@renderer/features/project-git/diff/hooks/use-project-git-diff-prewarm'
import { browserShellTabExtrasStore } from '@renderer/features/tabs/state/tab-extras-store'

interface BrowserSplitCellProps {
  leaf: TabSlotLeaf
}

function LegacyChooserDialogHost({
  webContents,
}: {
  webContents: Parameters<typeof useChooserDialogs>[0]
}) {
  useChooserDialogs(webContents)
  return null
}

type BrowserSplitCellRenderCauseInputs = Record<string, unknown>

type SplitDebugWindow = Window & {
  __browserShellSplitDebugLogRunId?: string
}

const CLEANSHOT_FOCUS_DEBUG_RUN_ID = 'cleanshot-input-focus-r1'

function shouldLogSplitInputDebug(): boolean {
  if (import.meta.env.VITE_RADIUS_VERBOSE_CONTENTVIEW_FOCUS_DEBUG === '1') {
    return true
  }
  try {
    return window.localStorage.getItem('radius:verbose-contentview-focus-debug') === '1'
  } catch {
    return false
  }
}

function logSplitInputDebug(
  location: string,
  message: string,
  data: BrowserSplitCellRenderCauseInputs = {},
): void {
  if (!shouldLogSplitInputDebug()) return
  const hypothesisId = location.includes('Replay') || location.includes('replay')
    ? 'H2'
    : 'H1'
  const payload = {
    ...data,
    activeElement: document.activeElement instanceof Element
      ? {
          tag: document.activeElement.tagName,
          id: document.activeElement.id || '',
          className: typeof document.activeElement.className === 'string'
            ? document.activeElement.className.slice(0, 120)
            : '',
        }
      : null,
    documentHasFocus: document.hasFocus(),
    href: window.location.href,
    nowMs: Math.round(window.performance.now()),
  }
  try {
    console.info(`[CV][${hypothesisId}] browserSplitCell.${location}`, payload)
  } catch {
    // Debug logging must not affect focus.
  }
  void window.browserShell?.debugLog?.({
    runId: splitDebugRunId() || CLEANSHOT_FOCUS_DEBUG_RUN_ID,
    hypothesisId,
    location: `browserSplitCell.${location}`,
    message,
    data: payload,
  }).catch(() => {})
}

function useBrowserSplitCellRenderCauseDiagnostics(
  inputs: BrowserSplitCellRenderCauseInputs,
): void {
  const previousInputsRef = React.useRef<BrowserSplitCellRenderCauseInputs | null>(null)
  if (window.browserShell?.isTestBridgeEnabled !== true) {
    previousInputsRef.current = inputs
    return
  }
  const previousInputs = previousInputsRef.current

  if (previousInputs === null) {
    recordBenchmarkEvent('browserSplitCell.render.cause.initial')
  } else {
    let changed = false
    for (const [key, value] of Object.entries(inputs)) {
      if (previousInputs[key] === value) continue
      changed = true
      recordBenchmarkEvent(`browserSplitCell.render.cause.${key}`)
    }
    if (!changed) {
      recordBenchmarkEvent('browserSplitCell.render.cause.noTrackedInput')
    }
  }

  previousInputsRef.current = inputs
}

function getSplitCellEventTarget(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : null
}

function getContentViewEventTarget(target: EventTarget | null): Element | null {
  return getSplitCellEventTarget(target)?.closest('contentview') ?? null
}

function splitDebugRunId(): string | undefined {
  return (window as SplitDebugWindow).__browserShellSplitDebugLogRunId
}

function summarizeSplitCellEventTarget(target: Element | null) {
  if (!target) {
    return {
      ariaHasPopup: '',
      role: '',
      targetClassName: '',
      targetTagName: '',
    }
  }
  return {
    ariaHasPopup: target.getAttribute('aria-haspopup') ?? '',
    role: target.getAttribute('role') ?? '',
    targetClassName: typeof target.className === 'string' ? target.className : '',
    targetTagName: target.tagName,
  }
}

/**
 * Hosts a single fallback/page-popup split-tree leaf and builds its
 * compatibility/product-service context. Native sidebar windows never mount
 * this implementation: AppKit supplies pane geometry and BrowserWindow owns
 * the attached Chromium viewport.
 *
 * Find-in-page lives at the frame level
 * (`<FindInPageSessionController />`) since there's only one focused
 * cell at a time.
 */
function BrowserSplitCellImplementation({
  leaf,
}: BrowserSplitCellProps) {
  const frame = useBrowserShellFrame()
  const {
    activeCellId,
    activeTabId,
    browserFallback,
    bindContentView: bindFrameContentView,
    closeCell,
    firstVisibleCellId,
    focusCell,
    getWebContentsById,
    htmlFullscreenWebContentsId,
    isSplit,
    lastVisibleCellId,
    tabs,
  } = frame
  const tab = tabs.find((candidate) => candidate.tabId === leaf.tabId) ?? null
  const tabExtras = React.useSyncExternalStore(
    browserShellTabExtrasStore.subscribe,
    () => browserShellTabExtrasStore.getExtras(leaf.tabId),
    () => browserShellTabExtrasStore.getExtras(leaf.tabId),
  )
  // Resolve the exact WebContents immediately. Native mode passes its identity
  // to BrowserWindow-owned viewport hosting; fallback mode binds the DOM host.
  const webContents = getWebContentsById(leaf.tabId)
  const isHtmlFullscreen = Boolean(
    webContents && htmlFullscreenWebContentsId === webContents.id,
  )
  const isFocused = activeTabId === leaf.tabId
  const isFirstVisible = leaf.id === firstVisibleCellId
  const isLastVisible = leaf.id === lastVisibleCellId

  const contentContainerRef = React.useRef<HTMLDivElement | null>(null)

  const pendingPermissionState = usePermissionPrompts(
    webContents as Parameters<typeof usePermissionPrompts>[0],
  )
  const bookmark = useBookmarkState(
    webContents as Parameters<typeof useBookmarkState>[0],
    tab?.url ?? '',
    tab?.title ?? '',
  )

  const cellUrl = tab?.url?.trim() || (isFocused ? browserFallback.url : NEWTAB_URL)
  const chatId = parseChatPageUrl(cellUrl)
  const diffProjectPath = chatId !== null || isNewtabUrl(cellUrl)
    ? tabExtras?.projectPath?.trim() || null
    : null
  const diffProjectLabel = diffProjectPath ? tabExtras?.projectLabel?.trim() || null : null
  useProjectGitDiffPrewarm(diffProjectPath)

  const latestLeafIdRef = React.useRef(leaf.id)
  latestLeafIdRef.current = leaf.id
  const latestLeafTabIdRef = React.useRef(leaf.tabId)
  latestLeafTabIdRef.current = leaf.tabId
  const latestActiveCellIdRef = React.useRef(activeCellId)
  latestActiveCellIdRef.current = activeCellId
  const latestActiveTabIdRef = React.useRef(activeTabId)
  latestActiveTabIdRef.current = activeTabId
  const focusCellRef = React.useRef(focusCell)
  focusCellRef.current = focusCell
  const closeCellRef = React.useRef(closeCell)
  closeCellRef.current = closeCell

  const focusLatestCell = React.useCallback((
    source: string,
    options: { nativeGuestAlreadyFocused?: boolean } = {},
  ) => {
    if (
      latestActiveCellIdRef.current === latestLeafIdRef.current &&
      latestActiveTabIdRef.current === latestLeafTabIdRef.current
    ) {
      recordBenchmarkEvent('[CV][H1][H3] browserSplitCell.focusCell.skipAlreadyFocused', {
        activeCellId: latestActiveCellIdRef.current,
        activeTabId: latestActiveTabIdRef.current,
        cellId: latestLeafIdRef.current,
        source,
      })
      logSplitInputDebug('focusLatestCell:skip-already-focused', 'Split cell is already focused', {
        activeCellId: latestActiveCellIdRef.current,
        activeTabId: latestActiveTabIdRef.current,
        cellId: latestLeafIdRef.current,
        leafTabId: latestLeafTabIdRef.current,
        source,
      })
      return
    }
    recordBenchmarkEvent('[CV][H1][H3] browserSplitCell.focusCell', {
      activeCellId: latestActiveCellIdRef.current,
      activeTabId: latestActiveTabIdRef.current,
      cellId: latestLeafIdRef.current,
      source,
    })
    logSplitInputDebug('focusLatestCell', 'Focusing split cell from host renderer', {
      activeCellId: latestActiveCellIdRef.current,
      activeTabId: latestActiveTabIdRef.current,
      cellId: latestLeafIdRef.current,
      source,
    })
    focusCellRef.current(latestLeafIdRef.current, {
      origin: options.nativeGuestAlreadyFocused ? 'native-guest-focus' : 'host-intent',
    })
  }, [])

  const handlePointerDownCapture = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const target = getSplitCellEventTarget(event.target)
    const contentViewTarget = getContentViewEventTarget(event.target)
    recordBenchmarkEvent('[CV][H1][H4] browserSplitCell.pointerDownCapture', {
      activeCellId: latestActiveCellIdRef.current,
      activeTabId: latestActiveTabIdRef.current,
      button: event.button,
      cellId: latestLeafIdRef.current,
      isContentViewTarget: Boolean(contentViewTarget),
      pointerType: event.pointerType,
      ...summarizeSplitCellEventTarget(target),
    })
    logSplitInputDebug('pointerDownCapture', 'Host renderer captured pointerdown in split cell', {
      activeCellId: latestActiveCellIdRef.current,
      activeTabId: latestActiveTabIdRef.current,
      button: event.button,
      cellId: latestLeafIdRef.current,
      clientX: event.clientX,
      clientY: event.clientY,
      isContentViewTarget: Boolean(contentViewTarget),
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      targetSummary: summarizeSplitCellEventTarget(target),
    })
    if (contentViewTarget) {
      const cellAlreadyFocused = latestActiveCellIdRef.current === latestLeafIdRef.current
      const shouldPromoteCell = !cellAlreadyFocused
      recordBenchmarkEvent('[CV][H8][H9] browserSplitCell.contentViewPointerDownFocus', {
        activeCellId: latestActiveCellIdRef.current,
        activeTabId: latestActiveTabIdRef.current,
        button: event.button,
        cellAlreadyFocused,
        cellId: latestLeafIdRef.current,
        pointerType: event.pointerType,
        shouldPromoteCell,
        ...summarizeSplitCellEventTarget(target),
      })
      logSplitInputDebug('contentViewPointerDownFocus', 'Evaluated contentview pointerdown focus/click-through', {
        activeCellId: latestActiveCellIdRef.current,
        activeTabId: latestActiveTabIdRef.current,
        button: event.button,
        cellAlreadyFocused,
        cellId: latestLeafIdRef.current,
        nativeFirstMouseBehavior: (contentViewTarget as ContentViewElement).getFirstMouseBehavior?.() ?? null,
        shouldPromoteCell,
      })
      if (shouldPromoteCell) {
        focusLatestCell('contentview-pointer-down-capture')
      }
      return
    }
    focusLatestCell('pointer-down-capture')
  }, [focusLatestCell])

  const handleFocusCapture = React.useCallback((event: React.FocusEvent<HTMLDivElement>) => {
    const target = getSplitCellEventTarget(event.target)
    const contentViewTarget = getContentViewEventTarget(event.target)
    recordBenchmarkEvent('[CV][H5][H7] browserSplitCell.focusCapture', {
      activeCellId: latestActiveCellIdRef.current,
      activeTabId: latestActiveTabIdRef.current,
      cellId: latestLeafIdRef.current,
      isContentViewTarget: Boolean(contentViewTarget),
      ...summarizeSplitCellEventTarget(target),
    })
    if (contentViewTarget) return
    focusLatestCell('focus-capture')
  }, [focusLatestCell])

  const requestFocus = React.useCallback(() => {
    const targetTabId = latestLeafTabIdRef.current
    if (targetTabId !== null) recordBrowserGuestFocus(targetTabId)
    focusLatestCell('guest-focus-request', { nativeGuestAlreadyFocused: true })
  }, [focusLatestCell])

  const closeSplit = React.useCallback(() => {
    closeCellRef.current(latestLeafIdRef.current)
  }, [])

  const bindContentView = React.useCallback(
    (element: ContentViewElement | null) => {
      bindFrameContentView(leaf.id, element)
    },
    [bindFrameContentView, leaf.id],
  )

  const actions = useBrowserCellActions({
    tabId: leaf.tabId,
    tab,
    isActiveFocused: isFocused && leaf.tabId === activeTabId,
  })

  const permissions = React.useMemo<BrowserCellPermissions>(
    () => ({
      pending: isFocused ? pendingPermissionState.pending : null,
      registerAnchor: isFocused
        ? pendingPermissionState.registerAnchor
        : undefined,
    }),
    [
      isFocused,
      pendingPermissionState.pending,
      pendingPermissionState.registerAnchor,
    ],
  )

  const cellValue = React.useMemo<BrowserCellContextValue>(
    () => ({
      leaf,
      tab,
      webContents,
      contentContainerRef,
      isFocused,
      isFirstVisible,
      isLastVisible,
      isSplit,
      cellUrl,
      chatId,
      diffProjectPath,
      diffProjectLabel,
      actions,
      permissions,
      bookmark,
      bindContentView,
      requestFocus,
      closeSplit,
    }),
    [
      actions,
      bindContentView,
      bookmark,
      cellUrl,
      chatId,
      closeSplit,
      diffProjectLabel,
      diffProjectPath,
      isFirstVisible,
      isFocused,
      isLastVisible,
      isSplit,
      leaf,
      permissions,
      requestFocus,
      tab,
      webContents,
    ],
  )

  useBrowserSplitCellRenderCauseDiagnostics({
    leaf,
    tab,
    webContents,
    isFocused,
    isFirstVisible,
    isLastVisible,
    frameIsSplit: isSplit,
    cellUrl,
    chatId,
    actions,
    permissions,
    bookmark,
    bindContentView,
    requestFocus,
    closeSplit,
    cellValue,
  })

  return (
    <BrowserCellProvider value={cellValue}>
      <LegacyChooserDialogHost
        webContents={webContents as Parameters<typeof useChooserDialogs>[0]}
      />
      <BrowserFrameBenchmarkProfiler id="Cell">
        <div
          className="browser-split-cell"
          data-native-browser-cell=""
          data-focused={isFocused ? 'true' : 'false'}
          data-html-fullscreen={isHtmlFullscreen ? 'true' : 'false'}
          data-last-visible={isLastVisible ? 'true' : 'false'}
          data-split={isSplit ? 'true' : 'false'}
          onPointerDownCapture={handlePointerDownCapture}
          onFocusCapture={handleFocusCapture}
        >
          {frame.chromeVisible ? (
            <BrowserFrameBenchmarkProfiler id="CellTopBar">
              <BrowserCellTopBar />
            </BrowserFrameBenchmarkProfiler>
          ) : null}
          <BrowserFrameBenchmarkProfiler id="CellContent">
            <BrowserCellContent />
          </BrowserFrameBenchmarkProfiler>
        </div>
      </BrowserFrameBenchmarkProfiler>
    </BrowserCellProvider>
  )
}

export const BrowserSplitCell = React.memo(function BrowserSplitCell({
  leaf,
}: BrowserSplitCellProps) {
  return <BrowserSplitCellImplementation leaf={leaf} />
})
