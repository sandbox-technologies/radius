import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { buildGeneralSettingsRows } from '../../src/main/features/settings/general-settings-snapshot'
import {
  chromiumLangForRadiusLocale,
  configureStartupChromiumLanguage,
  doesChromiumLocaleNeedRelaunch,
  getStartupChromiumLocale,
  resetStartupChromiumLocaleForTests,
  type StartupLocaleElectronApp,
} from '../../src/main/lib/startup-locale'
import { getPreferredSystemLocale } from '../../src/main/lib/system-locale'
import { getRadiusLocale, resolveRadiusLocale, syncRadiusLanguage } from '../../src/shared/i18n'
import type { BrowserShellUpdateState } from '../../src/shared/updates/contracts'

function createMockApp(options: {
  preferredSystemLanguages?: string[]
  locale?: string
  isReady?: boolean
  initialSwitches?: Record<string, string>
} = {}) {
  const switches = new Map<string, string>(Object.entries(options.initialSwitches ?? {}))
  const appended: Array<{ name: string; value: string | undefined }> = []
  let currentLocale = options.locale ?? 'en-US'
  let ready = options.isReady ?? false
  let getLocaleCalls = 0

  const app: StartupLocaleElectronApp = {
    commandLine: {
      hasSwitch: (name) => switches.has(name),
      getSwitchValue: (name) => switches.get(name) ?? '',
      appendSwitch: (name, value) => {
        switches.set(name, value ?? '')
        appended.push({ name, value })
        // Match real Electron behavior: --lang overrides app.getLocale() after startup.
        if (name === 'lang' && value) currentLocale = value
      },
    },
    ...(options.preferredSystemLanguages !== undefined
      ? { getPreferredSystemLanguages: () => options.preferredSystemLanguages! }
      : {}),
    isReady: () => ready,
    getLocale: () => {
      getLocaleCalls += 1
      return currentLocale
    },
  }

  return {
    app,
    switches,
    appended,
    markReady: () => {
      ready = true
    },
    getLocaleCalls: () => getLocaleCalls,
  }
}

const basePreferences = {
  keepMacAwake: false,
  warnBeforeQuitting: true,
  updateAutomatically: true,
  spaceSwipeHaptics: true,
  fitPdfsInSplitView: false,
}

const updateState = {
  status: 'no-update',
  currentVersion: '0.1.111',
  channel: 'stable',
  requestedChannel: 'stable',
  updateChecksEnabled: true,
  buildMetadata: {},
} as BrowserShellUpdateState

const baseRuntime = {
  downloads: {
    defaultDirectory: '/Users/example/Downloads',
    promptForDownload: false,
  },
  openAtLogin: false,
  loginSupported: true,
  updateChannels: [{ id: 'stable', label: 'Stable' }],
}

test('configureStartupChromiumLanguage appends --lang before ready and keeps OS locale unpolluted', (context) => {
  context.after(() => {
    resetStartupChromiumLocaleForTests()
    syncRadiusLanguage('en')
  })

  // English Mac launching with zh-CN preference gets --lang=zh-CN before app.whenReady().
  const { app, appended, markReady } = createMockApp({
    preferredSystemLanguages: ['en-US'],
    locale: 'en-US',
    isReady: false,
  })

  const startupLocale = configureStartupChromiumLanguage(app, 'zh-CN')
  assert.equal(startupLocale, 'zh-CN')
  assert.equal(getStartupChromiumLocale(), 'zh-CN')
  assert.deepEqual(appended, [{ name: 'lang', value: 'zh-CN' }])
  assert.equal(getRadiusLocale(), 'zh-CN')

  markReady()
  // Even though app.getLocale() now returns 'zh-CN' due to --lang,
  // getPreferredSystemLocale still reads the real macOS preferred language ('en-US').
  assert.equal(app.getLocale?.(), 'zh-CN')
  assert.equal(getPreferredSystemLocale(app), 'en-US')

  // Switching preference back to 'system' during the session resolves to 'en'
  // and flags that Chromium native UI needs a relaunch.
  const switchedLocale = syncRadiusLanguage('system', getPreferredSystemLocale(app))
  assert.equal(switchedLocale, 'en')
  assert.equal(doesChromiumLocaleNeedRelaunch(switchedLocale), true)

  // Switching back to 'zh-CN' matches the startup --lang again, clearing the relaunch flag.
  const revertedLocale = syncRadiusLanguage('zh-CN', getPreferredSystemLocale(app))
  assert.equal(revertedLocale, 'zh-CN')
  assert.equal(doesChromiumLocaleNeedRelaunch(revertedLocale), false)
})

