import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const root = join(import.meta.dirname, '../..')

function readSource(relativePath) {
  return readFileSync(join(root, relativePath), 'utf8')
}

test('default-browser URL handoff opens incoming http URLs as Radius tabs', () => {
  const mainSource = readSource('src/main/index.ts')
  const defaultBrowserSource = readSource('src/main/features/default-browser/default-browser.ts')
  const preloadSource = readSource('src/preload/lib/browser-shell.ts')

  assert.match(
    mainSource,
    /app\.on\('open-url',\s*\(event,\s*url\)\s*=>/,
    'macOS default-browser URLs should be handled while Radius is already running',
  )
  assert.match(
    mainSource,
    /handleDefaultBrowserOpenUrl\(url,\s*\{ openUrlInProfile,\s*resolveProfileId: resolveExternalLinkProfileId \}\)/,
    'macOS default-browser open-url events should route through the feature handler',
  )
  assert.match(
    mainSource,
    /handleExternalFileOpenUrl\(url,\s*\{ openUrlInProfile,\s*resolveProfileId: resolveExternalLinkProfileId \}\)/,
    'macOS file URL handoffs should route through the external-file handler before default-browser URLs',
  )
  assert.match(
    mainSource,
    /extractDefaultBrowserUrlsFromArgv\(process\.argv\)/,
    'startup default-browser URLs should be read from argv',
  )
  assert.match(
    defaultBrowserSource,
    /handlers\.openUrlInProfile\(profileId,\s*url\)/,
    'incoming default-browser URLs should route through the tab-opening bridge',
  )

  const restoreIndex = mainSource.indexOf('await restoreInitialBrowserWindows()')
  const readyIndex = mainSource.indexOf('markDefaultBrowserUrlRoutingReady({ openUrlInProfile, resolveProfileId: resolveExternalLinkProfileId })')
  assert.ok(restoreIndex >= 0, 'startup window restore should still exist')
  assert.ok(readyIndex > restoreIndex, 'default-browser URLs should wait until initial windows are restored')
  assert.match(
    defaultBrowserSource,
    /flushPendingDefaultBrowserUrls\(handlers\)/,
    'queued default-browser URLs should flush only after routing is ready',
  )
  assert.match(
    preloadSource,
    /ipcRenderer\.on\(\s*OPEN_URL_IN_TAB_EVENT,[\s\S]*pendingOpenUrlQueue\.receive\(request\)/,
    'preload should capture cold-launch URL requests before React subscribes',
  )
  assert.match(
    preloadSource,
    /onOpenUrlInTab:\s*pendingOpenUrlQueue\.subscribe/,
    'the renderer subscription should drain the durable preload queue',
  )
})

test('all OS URL/file handoffs use the dedicated resolver and browser lifecycle records focus history', () => {
  const main = readSource('src/main/index.ts')
  for (const name of ['handleDefaultBrowserOpenUrl', 'handleExternalFileOpenUrl', 'handleExternalFileOpen',
    'openDefaultBrowserUrl', 'openExternalFilePath', 'markDefaultBrowserUrlRoutingReady', 'markExternalFileRoutingReady']) {
    assert.match(main, new RegExp(`${name}\\([^\\n]*resolveProfileId: resolveExternalLinkProfileId \\}\\)`), name)
  }
  const create = main.slice(main.indexOf('function createAndRegisterManagedWindow('), main.indexOf('function registerExtensionWindowCreateHandlers('))
  assert.match(create, /externalLinkWindowHistory\.observe\(window\)/)
})
