import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as importSources from '../../src/shared/profiles/import-sources'
import * as outcomeHelpers from '../../src/main/features/settings/import-data/browser-import-outcome'
import * as importSkip from '../../src/main/features/profiles/import/browser-import-skip'

import type { runBrowserImportWizard } from '../../src/main/features/profiles/import/browser-import-dialog.ts'
import type { MacNativeSettingsBridge } from '../../src/main/features/settings/native-settings-bridge.ts'
import type { BrowserImportRunInput, DiscoveredBrowserImportProfile, DiscoverBrowserImportsResult } from '../../src/shared/profiles/contracts.ts'

const source = readFileSync(new URL('../../src/main/features/profiles/import/browser-import-dialog.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText
type DialogResult = ReturnType<MacNativeSettingsBridge['showBrowserImportDialog']>
const denied: DiscoverBrowserImportsResult = { profiles: [], warnings: ['macos_chrome_data_access_required:fixture'] }
const chrome: DiscoveredBrowserImportProfile = {
  id: 'chrome-fixture', browser: 'chrome', browserName: 'Google Chrome', profileName: 'Fixture',
  profilePath: '/fixture/Chrome/Default', supportedSurfaces: ['bookmarks', 'passwords'], availability: [], warnings: [],
}
const granted: DialogResult = {
  confirmed: true, chromeAccessGranted: true, importPasswords: false,
  selectedBrowsers: ['chrome'], selectedProfileIds: [],
}
const cancelled: DialogResult = { confirmed: false, importPasswords: false }
const confirmed: DialogResult = { confirmed: true, importPasswords: true, selectedBrowsers: ['chrome'], selectedProfileIds: ['chrome-fixture'] }

function harness(results: DialogResult[], scans: Array<() => Promise<DiscoverBrowserImportsResult>>, existingProfiles: Array<{ id: string; name: string }> = [], unlockResponse = 0, fidelityWarnings: string[] = []) {
  const events: string[] = []
  const telemetry: Array<{ stage: string; outcome: string; attributes: Record<string, unknown> }> = []
  const dialogs: Parameters<MacNativeSettingsBridge['showBrowserImportDialog']>[0][] = []
  const progress: Parameters<MacNativeSettingsBridge['showBrowserImportProgress']>[0][] = []
  const imports: BrowserImportRunInput[] = []
  const bridge = {
    isAvailable: () => true,
    restoreChromeImportAccess: () => false,
    showBrowserImportDialog: (data: typeof dialogs[number]) => {
      dialogs.push(data)
      events.push('consent')
      const result = results.shift()
      assert.ok(result, 'Unexpected additional consent screen')
      return result
    },
    showBrowserImportProgress: (data: typeof progress[number]) => {
      events.push('progress')
      progress.push(data)
      return true
    },
    closeBrowserImportDialog: () => { events.push('close'); return true },
  }
  const dependencies: Record<string, unknown> = {
    './browser-import-skip': importSkip,
    './prepared-browser-import': { createPreparedBrowserImport: () => ({ dispose: async () => {} }) },
    './background-import-task': {},
    './dia-import-spaces': { expandDiaImportSpaces: (profiles: unknown[]) => profiles },
    '@main/features/settings/import-data/appearance': { addImportAppearance: async (candidate: unknown) => candidate },
    '@main/features/profiles/registry/space-store': { getSpaceRegistry: () => ({ list: () => [] }) },
    '@shared/profiles/space-look': {},
    '@shared/profiles/import-sources': importSources,
    '@main/features/settings/import-data/browser-import-outcome': outcomeHelpers,
    '@main/lib/observability/native-modal-interval': { duringNativeModal: <T,>(run: () => T) => run() },
    '@main/features/settings/import-data/context': { ImportContext: class {
      async key() { events.push('keychain'); return Buffer.alloc(16, 7) }
      async dispose() {}
    } },
    './dia-sqlcipher-tabs': {},
    '@main/lib/observability/browser-import-sentry-adapter': { captureBrowserImportFlowEvent: (stage: string, outcome: string, attributes: Record<string, unknown>) => { telemetry.push({ stage, outcome, attributes }) } },
    'node:fs': { readFileSync: () => { throw new Error('No fixture Local State') } },
    'node:path': path,
    electron: { app: { isPackaged: false, getAppPath: () => '/fixture/app' },
      dialog: { showMessageBox: async () => { events.push('message'); return { response: unlockResponse } } } },
    '@main/features/settings/native-settings-bridge': { createMacNativeSettingsBridge: () => bridge },
    './browser-import-discovery': { refreshDiaPinnedTabsForSelectedProfiles: async (profiles: unknown[]) => ({ profiles, warnings: [] }) },
    './browser-import-discovery-background.ts': {
      discoverBrowserImportsInBackground: async () => denied,
      discoverBrowserImportsWithGrantedAccess: () => {
        events.push('scan')
        const scan = scans.shift()
        assert.ok(scan, 'Unexpected extra scan')
        return scan()
      },
    },
    './browser-import-orchestrator': { runBrowserImport: async (input: BrowserImportRunInput) => {
      events.push('import')
      imports.push(input)
      return { profiles: [], warnings: [] }
    } },
    './browser-import-recovery': { chooseBrowserImportRecovery: async () => ({}) },
    './chromium-session-unlock': { unlockChromiumImportTabs: async (profile: unknown) => { events.push('unlock-tabs'); return profile } },
    './lib/dia-tab-favicons': { attachDiaTabFavicons: async (profiles: unknown) => profiles },
    './browser-import-source-read': { prepareBrowserImportSource: (input: unknown) => input, browserImportFidelityWarnings: () => fidelityWarnings },
    './browser-secret-import': { prepareBrowserSecretImportAccess: async () => {
      events.push('secrets')
      return { availableSources: ['chrome'], warnings: [] }
    } },
    './lib/source-favicon-maps.ts': {},
    '@main/features/profiles/registry/profile-registry': { getProfileRegistry: () => ({ listProfiles: () => existingProfiles,
      removeProfile: () => { throw new Error('Existing profiles must not be removed by import') },
    }) },
    '@main/features/profiles/window-manager/profile-window-manager': {},
  }
  const exports = {} as { runBrowserImportWizard: typeof runBrowserImportWizard }
  runInNewContext(code, {
    exports, process: {}, console,
    require: (name: string) => {
      assert.ok(name in dependencies, `Unexpected dependency: ${name}`)
      return dependencies[name]
    },
    setTimeout: (callback: () => void) => setImmediate(() => { events.push('paint'); callback() }),
  })
  return { events, telemetry, dialogs, progress, imports, run: () => exports.runBrowserImportWizard({ discovered: denied }) }
}

test('post-grant metadata discovery returns to explicit spaces selection before import', async () => {
  let finishScan!: (result: DiscoverBrowserImportsResult) => void
  const pendingScan = new Promise<DiscoverBrowserImportsResult>((resolve) => { finishScan = resolve })
  const h = harness([granted, confirmed], [() => pendingScan])
  const run = h.run()
  await new Promise(setImmediate)
  assert.deepEqual(h.events, ['consent', 'progress', 'paint', 'scan'])
  assert.equal(h.imports.length, 0)
  assert.equal(h.dialogs.length, 1)
  finishScan({ profiles: [chrome, { ...chrome, id: 'chrome-second', profileName: 'Second', profilePath: '/fixture/Chrome/Profile 1' }], warnings: [] })
  await run
  assert.equal(h.dialogs.length, 2, 'A folder grant must reopen spaces before Import')
  assert.equal(h.dialogs[1].resumeChromeImport, true)
  assert.equal(h.imports[0].profiles.length, 1, 'Only the explicitly selected profile is imported, not every discovered profile')
  assert.equal(h.imports[0].profiles[0].importOptions?.passwords, true)
  assert.equal(h.progress[0].includeSecrets, false)
  assert.equal(h.progress[1].importItems?.some(item => item.id === 'passwords'), true)
  assert.equal(h.events.at(-1), 'close')
})

test('a still-unreadable directory returns from progress to access recovery and can retry', async () => {
  const h = harness([granted, granted, confirmed], [
    async () => denied,
    async () => ({ profiles: [chrome], warnings: [] }),
  ])
  await h.run()
  assert.equal(h.dialogs[1].chromeAccessRequired, true)
  assert.equal(h.dialogs[1].resumeChromeImport, true)
  assert.equal(h.imports.length, 1)
  assert.equal(h.imports[0].profiles[0].importOptions?.passwords, true)
  assert.equal(h.events.includes('secrets'), false)
  assert.equal(h.telemetry.filter(event => event.outcome === 'still-unreadable').length, 1)
})

test('cancelled source selection never starts discovery or an import', async () => {
  const h = harness([cancelled], [])
  await h.run()
  assert.deepEqual(h.events, ['consent'])
  assert.equal(h.telemetry.at(-1)?.outcome, 'cancelled')
  assert.equal(h.imports.length, 0)
})

test('an existing same-name profile cannot trigger destructive replacement or an overwrite prompt', async () => {
  const h = harness([granted, confirmed], [async () => ({ profiles: [chrome], warnings: [] })], [{ id: 'existing', name: 'Fixture' }])
  await h.run()
  assert.equal(h.imports.length, 1)
  assert.equal(h.imports[0].profiles[0].sourceProfilePath, chrome.profilePath)
})

test('an empty Chrome directory returns to source selection with an explanation', async () => {
  const h = harness([granted, cancelled], [async () => ({ profiles: [], warnings: [] })])
  await h.run()
  assert.equal(h.dialogs[1].chromeAccessRequired, false)
  assert.ok(h.dialogs[1].warnings?.some(warning => warning.includes('no profiles were found')))
  assert.equal(h.imports.length, 0)
})

test('a failed scan closes the loading UI without importing', async () => {
  const h = harness([granted], [async () => { throw new Error('worker failed') }])
  await assert.rejects(h.run(), /worker failed/)
  assert.equal(h.telemetry.at(-1)?.outcome, 'failed')
  assert.deepEqual(h.events, ['consent', 'progress', 'paint', 'scan', 'close'])
  assert.equal(h.imports.length, 0)
})

test('standalone encrypted session keys still require separate explicit unlock consent', async () => {
  const locked = { ...chrome, warnings: ['chromium-session-locked: encrypted session'] }
  for (const response of [0, 1]) {
    const h = harness([granted, confirmed], [async () => ({ profiles: [locked], warnings: [] })], [], response)
    await h.run()
    assert.equal(h.events.filter(event => event === 'unlock-tabs').length, response)
    assert.ok(h.events.indexOf('message') < h.events.indexOf('import'))
    assert.equal(h.imports.length, 1)
  }
})

test('known semantic losses require confirmation before destination import and cancel closes progress', async () => {
  for (const response of [0, 1]) {
    const h = harness([granted, confirmed], [async () => ({ profiles: [chrome], warnings: [] })], [], response, ['Source windows cannot be preserved exactly.'])
    await h.run()
    assert.equal(h.imports.length, response)
    assert.ok(h.events.includes('message'))
    assert.equal(h.events.at(-1), 'close')
    if (response) assert.ok(h.events.indexOf('message') < h.events.indexOf('import'))
  }
})