test('configureStartupChromiumLanguage matches Main Intl resolution for Simplified and Traditional Chinese', (context) => {
  context.after(() => {
    resetStartupChromiumLocaleForTests()
    syncRadiusLanguage('en')
  })

  assert.equal(chromiumLangForRadiusLocale('en'), 'en-US')
  assert.equal(chromiumLangForRadiusLocale('zh-CN'), 'zh-CN')

  for (const traditionalLocale of ['zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-TW', 'zh-Hant-HK']) {
    resetStartupChromiumLocaleForTests()
    const mock = createMockApp({
      preferredSystemLanguages: [traditionalLocale, 'en-US'],
      locale: traditionalLocale,
      isReady: false,
    })
    const startupLocale = configureStartupChromiumLanguage(mock.app, 'system')
    assert.equal(startupLocale, 'en', `expected ${traditionalLocale} to fall back to en`)
    assert.deepEqual(mock.appended, [{ name: 'lang', value: 'en-US' }])
    assert.equal(resolveRadiusLocale('system', getPreferredSystemLocale(mock.app)), 'en')
  }

  for (const simplifiedLocale of ['zh-CN', 'zh-SG', 'zh-Hans', 'zh-Hans-CN', 'zh-Hans-US', 'zh_CN.UTF-8']) {
    resetStartupChromiumLocaleForTests()
    const mock = createMockApp({
      preferredSystemLanguages: [simplifiedLocale, 'en-US'],
      locale: 'en-US',
      isReady: false,
    })
    const startupLocale = configureStartupChromiumLanguage(mock.app, 'system')
    assert.equal(startupLocale, 'zh-CN', `expected ${simplifiedLocale} to resolve to zh-CN`)
    assert.deepEqual(mock.appended, [{ name: 'lang', value: 'zh-CN' }])
    assert.equal(resolveRadiusLocale('system', getPreferredSystemLocale(mock.app)), 'zh-CN')
  }
})

test('getPreferredSystemLocale avoids app.getLocale() before app.isReady()', (context) => {
  context.after(() => {
    resetStartupChromiumLocaleForTests()
    syncRadiusLanguage('en')
  })

  const preReadyOnly = createMockApp({
    preferredSystemLanguages: [],
    locale: 'zh-CN',
    isReady: false,
  })
  assert.equal(getPreferredSystemLocale(preReadyOnly.app), undefined)
  assert.equal(preReadyOnly.getLocaleCalls(), 0)

  preReadyOnly.markReady()
  assert.equal(getPreferredSystemLocale(preReadyOnly.app), 'zh-CN')
  assert.equal(preReadyOnly.getLocaleCalls(), 1)

  const startupMock = createMockApp({
    preferredSystemLanguages: [],
    locale: 'zh-CN',
    isReady: false,
  })
  const startupLocale = configureStartupChromiumLanguage(startupMock.app, 'system')
  assert.equal(startupLocale, 'en')
  assert.equal(startupMock.getLocaleCalls(), 0)
  assert.deepEqual(startupMock.appended, [{ name: 'lang', value: 'en-US' }])

  // Once ready, app.getLocale() reflects the appended --lang=en-US switch.
  startupMock.markReady()
  assert.equal(getPreferredSystemLocale(startupMock.app), 'en-US')
  assert.equal(startupMock.getLocaleCalls(), 1)
})

