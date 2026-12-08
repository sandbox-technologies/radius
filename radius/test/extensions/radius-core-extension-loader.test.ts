import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

import {
  resolveRadiusCoreExtensionPathFromAppPath,
} from '../../src/shared/radius-core-surfaces/paths'
import {
  resolveRadiusWebUiResourceBundlesPathFromAppPath,
} from '../../src/shared/radius-webui-resource-bundles/paths'
import {
  parseRadiusWebUiResourceBundleManifest,
} from '../../src/shared/radius-webui-resource-bundles'

const repoRoot = resolve(import.meta.dirname, '..', '..')
const loaderSource = readFileSync(
  resolve(repoRoot, 'src/main/features/radius-core-surfaces/loader.ts'),
  'utf8',
)
const webUiResourceLoaderSource = readFileSync(
  resolve(repoRoot, 'src/main/features/radius-webui-resource-bundles/loader.ts'),
  'utf8',
)
const profileCreateSource = readFileSync(
  resolve(repoRoot, 'src/main/features/profiles/import/create-or-import-profile.ts'),
  'utf8',
)
const profileIpcSource = readFileSync(
  resolve(repoRoot, 'src/main/features/profiles/ipc/register-profile-ipc.ts'),
  'utf8',
)
const browserImportOrchestratorSource = readFileSync(
  resolve(repoRoot, 'src/main/features/profiles/import/browser-import-orchestrator.ts'),
  'utf8',
)
const mainSource = readFileSync(resolve(repoRoot, 'src/main/index.ts'), 'utf8')

test('packaged Radius core extension path resolves to app.asar.unpacked', () => {
  assert.equal(
    resolveRadiusCoreExtensionPathFromAppPath('/Applications/Radius.app/Contents/Resources/app.asar'),
    '/Applications/Radius.app/Contents/Resources/app.asar.unpacked/out/radius-core-extension',
  )
  assert.equal(
    resolveRadiusWebUiResourceBundlesPathFromAppPath('/Applications/Radius.app/Contents/Resources/app.asar'),
    '/Applications/Radius.app/Contents/Resources/app.asar.unpacked/out/radius-webui-resources',
  )
})

test('Radius WebUI resource loader registers fork-owned pages per profile', () => {
  assert.match(webUiResourceLoaderSource, /session\.fromPartition\(profile\.partition\)/)
  assert.match(webUiResourceLoaderSource, /session\.contentViewPages/)
  assert.match(webUiResourceLoaderSource, /registerResourceBundleManifest/)
  assert.match(webUiResourceLoaderSource, /Radius WebUI resource bundles require the Radius Electron fork/)
  assert.match(webUiResourceLoaderSource, /built-in Radius WebUI resource bundle manifest is missing/)
  assert.match(webUiResourceLoaderSource, /parseRadiusWebUiResourceBundleManifest/)
})

test('Radius WebUI manifest parser preserves route and bridge declarations', () => {
  const manifest = parseRadiusWebUiResourceBundleManifest({
    schemaVersion: 1,
    scheme: 'radius',
    privileges: { standard: true, secure: true, bypassCSP: 'nope' },
    permissions: ['radius.chat'],
    bundles: [{
      name: 'chat',
      sourcePage: 'chat',
      title: 'Chat',
      patterns: ['chat', '/newtab'],
      directory: 'pages/chat',
      placements: ['tab', 'split'],
      restore: 'restorable',
      requiredPermissions: ['radius.chat'],
      bridge: {
        allowedEmbedderChannels: ['theme:changed'],
        allowedPageChannels: ['radius-api:request'],
      },
    }],
  })

  assert.ok(manifest)
  assert.deepEqual(manifest.privileges, { standard: true, secure: true })
  assert.deepEqual(manifest.bundles[0]?.patterns, ['/chat', '/newtab'])
  assert.deepEqual(manifest.bundles[0]?.bridge, {
    allowedEmbedderChannels: ['theme:changed'],
    allowedPageChannels: ['radius-api:request'],
  })
})

test('Radius core extension loader is profile-scoped and does not persist built-in installs', () => {
  assert.match(loaderSource, /profileAllowsExtensionAccess\(profile\)[\s\S]*'skipped'/)
  assert.match(loaderSource, /session\.fromPartition\(profile\.partition\)/)
  assert.match(loaderSource, /extension\.id === RADIUS_CORE_EXTENSION_ID/)
  assert.match(loaderSource, /resolveRadiusCoreExtensionSurfaceUrl/)
  assert.match(loaderSource, /registerRadiusCoreExtensionContentViewBridge\(browserSession, extensionPath\)/)
  assert.match(loaderSource, /registerPreloadScript/)
  assert.match(loaderSource, /allowedSchemes: \['chrome-extension'\]/)
  assert.match(loaderSource, /RADIUS_CORE_EXTENSION_BRIDGE_PRELOAD_FILE = 'radius-core-contentview-preload\.js'/)
  assert.match(loaderSource, /RADIUS_CORE_EXTENSION_ID_PLACEHOLDER = '__RADIUS_CORE_EXTENSION_ID__'/)
  assert.match(loaderSource, /replaceAll\(RADIUS_CORE_EXTENSION_ID_PLACEHOLDER, RADIUS_CORE_EXTENSION_ID\)/)
  assert.match(loaderSource, /session\.registerPreloadScript is unavailable/)
  assert.match(loaderSource, /built-in Radius core extension bridge preload is missing/)
  assert.match(loaderSource, /allowTemporarySession: true/)
  assert.doesNotMatch(loaderSource, /persistExtensionPathForProfile/)
  assert.doesNotMatch(loaderSource, /const RADIUS_CORE_EXTENSION_HOST = /)
})

