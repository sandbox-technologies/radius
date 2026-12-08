import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { electronSourceTest as test } from '../helpers/electron-source'

const radiusRoot = resolve(import.meta.dirname, '../..')
const electronSrcRoot = process.env.INSPECTOR_ELECTRON_SRC_ROOT?.trim() || null

function readRadiusSource(relativePath: string): string {
  return readFileSync(resolve(radiusRoot, relativePath), 'utf8')
}

function readRepoSource(relativePath: string): string {
  const electronPrefix = 'electron-dev/src/'
  if (electronSrcRoot && relativePath.startsWith(electronPrefix)) {
    return readFileSync(resolve(electronSrcRoot, relativePath.slice(electronPrefix.length)), 'utf8')
  }
  return readFileSync(resolve(radiusRoot, '..', relativePath), 'utf8')
}

test('electron fork new-window events surface Chromium window features', () => {
  const mojomSource = readRepoSource('electron-dev/src/electron/shell/common/api/electron_api_contents_view.mojom')
  const webContentsNativeSource = readRepoSource('electron-dev/src/electron/shell/renderer/api/electron_api_web_contents_native.cc')
  const contentViewElementSource = readRepoSource('electron-dev/src/electron/shell/renderer/api/electron_api_contents_view_element.cc')
  const contentViewTypesSource = readRepoSource('electron-dev/src/electron/npm/contentview-element.d.ts')
  const tabManagerSource = readRadiusSource('src/renderer/features/tabs/runtime/tab-manager.ts')

  assert.match(mojomSource, /OnNewWindow\([\s\S]*mojo_base\.mojom\.Value window_features/)
  assert.match(webContentsNativeSource, /d\.Set\("windowFeatures", std::move\(window_features\)\)/)
  assert.match(contentViewElementSource, /detail\.Set\("windowFeatures", window_features\.Clone\(\)\)/)
  assert.match(contentViewTypesSource, /interface ContentViewWindowFeatures/)
  assert.match(contentViewTypesSource, /windowFeatures\?: ContentViewWindowFeatures/)
  assert.match(tabManagerSource, /popupWindowFeaturesFromEvent\(popupEvent\.windowFeatures\)/)
  assert.match(tabManagerSource, /windowFeatures,/)
})

test('page popups and new-window targets are created as standalone windows', () => {
  const mainSource = readRadiusSource('src/main/index.ts')
  const tabSessionStoreSource = readRadiusSource('src/main/features/tabs/tab-session-store.ts')

  assert.match(mainSource, /function openPagePopupWindow/)
  assert.match(mainSource, /const browserWindowPresentation = request\.presentation === 'browser-window'/)
  assert.match(mainSource, /pagePopupTitleForUrl\(url\)/)
  assert.match(mainSource, /mode: 'page-popup'/)
  assert.match(mainSource, /chromeStyle: browserWindowPresentation \? 'browser' : 'page-popup'/)
  assert.match(mainSource, /request\.presentation === 'browser-window'/)
  assert.match(mainSource, /bounds: browserWindowPresentation \? undefined : popupBounds/)
  assert.match(mainSource, /show: true/)
  assert.match(mainSource, /promoteDetachedPagePopupTarget\(/)
  assert.match(mainSource, /promoteDetachedWebContents\?\.\(webContentsId/)
  assert.match(
    mainSource,
    /nativePromotionSucceeded = promoteDetachedPagePopupTarget\([\s\S]*?installPagePopupMonitors\(createdWindow\)/,
  )
  assert.match(mainSource, /if \(!nativePromotionSucceeded && !nativeOnly\) \{\s*queuePendingTabAdoption\(createdWindow, pendingAdoption\)/)
  assert.match(mainSource, /if \(nativeOnly && !nativePromotionSucceeded\) \{[\s\S]*?return \{ opened: false, error: 'native-promotion-failed' \}/)
  assert.match(mainSource, /createPrivateBrowsingWindowForProfile\(privateProfile, \{ show: true \}, createOptions\)/)
  assert.doesNotMatch(mainSource, /const showFallback = setTimeout/)
  assert.match(mainSource, /title: popupTitle/)
  assert.match(mainSource, /windowFeatures: request\.windowFeatures/)
  assert.match(mainSource, /createdWindow\.setTitle\(popupTitle\)/)
  assert.match(mainSource, /popupWindow\.setMinimumSize\(PAGE_POPUP_MIN_WIDTH, PAGE_POPUP_MIN_HEIGHT\)/)
  assert.match(mainSource, /getPagePopupWindowBounds\(sourceWindow, request\.windowFeatures\)/)
  // Callback redirects are covered by the runtime test: websites own completion.
  assert.match(mainSource, /installPagePopupTitleMonitor\(\{/)
  assert.match(mainSource, /applyTrafficLightPositionForPagePopup\(createdWindow\)/)
  assert.match(mainSource, /applyTrafficLightPositionForPagePopup\(popupWindow\)/)
  assert.match(mainSource, /queuePendingTabAdoption\(popupWindow/)
  assert.match(
    mainSource,
    /function shouldPersistWindowTabSession\(window: BrowserWindow\): boolean \{\s*return getWindowContext\(window\)\.mode !== 'page-popup'\s*\}/,
    'page popups are transient browser surfaces, not durable browser workspaces',
  )
  assert.match(mainSource, /shouldPersistWindow: shouldPersistWindowTabSession/)
  assert.match(tabSessionStoreSource, /shouldPersistWindow\?: \(window: BrowserWindow\) => boolean/)
  assert.match(tabSessionStoreSource, /if \(window && !shouldPersistWindow\(window\)\) return null/)
  assert.match(tabSessionStoreSource, /if \(window && !shouldPersistWindow\(window\)\) return false/)
})

test('page-popup renderer shell uses compact browser chrome without using sidebar layout', () => {
  const appSource = readRadiusSource('src/renderer/app/App.tsx')
  const stylesSource = readRadiusSource('src/renderer/shared/styles/browser-shell.css')
  const windowOptionsSource = readRadiusSource('src/main/windows/browser-window-options.ts')

  assert.match(appSource, /const isPagePopupWindow = windowContext\.mode === 'page-popup'/)
  assert.match(appSource, /data-tab-layout=\{isStandaloneWindow \? 'top' : tabLayout\}/)
  assert.match(appSource, /!isStandaloneWindow && isSidebar[\s\S]*\? 'window-content window-content--sidebar'/)
  assert.match(appSource, /chromeVisible=\{!isPwaWindow\}/)
  assert.match(appSource, /chromeVariant=\{isPagePopupWindow \? 'page-popup' : 'browser'\}/)
  assert.match(appSource, /closeWindowOnLastTab=\{isPagePopupWindow\}/)
  assert.match(appSource, /showSidebarToggle=\{!isStandaloneWindow && isSidebar\}/)
  assert.doesNotMatch(appSource, /window-titlebar--page-popup/)
  assert.match(windowOptionsSource, /chromeStyle: BrowserWindowChromeStyle = 'browser'/)
  assert.match(windowOptionsSource, /isPagePopup[\s\S]*\? \{ frame: true \}/)
  assert.match(windowOptionsSource, /options\.browserTabSessionOptions = \{/)
  assert.match(windowOptionsSource, /maxTabs: isPagePopup[\s\S]*?\? 1/)
  assert.match(windowOptionsSource, /candidate\.setWindowButtonPosition\(null\)/)
  assert.match(windowOptionsSource, /applyTrafficLightPositionForPagePopup/)
  assert.match(
    readRadiusSource('src/renderer/features/shell/components/browser-top-bar.tsx'),
    /!isPagePopupChrome \? \([\s\S]*<NavArrowButton[\s\S]*<ReloadButton/,
  )
  assert.match(
    readRadiusSource('src/renderer/features/navigation/components/address-bar.tsx'),
    /chromeVariant\?: 'browser' \| 'page-popup'/,
  )
  assert.match(
    readRadiusSource('src/renderer/features/navigation/components/address-bar.tsx'),
    /nativeOmniboxWindowController\.update\(nativeOmniboxSurfaceOwner, \{[\s\S]*?enabled: !isPagePopupChrome,/,
    'page-popup chrome must not register a native omnibox activation surface',
  )
  assert.match(
    readRadiusSource('src/renderer/features/navigation/components/address-bar.tsx'),
    /tabIndex=\{isPagePopupChrome \? -1 : undefined\}/,
  )
  assert.match(
    readRadiusSource('src/renderer/features/navigation/components/address-bar.tsx'),
    /!isPagePopupChrome && siteMenuAvailable/,
  )
  assert.doesNotMatch(
    readRadiusSource('src/renderer/features/navigation/components/address-bar.tsx'),
    /isPagePopupChrome && siteMenuAvailable \? \(/,
  )
  assert.match(
    readRadiusSource('src/renderer/features/navigation/components/address-bar-overlays.tsx'),
    /variant === 'page-popup' \? 'pl-3\.5 pr-3'/,
  )
  assert.match(
    readRadiusSource('src/renderer/features/navigation/components/address-bar-overlays.tsx'),
    /formatPagePopupUrl/,
  )
  assert.match(
    readRadiusSource('src/renderer/features/shell/components/browser-split-cell.tsx'),
    /frame\.chromeVisible \? \([\s\S]*<BrowserCellTopBar \/>/,
  )

  assert.doesNotMatch(stylesSource, /\.window-frame\[data-app-mode='page-popup'\] \.browser-top-bar\s*\{\s*display: none;/)
  assert.match(stylesSource, /\.browser-top-bar--page-popup/)
  assert.match(
    stylesSource,
    /\.window-frame\[data-app-mode='page-popup'\] \.window-content\s*\{\s*padding: 0;/,
  )
  assert.match(
    stylesSource,
    /\.window-frame\[data-app-mode='page-popup'\] \.browser-split-content\s*\{\s*border-radius: 0;/,
  )
})