test('configureStartupChromiumLanguage respects explicit --lang flags via Intl matching', (context) => {
  context.after(() => {
    resetStartupChromiumLocaleForTests()
    syncRadiusLanguage('en')
  })

  // Explicit --lang=zh-CN overrides Chromium while preference stays English.
  const explicitZh = createMockApp({
    preferredSystemLanguages: ['en-US'],
    initialSwitches: { lang: 'zh-CN' },
  })
  assert.equal(configureStartupChromiumLanguage(explicitZh.app, 'en'), 'zh-CN')
  assert.deepEqual(explicitZh.appended, [])
  assert.equal(getRadiusLocale(), 'en')
  assert.equal(doesChromiumLocaleNeedRelaunch(getRadiusLocale()), true)

  // Explicit --lang=zh-Hans-SG matches zh-CN through shared Intl matching.
  resetStartupChromiumLocaleForTests()
  const explicitHans = createMockApp({
    preferredSystemLanguages: ['en-US'],
    initialSwitches: { lang: 'zh-Hans-SG' },
  })
  assert.equal(configureStartupChromiumLanguage(explicitHans.app, 'zh-CN'), 'zh-CN')
  assert.deepEqual(explicitHans.appended, [])
  assert.equal(doesChromiumLocaleNeedRelaunch(getRadiusLocale()), false)

  // Explicit --lang=zh-TW does not cross-match Simplified Chinese.
  resetStartupChromiumLocaleForTests()
  const explicitTraditional = createMockApp({
    preferredSystemLanguages: ['zh-Hans-CN'],
    initialSwitches: { lang: 'zh-TW' },
  })
  assert.equal(configureStartupChromiumLanguage(explicitTraditional.app, 'zh-CN'), 'en')
  assert.deepEqual(explicitTraditional.appended, [])
  assert.equal(doesChromiumLocaleNeedRelaunch(getRadiusLocale()), true)

  // Empty --lang switch leaves Chromium on OS system locale rather than preference.
  resetStartupChromiumLocaleForTests()
  const explicitEmpty = createMockApp({
    preferredSystemLanguages: ['en-US'],
    initialSwitches: { lang: '' },
  })
  assert.equal(configureStartupChromiumLanguage(explicitEmpty.app, 'zh-CN'), 'en')
  assert.deepEqual(explicitEmpty.appended, [])
  assert.equal(doesChromiumLocaleNeedRelaunch(getRadiusLocale()), true)
})

test('buildGeneralSettingsRows shows localized relaunch description only when Chromium locale differs from startup', (context) => {
  context.after(() => {
    resetStartupChromiumLocaleForTests()
    syncRadiusLanguage('en')
  })

  // Before startup locale is configured, no relaunch hint is shown.
  resetStartupChromiumLocaleForTests()
  assert.equal(getStartupChromiumLocale(), null)
  syncRadiusLanguage('zh-CN')
  const unconfiguredRow = buildGeneralSettingsRows(
    { ...basePreferences, language: 'zh-CN' },
    updateState,
    baseRuntime,
  ).find((row) => row.id === 'language')
  assert.equal(unconfiguredRow?.description, undefined)

  syncRadiusLanguage('en')
  const alignedRow = buildGeneralSettingsRows(
    { ...basePreferences, language: 'en' },
    updateState,
    { ...baseRuntime, chromiumLanguageNeedsRelaunch: false },
  ).find((row) => row.id === 'language')
  assert.equal(alignedRow?.description, undefined)

  syncRadiusLanguage('zh-CN')
  const switchedToZhRow = buildGeneralSettingsRows(
    { ...basePreferences, language: 'zh-CN' },
    updateState,
    { ...baseRuntime, chromiumLanguageNeedsRelaunch: true },
  ).find((row) => row.id === 'language')
  assert.equal(
    switchedToZhRow?.description,
    '重启 Radius 以更新开发者工具和内置浏览器界面。',
  )

  syncRadiusLanguage('en')
  const switchedToEnRow = buildGeneralSettingsRows(
    { ...basePreferences, language: 'en' },
    updateState,
    { ...baseRuntime, chromiumLanguageNeedsRelaunch: true },
  ).find((row) => row.id === 'language')
  assert.equal(
    switchedToEnRow?.description,
    'Restart Radius to update DevTools and built-in browser UI.',
  )
})