test('newly created and imported profiles receive the native Radius page substrate before use', () => {
  const prepareSource = profileCreateSource.slice(
    profileCreateSource.indexOf('export async function prepareProfileBuiltIns'),
    profileCreateSource.indexOf('function normalizeProfileName'),
  )
  assert.match(prepareSource, /await registerRadiusWebUiResourceBundlesForProfile\(profile\)/)
  assert.match(prepareSource, /await loadRadiusCoreExtensionForProfile\(profile\)/)
  assert.ok(
    prepareSource.indexOf('await registerRadiusWebUiResourceBundlesForProfile(profile)') <
      prepareSource.indexOf('await loadRadiusCoreExtensionForProfile(profile)'),
    'Radius WebUI resources must register before the Radius core extension in regular profiles',
  )
  assert.match(profileCreateSource, /function startPreparingProfileBuiltIns\(profile: BrowserShellProfileRecord\)/)
  assert.match(profileCreateSource, /prepareProfileBuiltIns\(profile\)\.catch/)
  assert.match(profileCreateSource, /startPreparingProfileBuiltIns\(record\)/)
  assert.match(profileCreateSource, /startPreparingProfileBuiltIns\(profile\)/)
  assert.match(profileIpcSource, /PROFILE_CREATE_CHANNEL[\s\S]*await prepareProfileBuiltIns\(profile\)/)
  assert.match(profileIpcSource, /PROFILE_IMPORT_BROWSER_CHANNEL[\s\S]*await prepareProfileBuiltIns\(profile\)/)
  assert.match(profileIpcSource, /PROFILE_IMPORT_CHANNEL[\s\S]*await prepareProfileBuiltIns\(profile\)/)
  assert.match(browserImportOrchestratorSource, /await waitForImportedStartupTabs\(profile\.id\)[\s\S]*await prepareProfileBuiltIns\(profile\)/)
})

test('private browsing windows preload Radius core before creating the first tab', () => {
  const privateWindowSource = mainSource.slice(
    mainSource.indexOf('async function openPrivateBrowsingWindow'),
    mainSource.indexOf('function openPwaAppWindow'),
  )

  assert.match(mainSource, /import \{[^}]*\bRADIUS_CORE_EXTENSION_ID\b[^}]*\} from '@shared\/radius-core-surfaces'/)
  assert.match(mainSource, /function privateAllowedExtensionIdsForIncognitoWindow[\s\S]*RADIUS_CORE_EXTENSION_ID/)
  assert.match(mainSource, /function incognitoOptInExtensionIdsForPrivateLoad[\s\S]*extensionId !== RADIUS_CORE_EXTENSION_ID/)
  assert.match(privateWindowSource, /const incognitoOptInExtensionIds = readIncognitoOptInExtensionIds\(sourceProfile\)/)
  assert.match(
    privateWindowSource,
    /const privateAllowedExtensionIds = privateAllowedExtensionIdsForIncognitoWindow\(incognitoOptInExtensionIds\)/,
  )
  assert.match(privateWindowSource, /const profile = createPrivateBrowsingProfile\(\{ privateAllowedExtensionIds \}\)/)
  assert.match(privateWindowSource, /await registerRadiusWebUiResourceBundlesForProfile\(profile\)/)
  assert.match(privateWindowSource, /await loadRadiusCoreExtensionForProfile\(profile\)/)
  assert.match(
    privateWindowSource,
    /await loadIncognitoOptInExtensionsForPrivateProfile\(\s*sourceProfile,\s*profile,\s*incognitoOptInExtensionIdsForPrivateLoad\(incognitoOptInExtensionIds\),/,
  )
  assert.ok(
    privateWindowSource.indexOf('await registerRadiusWebUiResourceBundlesForProfile(profile)') <
      privateWindowSource.indexOf('await loadRadiusCoreExtensionForProfile(profile)'),
    'Radius WebUI resources must register before the Radius core extension in private partitions',
  )
  assert.ok(
    privateWindowSource.indexOf('await loadRadiusCoreExtensionForProfile(profile)') <
      privateWindowSource.indexOf('const window = createPrivateBrowsingWindowForProfile(profile, request)'),
    'Radius core must load into the private partition before the private window creates its first tab',
  )
  const createPrivateWindowSource = mainSource.slice(
    mainSource.indexOf('function createPrivateBrowsingWindowForProfile('),
    mainSource.indexOf('async function openPrivateBrowsingWindow'),
  )
  assert.match(createPrivateWindowSource, /const window = createBrowserWindow\(\{/)
})
