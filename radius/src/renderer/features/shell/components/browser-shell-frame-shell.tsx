import * as React from 'react'

import type { BrowserShellFrameSurface } from '@renderer/features/shell/lib/browser-shell-frame-surface'
import { ExtensionSidePanelCompatibilityDock } from '@renderer/features/browser-extensions/components/extension-side-panel-dock'
import { BrowserSplitLayout } from '@renderer/features/shell/components/browser-split-layout'
import { FindInPageSessionController } from '@renderer/features/shell/components/find-in-page-session-controller'
import { BrowserFrameBenchmarkProfiler } from '@renderer/features/shell/components/browser-frame-benchmark-profiler'
import { PasswordSavePromptOverlay } from '@renderer/features/passwords/components/password-save-prompt-overlay'
import { recordBenchmarkEvent } from '@renderer/features/tabs/lib/benchmark-diagnostics'

interface BrowserShellFrameShellProps {
  surface: BrowserShellFrameSurface
}

/**
 * Pure visual composition of the browser-shell frame:
 *   - root container with split data attributes
 *   - split layout (when profile + active slot are ready)
 *   - loading fallback otherwise
 */
export const BrowserShellFrameShell = React.memo(function BrowserShellFrameShell({
  surface,
}: BrowserShellFrameShellProps) {
  const { layout, splitTree } = surface
  const showSplit = layout.profileReady && layout.hasActiveSlot && splitTree.activeSlot
  React.useLayoutEffect(() => {
    if (window.browserShell?.isTestBridgeEnabled !== true) return
    recordBenchmarkEvent('browserFrame.commit', {
      hasActiveSlot: layout.hasActiveSlot,
      htmlFullscreen: layout.htmlFullscreenWebContentsId !== null,
      isSplit: layout.isSplit,
    })
  })
  return (
    <div
      className="browser-frame relative flex h-full w-full flex-col overflow-visible bg-transparent"
      data-split-active={layout.isSplit ? 'true' : 'false'}
      data-contentview-html-fullscreen={
        layout.htmlFullscreenWebContentsId !== null ? 'true' : 'false'
      }
      style={{
        borderRadius:
          'var(--browser-pane-corner-radius, var(--browser-pane-radius-normal, 6px))',
      }}
    >
      {showSplit && splitTree.activeSlot ? (
        <>
          <ExtensionSidePanelCompatibilityDock
            fullscreen={layout.htmlFullscreenWebContentsId !== null}
          >
            <BrowserFrameBenchmarkProfiler id="SplitLayout">
              <BrowserSplitLayout node={splitTree.activeSlot.root} />
            </BrowserFrameBenchmarkProfiler>
          </ExtensionSidePanelCompatibilityDock>
          <BrowserFrameBenchmarkProfiler id="FindInPage">
            <FindInPageSessionController />
          </BrowserFrameBenchmarkProfiler>
          <PasswordSavePromptOverlay />
        </>
      ) : (
        <main className="radius-auth-splash" aria-label="Loading Radius Browser" aria-busy="true">
          <div className="radius-auth-splash__logo" aria-hidden="true" />
        </main>
      )}
    </div>
  )
})
