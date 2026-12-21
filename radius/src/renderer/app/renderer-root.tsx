import * as React from 'react'

import { rendererNativeBrowserShellModeStore } from '@renderer/features/native-shell/native-browser-shell-mode'
import NativeBrowserHostApp from './native-browser-host-app'

const CompatibilityBrowserApp = React.lazy(async () => {
  const module = await import('./App')
  return { default: module.default }
})

function RendererRootFallback() {
  return (
    <main className="radius-auth-splash" aria-label="Loading Radius Browser" aria-busy="true">
      <div className="radius-auth-splash__logo" aria-hidden="true" />
    </main>
  )
}

/**
 * The only persistent renderer-root decision. Native browser windows never
 * import the compatibility shell bundle; a runtime native-shell failure can
 * still switch to it without restarting the BrowserWindow.
 */
export default function RendererRoot() {
  const nativeShellMode = React.useSyncExternalStore(
    rendererNativeBrowserShellModeStore.subscribe,
    rendererNativeBrowserShellModeStore.getSnapshot,
    rendererNativeBrowserShellModeStore.getSnapshot,
  )

  return (
    <React.Suspense fallback={<RendererRootFallback />}>
      {nativeShellMode.mode === 'native'
        ? <NativeBrowserHostApp />
        : <CompatibilityBrowserApp />}
    </React.Suspense>
  )
}