test('main entry configures startup Chromium --lang after runtimeHost init and before app.whenReady()', () => {
  const mainSource = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8')
  const runtimeHostIndex = mainSource.indexOf('initializeRuntimeHost(')
  const configureIndex = mainSource.indexOf('configureStartupChromiumLanguage(app, getNativeSettingsPreferences().language)')
  const whenReadyIndex = mainSource.indexOf('app.whenReady().then(')

  assert.ok(runtimeHostIndex > 0, 'expected initializeRuntimeHost call in main/index.ts')
  assert.ok(configureIndex > runtimeHostIndex, 'expected configureStartupChromiumLanguage after initializeRuntimeHost')
  assert.ok(whenReadyIndex > configureIndex, 'expected configureStartupChromiumLanguage before app.whenReady()')
})

test('property: 300 randomized OS locales, startup flags, live switches, and relaunches preserve invariants', (context) => {
  context.after(() => {
    resetStartupChromiumLocaleForTests()
    syncRadiusLanguage('en')
  })

  let seed = 0x51a7e18
  const nextInt = (bound: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % bound
  }

  const osSamples = ['en-US', 'en-GB', 'zh-CN', 'zh-Hans-US', 'zh-SG', 'zh-Hant-TW', 'zh-HK', 'ja-JP'] as const
  const preferences = ['en', 'zh-CN', 'system'] as const

  for (let run = 0; run < 300; run++) {
    resetStartupChromiumLocaleForTests()
    const osLocale = osSamples[nextInt(osSamples.length)]
    let savedPref = preferences[nextInt(preferences.length)]
    const explicitCli = nextInt(5) === 0 ? (nextInt(2) === 0 ? 'en-US' : 'zh-CN') : null

    const launch = () => {
      const mock = createMockApp({
        preferredSystemLanguages: [osLocale],
        locale: osLocale,
        isReady: false,
        ...(explicitCli ? { initialSwitches: { lang: explicitCli } } : {}),
      })
      const bootLocale = configureStartupChromiumLanguage(mock.app, savedPref)
      assert.equal(getPreferredSystemLocale(mock.app), osLocale)
      if (!explicitCli) {
        assert.equal(bootLocale, resolveRadiusLocale(savedPref, osLocale))
        assert.deepEqual(mock.appended, [{ name: 'lang', value: chromiumLangForRadiusLocale(bootLocale) }])
        assert.equal(doesChromiumLocaleNeedRelaunch(getRadiusLocale()), false)
      }
      mock.markReady()
      return mock
    }

    let current = launch()
    const steps = 2 + nextInt(5)
    for (let step = 0; step < steps; step++) {
      if (nextInt(3) === 0) {
        // Simulate app relaunch with latest savedPref
        current = launch()
      } else {
        savedPref = preferences[nextInt(preferences.length)]
        const liveLocale = syncRadiusLanguage(savedPref, getPreferredSystemLocale(current.app))
        assert.equal(liveLocale, resolveRadiusLocale(savedPref, osLocale))
        const expectedNeedRelaunch = liveLocale !== getStartupChromiumLocale()
        assert.equal(doesChromiumLocaleNeedRelaunch(liveLocale), expectedNeedRelaunch)
        const languageRow = buildGeneralSettingsRows(
          { ...basePreferences, language: savedPref },
          updateState,
          baseRuntime,
        ).find((row) => row.id === 'language')
        assert.equal(Boolean(languageRow?.description), expectedNeedRelaunch)
      }
    }
  }
})
