import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()

function readSource(relativePath) {
  return readFileSync(join(root, relativePath), 'utf8')
}

function readSourceTree(relativePath) {
  const chunks = []

  function collectSources(directory) {
    for (const entry of readdirSync(directory).sort()) {
      const fullPath = join(directory, entry)
      if (statSync(fullPath).isDirectory()) {
        collectSources(fullPath)
      } else if (entry.endsWith('.mm')) {
        chunks.push(readFileSync(fullPath, 'utf8'))
      }
    }
  }

  collectSources(join(root, relativePath))
  return chunks.join('\n')
}

test('development builds expose a Dev menu with the update-button override', () => {
  const menuSource = readSource('src/main/lib/application-menu.ts')
  const mainSource = readSource('src/main/index.ts')
  const updateControllerSource = readSource('src/main/lib/updates/update-controller.ts')
  const updateProgressWindowSource = readSource('src/main/lib/updates/update-progress-window.ts')
  const updateContractsSource = readSource('src/shared/updates/contracts.ts')

  assert.match(menuSource, /label: 'Dev'/)
  assert.match(menuSource, /Override to Show Update Button/)
  assert.match(menuSource, /Show Update Progress Window Preview/)
  assert.match(menuSource, /showUpdateProgressWindowPreview/)
  assert.match(menuSource, /type: 'checkbox'/)
  assert.match(mainSource, /showDevMenu: !app\.isPackaged/)
  assert.match(mainSource, /getBrowserShellDevUpdateButtonOverride/)
  assert.match(mainSource, /setBrowserShellDevUpdateButtonOverride/)
  assert.match(mainSource, /showBrowserShellDevUpdateProgressWindowPreview/)
  assert.match(updateControllerSource, /devForceUpdateButtonVisible/)
  assert.match(updateControllerSource, /showBrowserShellDevUpdateProgressWindowPreview/)
  assert.match(updateControllerSource, /syncUpdateProgressWindow\(\{[\s\S]*status: 'installing'/)
  assert.match(updateProgressWindowSource, /syncUpdateProgressWindow/)
  assert.match(updateContractsSource, /forceUpdateButtonVisible/)
})

test('the Dev menu opens the dialog playground in a Radius tab', () => {
  const menuSource = readSource('src/main/lib/application-menu.ts')
  const mainSource = readSource('src/main/index.ts')
  const internalPageUrlsSource = readSource('src/shared/internal-pages/urls.ts')
  const playgroundSource = readSource('src/renderer/internal-pages/dialog-playground/main.tsx')

  assert.match(menuSource, /label: 'Dialog Playground'/)
  assert.match(menuSource, /deps\.dev\?\.openJavaScriptDialogPlayground\?\.\(\)/)
  assert.match(mainSource, /openJavaScriptDialogPlaygroundFromDevMenu/)
  assert.match(mainSource, /sendOpenUrlInTab\(window, \{ url: DIALOG_PLAYGROUND_URL \}\)/)
  assert.match(internalPageUrlsSource, /DIALOG_PLAYGROUND_URL = 'radius:\/\/dialog-playground\/'/)
  assert.match(playgroundSource, /window\.alert\(/)
  assert.match(playgroundSource, /window\.confirm\(/)
  assert.match(playgroundSource, /window\.prompt\(/)
  assert.match(playgroundSource, /window\.addEventListener\('beforeunload'/)
  assert.match(playgroundSource, /window\.location\.reload\(\)/)
  assert.match(playgroundSource, /window\.location\.assign\('about:blank'\)/)
})

test('incognito windows are exposed through shortcuts and menus', () => {
  const menuSource = readSource('src/main/lib/application-menu.ts')
  const mainSource = readSource('src/main/index.ts')
  const privateBrowsingSource = readSource('src/main/features/private-browsing/private-browsing.ts')
  const shortcutsSource = readSource('src/shared/shortcuts/contracts.ts')

  assert.match(shortcutsSource, /id: 'app\.new-incognito-window'/)
  assert.match(shortcutsSource, /accelerator: 'CommandOrControl\+Shift\+N'/)
  assert.match(shortcutsSource, /label: 'New Incognito Window'/)
  assert.match(shortcutsSource, /menu: \{ menuId: 'file', order: 6 \}/)
  assert.match(menuSource, /function installDockMenu/)
  assert.match(menuSource, /app\.dock\.setMenu/)
  assert.match(menuSource, /label: 'New Incognito Window'/)
  assert.match(menuSource, /deps\.createPrivateWindow\(\)/)
  assert.match(mainSource, /createPrivateWindow: \(\) => \{/)
  assert.match(mainSource, /'app\.new-incognito-window': \(\) => \{/)
  assert.match(mainSource, /openPrivateBrowsingWindow\(\)/)
  assert.match(privateBrowsingSource, /name: 'Incognito'/)
})

test('page zoom menu items route through browser shortcuts, not Electron host zoom roles', () => {
  const menuSource = readSource('src/main/lib/application-menu.ts')
  const shortcutsSource = readSource('src/shared/shortcuts/contracts.ts')
  const tabsContextSource = readSource('src/renderer/features/tabs/context/tabs-context.tsx')
  const mainSource = readSource('src/main/index.ts')
  const preloadSource = readSource('src/preload/lib/browser-shell.ts')

  assert.doesNotMatch(menuSource, /role: 'resetZoom'/)
  assert.doesNotMatch(menuSource, /role: 'zoomIn'/)
  assert.doesNotMatch(menuSource, /role: 'zoomOut'/)
  assert.match(shortcutsSource, /id: 'page\.zoom-reset'[\s\S]*accelerator: 'CommandOrControl\+0'[\s\S]*menu: \{ menuId: 'view', order: 20 \}/)
  assert.match(shortcutsSource, /id: 'page\.zoom-in'[\s\S]*accelerator: 'CommandOrControl\+Plus'[\s\S]*menu: \{ menuId: 'view', order: 21 \}/)
  assert.match(shortcutsSource, /id: 'page\.zoom-out'[\s\S]*accelerator: 'CommandOrControl\+-'[\s\S]*menu: \{ menuId: 'view', order: 22 \}/)
  assert.match(tabsContextSource, /useBrowserShortcut\('page\.zoom-reset'/)
  assert.match(tabsContextSource, /useBrowserShortcut\('page\.zoom-in'/)
  assert.match(tabsContextSource, /useBrowserShortcut\('page\.zoom-out'/)
  assert.match(tabsContextSource, /const activeWebContents = runtime\.activeWebContents/)
  assert.match(tabsContextSource, /targetKind: 'webContents-handle'/)
  // Zoom must target the webContents handle, never the contentview element.
  // Scoped to the zoom block: other handlers (e.g. chat.focus-composer guest
  // focus) legitimately use the active contentview element.
  const pageZoomBlock = tabsContextSource.match(
    /const runPageZoom = React\.useCallback\(([\s\S]*?)\n\s{2}\}, \[runtime\]\)/,
  )
  assert.ok(pageZoomBlock, 'runPageZoom callback should exist')
  assert.doesNotMatch(pageZoomBlock[1], /getContentViewElement/)
  assert.doesNotMatch(tabsContextSource, /findContentViewElementForWebContents/)
  assert.doesNotMatch(tabsContextSource, /window\.browserShell\.applyPageZoom/)
  assert.doesNotMatch(tabsContextSource, /contentView \?\? activeWebContents/)
  assert.doesNotMatch(mainSource, /registerPageZoomIpc\(\)/)
  assert.doesNotMatch(preloadSource, /BROWSER_PAGE_ZOOM_APPLY_CHANNEL/)
})

test('the app display name is Radius in dev and packaged builds', () => {
  const mainSource = readSource('src/main/index.ts')
  const packageJson = JSON.parse(readSource('package.json'))
  const builderConfig = readSource('electron-builder.yml')
  const settingsSource = readSource('src/main/features/settings/settings-snapshot-builder.ts')

  assert.match(mainSource, /const BROWSER_SHELL_APP_NAME = 'Radius'/)
  assert.match(mainSource, /app\.setName\(BROWSER_SHELL_APP_NAME\)/)
  assert.match(
    mainSource,
    /app\.setPath\('userData', join\(app\.getPath\('appData'\), 'Radius'\)\)/,
    'packaged Radius builds should keep using the legacy user-data directory',
  )
  assert.equal(packageJson.productName, 'Radius')
  assert.match(builderConfig, /productName: Radius/)
  assert.match(builderConfig, /executableName: Radius/)
  assert.match(builderConfig, /helperBundleId: com\.inspector\.radiusbrowser\.helper/)
  assert.match(builderConfig, /helperRendererBundleId: com\.inspector\.radiusbrowser\.helper\.Renderer/)
  assert.match(builderConfig, /helperGPUBundleId: com\.inspector\.radiusbrowser\.helper\.GPU/)
  assert.match(builderConfig, /ELECTRON_OS_CRYPT_APP_NAME: "Radius"/)
  assert.match(settingsSource, /heroTitle: 'Radius'/)
})

test('macOS app menu has no terminal command entry and there is no CLI NUX page', () => {
  const menuSource = readSource('src/main/lib/application-menu.ts')
  const mainSource = readSource('src/main/index.ts')
  assert.doesNotMatch(menuSource, /Repair Terminal Command|repairTerminalCommand/)
  assert.doesNotMatch(mainSource, /showRadiusTerminalCommandRepair/)
  assert.doesNotMatch(mainSource, /scheduleRadiusCommandInstallPrompt/)
  assert.doesNotMatch(menuSource, /replayNux|unboxNux|populateEducationTabs/)
  assert.doesNotMatch(menuSource, /Command Line Tool/)
  assert.doesNotMatch(mainSource, /phase: 'command-line-tool'/)
})

test('settings heroes use the brand artwork assets', () => {
  const nativeSettingsSource = readSourceTree('native/macos-settings/src')
  const settingsLogo = readFileSync(join(root, 'assets/settings/account-card/secondary-logo.png'))
  const brandLogo = readFileSync(join(root, '../packages/brand/src/assets/logos/secondary-logo.png'))
  const settingsTexture = readFileSync(join(root, 'assets/settings/account-card/cardboard-texture.png'))
  const brandTexture = readFileSync(join(root, '../packages/brand/src/assets/materials/cardboard_paper_texture.png'))
  const settingsImagery = readFileSync(join(root, 'assets/settings/account-card/brand-imagery.png'))
  const settingsButtonArrow = readFileSync(join(root, 'assets/settings/buttons/return-arrow.svg'))
  const settingsMetalShader = readSource('assets/settings/hero/metal_hero_shader.metal')
  const builderConfig = readSource('electron-builder.yml')
  const passwordImportImageHash = createHash('sha256').update(settingsImagery).digest('hex')
  const settingsButtonArrowHash = createHash('sha256').update(settingsButtonArrow).digest('hex')

  assert.match(nativeSettingsSource, /cardboard-texture\.png/)
  assert.match(nativeSettingsSource, /secondary-logo\.png/)
  assert.match(nativeSettingsSource, /TintedTexturedAccountHeroAssetImage/)
  assert.match(nativeSettingsSource, /NSCompositingOperationSourceAtop/)
  assert.match(nativeSettingsSource, /totalGroupHeight/)
  assert.match(nativeSettingsSource, /TiltAccountHeroImageView/)
  assert.match(nativeSettingsSource, /NSTrackingMouseMoved/)
  assert.match(nativeSettingsSource, /CATransform3DRotate/)
  assert.match(nativeSettingsSource, /1\.2 \* \(CGFloat\)M_PI/)
  assert.match(nativeSettingsSource, /CATransform3DScale\(transform, 0\.998, 0\.998, 1\.0\)/)
  assert.match(nativeSettingsSource, /kCAMediaTimingFunctionEaseInEaseOut/)
  assert.doesNotMatch(nativeSettingsSource, /CATransform3DScale\(transform, 1\.[0-9]+, 1\.[0-9]+, 1\.0\)/)
  assert.match(nativeSettingsSource, /Built for everyone\.\\nMade for you/)
  assert.match(nativeSettingsSource, /BrandImportHeroView/)
  assert.match(nativeSettingsSource, /brand-imagery\.png/)
  assert.match(nativeSettingsSource, /settings\/buttons\/return-arrow\.svg/)
  assert.match(nativeSettingsSource, /NSImageRight/)
  assert.match(nativeSettingsSource, /settings\/hero\/metal_hero_shader\.metal/)
  assert.doesNotMatch(nativeSettingsSource, /static NSString\* const kMetalShaderSource/)
  assert.match(settingsMetalShader, /fragment float4 fragmentShader/)
  assert.match(builderConfig, /extraResources:[\s\S]*from: assets[\s\S]*to: assets/)
  assert.equal(existsSync(join(root, 'assets/settings/account-card/brand-imagery.png')), true)
  assert.equal(existsSync(join(root, 'assets/settings/buttons/return-arrow.svg')), true)
  assert.equal(existsSync(join(root, 'assets/settings/hero/metal_hero_shader.metal')), true)
  assert.deepEqual(settingsLogo, brandLogo)
  assert.deepEqual(settingsTexture, brandTexture)
  assert.equal(passwordImportImageHash, '469a328d669efdba2877329d9d4162d520145af108c75eb77856d30b05290b89')
  assert.equal(settingsButtonArrowHash, '113847417541d08b9343c320dee05497233b516bc630ab70c0c0824e15d70f7c')
})
