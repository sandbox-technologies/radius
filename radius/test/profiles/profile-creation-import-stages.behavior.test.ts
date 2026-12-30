import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import * as startup from '../../src/shared/profiles/imported-tabs-startup'
import * as conversion from '../../src/shared/profiles/imported-tabs-session'
import * as palette from '../../src/shared/profiles/palette'
import * as sources from '../../src/shared/profiles/import-sources'
import { DEFAULT_SEARCH_PROVIDER, getSearchProviderById, type SearchProvider } from '../../src/shared/navigation/intent'
import type { BrowserShellProfileRecord, ImportBrowserProfileInput } from '../../src/shared/profiles/contracts'

const require = createRequire(import.meta.url)
const ts: typeof import('typescript') = require('typescript')
const root = resolve(import.meta.dirname, '../..')

/** Executes the real production modules with injected IO (same approach as
 * deferred-startup-publication.test.ts). Nothing touches Electron or disk. */
function load<T>(path: string, dependencies: Record<string, unknown>): T {
  const output = ts.transpileModule(readFileSync(resolve(root, path), 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText
  const module = { exports: {} }
  runInNewContext(output, {
    module, exports: module.exports, console, Buffer, setTimeout, clearTimeout,
    require(id: string) {
      if (Object.hasOwn(dependencies, id)) return dependencies[id]
      if (id.startsWith('node:')) return require(id)
      throw new Error(`Uninjected dependency: ${id}`)
    },
  }, { filename: path })
  return module.exports as T
}

function input(): ImportBrowserProfileInput {
  return { name: 'Synthetic', sourceBrowser: 'chrome', sourceProfileName: 'Original account',
    sourceProfilePath: '/synthetic/profile',
    pendingImportedTabsSnapshot: { version: 1, tabs: [{ url: 'https://synthetic.invalid/', pinned: false }], groups: [], activeTabIndex: 0 },
    importOptions: { cookies: false, passwords: false, creditCards: false, tabs: true, tabGroups: true, extensions: false },
  }
}

function fixture(nativeSearchProvider?: SearchProvider) {
  const events: string[] = []
  const stages: string[] = []
  const failures: Array<{ source: string; stage: string; message: string }> = []
  const searchPrefs: unknown[] = []
  const createOptions: Array<Record<string, unknown>> = []
  const records = new Map<string, BrowserShellProfileRecord>()
  let releasePreload: () => void = () => {}
  let builtInsFail = false
  const registry = {
    getProfile: (id: string) => records.get(id),
    upsertProfile(profile: BrowserShellProfileRecord) {
      records.set(profile.id, structuredClone(profile)); return structuredClone(profile)
    },
  }
  const browserSession = {
    getBrowserProfile: () => ({ name: 'Synthetic', searchProvider: nativeSearchProvider,
      import: { success: true, imported: [], warnings: [] } }),
    setSearchProviderPrefs: (patch: unknown) => { searchPrefs.push(patch); return true },
    importStartupTabs: () => {
      events.push('preload-start')
      return new Promise<{ success: boolean }>((done) => {
        releasePreload = () => { events.push('preload-done'); done({ success: true }) }
      })
    },
  }
  const deps: Record<string, unknown> = {
    '@main/lib/observability/operation': { observeOperation: async (_name: string, run: () => Promise<unknown>) => run() },
    '@shared/profiles/import-sources': sources,
    '@shared/profiles/imported-tabs-startup': startup,
    '@shared/profiles/imported-tabs-session': conversion,
    '@shared/profiles/palette': palette,
    '@shared/navigation/intent': { DEFAULT_SEARCH_PROVIDER },
    '@main/features/profiles/registry/profile-registry': { getProfileRegistry: () => registry },
    '@main/features/profiles/registry/partition': { buildProfilePartition: (id: string) => `persist:${id}` },
    '@main/features/downloads/session': { registerDownloadsForSession() {} },
    '@main/features/files/file-preview-protocol': { registerFilePreviewProtocolForProfile() {} },
    '@main/features/profiles/session/display-media': { registerDisplayMediaForSession() {} },
    '@main/features/profiles/session/webauthn-accounts': { registerWebAuthnAccountSelectionForSession() {} },
    '@main/features/radius-core-surfaces/loader': {
      loadRadiusCoreExtensionForProfile() { if (builtInsFail) throw new Error('synthetic built-ins failure') },
    },
    '@main/features/radius-webui-resource-bundles/loader': { registerRadiusWebUiResourceBundlesForProfile() {} },
    '@main/features/tabs/tab-session-store': { readTabSessionProfile: () => null, writeTabSessionProfileSnapshot: () => true },
    './imported-tabs-archive-store': { writeImportedTabsArchive: () => true },
    './sanitize-imported-chromium-preferences': { sanitizeImportedChromiumPreferences() {} },
    electron: { session: {
      createBrowserProfile(options: Record<string, unknown>) { createOptions.push(options); return browserSession },
      fromPartition: () => browserSession,
    } },
  }
  const creation = load<typeof import('../../src/main/features/profiles/import/create-or-import-profile')>(
    'src/main/features/profiles/import/create-or-import-profile.ts', deps)
  const orchestrator = load<typeof import('../../src/main/features/profiles/import/browser-import-orchestrator')>(
    'src/main/features/profiles/import/browser-import-orchestrator.ts', {
      ...deps,
      '@main/features/profiles/registry/space-store': {},
      './chromium-bookmark-import': { importChromiumBookmarksToProfile: async () => ({ count: 0, warnings: [] }) },
      './firefox-profile-import': { importFirefoxProfileToProfile: async () => ({ imported: [], counts: {}, warnings: [] }) },
      './browser-import-source-read': { classifyBrowserImportFidelityWarnings: () => ({ warnings: [], expected: [] }) },
      './browser-import-plan': {}, './browser-import-spaces': {}, './browser-import-receipts': {},
      './browser-import-receipts-runtime': {},
      'node:fs': { existsSync: () => true },
      '@main/features/settings/import-data/context': { ImportContext: class {} },
      './browser-import-discovery': { getChromiumCookiePathForProfile: () => '/synthetic/cookies' },
      './create-or-import-profile': creation,
      './browser-secret-import': {
        importBrowserSecretsToProfile: async () => ({ imported: [], counts: {}, skipped: {}, warnings: [] }),
        importCookiesToProfile: async () => ({ importedCount: 0, skippedCount: 0, warnings: [] }),
      },
      './browser-extension-import': { importBrowserExtensionsToProfile: async () => ({ importedCount: 0, skippedCount: 0, warnings: [] }) },
      './safari-archive-import': { importSafariArchiveToProfile: async () => ({ imported: [], counts: {}, warnings: [] }) },
      '@main/lib/observability/browser-import-sentry-adapter': {
        captureBrowserImportStage(source: string, stage: string) { stages.push(`${source}:${stage}`) },
        captureBrowserImportFailure(source: string, stage: string, _stores: unknown, error: unknown) {
          failures.push({ source, stage, message: error instanceof Error ? error.message : String(error) })
        },
      },
    })
  return { events, stages, failures, searchPrefs, createOptions, creation, orchestrator,
    releasePreload: () => releasePreload(), failBuiltIns: () => { builtInsFail = true } }
}

const tick = () => new Promise((done) => setTimeout(done, 0))

test('a new blank profile uses Google search, both in its record and in the engine preferences', () => {
  const f = fixture()
  const profile = f.creation.createProfile({ name: 'Blank' })
  assert.deepEqual(profile.searchProvider, DEFAULT_SEARCH_PROVIDER)
  assert.deepEqual(JSON.parse(JSON.stringify(f.searchPrefs)), [{ searchProvider: DEFAULT_SEARCH_PROVIDER }])
})

test('an imported profile keeps the search engine it brought instead of being forced to Google', () => {
  const f = fixture()
  const profile = f.creation.importBrowserProfile(input())
  assert.equal(profile.searchProvider, undefined)
  assert.deepEqual(f.searchPrefs, [])
})

// These are production-module unit regressions, not packaged-app/UI evidence.
for (const sourceProfilePath of ['/synthetic/Library/Safari', '/synthetic/Safari Export.zip']) {
  test(`a new Safari import defaults to Google without imported search preferences (${sourceProfilePath})`, () => {
    const f = fixture()
    const profile = f.creation.importBrowserProfile({ ...input(), sourceBrowser: 'safari', sourceProfilePath })
    assert.equal(f.createOptions[0].browserProfilePath, undefined,
      'Safari does not copy a Chromium profile containing a selected search engine')
    assert.deepEqual(profile.searchProvider, DEFAULT_SEARCH_PROVIDER)
    assert.deepEqual(JSON.parse(JSON.stringify(f.searchPrefs)), [{ searchProvider: DEFAULT_SEARCH_PROVIDER }])
  })
}

for (const sourceBrowser of Object.keys(sources.CHROMIUM_IMPORT_SOURCES) as sources.ChromiumImportSource[]) {
  test(`${sourceBrowser} import retains an explicitly imported DuckDuckGo selection`, () => {
    const provider = getSearchProviderById('duckduckgo')!
    const f = fixture(provider)
    const profile = f.creation.importBrowserProfile({ ...input(), sourceBrowser })
    assert.deepEqual(profile.searchProvider, provider)
    assert.deepEqual(f.searchPrefs, [], 'an imported choice must not be replaced with a default')
  })
}

test('an explicit provider supplied when ensuring a Safari profile is not replaced with Google', () => {
  const provider = getSearchProviderById('bing')!
  const f = fixture()
  const profile = f.creation.ensureProfileRecord({ name: 'Explicit', sourceBrowser: 'safari',
    importedFrom: '/synthetic/Library/Safari', searchProvider: provider })
  assert.deepEqual(profile.searchProvider, provider)
  assert.deepEqual(JSON.parse(JSON.stringify(f.searchPrefs)), [{ searchProvider: provider }])
})

test('reopening a Safari profile preserves a user-selected search provider without resetting native preferences', () => {
  const provider = getSearchProviderById('duckduckgo')!
  const f = fixture(provider)
  const profile = f.creation.ensureProfileRecord({ name: 'Existing', sourceBrowser: 'safari',
    importedFrom: '/synthetic/Library/Safari', searchProvider: provider })
  f.searchPrefs.length = 0
  const reopened = f.creation.enableChromeInternalPagesForProfile(profile.id)
  assert.deepEqual(reopened?.searchProvider, provider)
  assert.deepEqual(f.searchPrefs, [])
})

test('a config.toml that cannot be saved does not stop startup', () => {
  const f = fixture()
  const profile = f.creation.ensureProfileRecord({ name: 'Work', sourceBrowser: 'safari', importedFrom: '/synthetic/Library/Safari' })
  const registry = {
    listProfiles: () => [profile],
    getProfile: (id: string) => (id === profile.id ? profile : null),
    upsertProfile: () => { throw new Error('config.toml: Invalid shortcut for tabs.close: include a modifier key.') },
  }
  const enabled = f.creation.enableChromeInternalPagesForAllProfiles(registry as never)
  assert.deepEqual(enabled.map(entry => entry.id), [profile.id])
})

test('an import does not finish until its startup tabs have been preloaded into the engine', async () => {
  const f = fixture()
  let finished = false
  const run = f.orchestrator.runSingleBrowserImport(input()).then((result) => { finished = true; return result })
  for (let i = 0; i < 5; i += 1) await tick()
  assert.ok(f.events.includes('preload-start'))
  assert.equal(finished, false, 'the wizard must not close while startup tabs are still loading')
  f.releasePreload()
  const result = await run
  assert.ok(result.profile)
  assert.deepEqual(f.events, ['preload-start', 'preload-done'])
})

test('a successful import reports every lifecycle stage for its source, ending in complete', async () => {
  const f = fixture()
  const run = f.orchestrator.runSingleBrowserImport(input())
  for (let i = 0; i < 5; i += 1) await tick()
  f.releasePreload()
  await run
  assert.deepEqual(f.stages.slice(0, 3), ['chrome:profile-create', 'chrome:startup-tabs', 'chrome:profile-built-ins'])
  assert.equal(f.stages.at(-1), 'chrome:complete')
  assert.deepEqual(f.failures, [])
})

test('an import failure is reported once with the stage it failed in', async () => {
  const f = fixture()
  f.failBuiltIns()
  const run = f.orchestrator.runSingleBrowserImport(input())
  for (let i = 0; i < 5; i += 1) await tick()
  f.releasePreload()
  await run.catch(() => undefined)
  assert.deepEqual(f.failures.map(({ source, stage }) => `${source}:${stage}`), ['chrome:profile-built-ins'])
  assert.equal(f.stages.includes('chrome:complete'), false)
})
