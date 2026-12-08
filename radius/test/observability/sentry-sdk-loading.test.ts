import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { transformSync } = createRequire(require.resolve('tsx/package.json'))('esbuild')
const { code } = transformSync(readFileSync(new URL('../../src/main/lib/observability/sentry-runtime.ts', import.meta.url), 'utf8'), {
  loader: 'ts', format: 'cjs', define: { 'import.meta.url': JSON.stringify(import.meta.url) },
})

function fixture(options: { disabled?: boolean; enabled?: boolean; failLoad?: boolean } = {}) {
  const events: string[] = [], handlers = new Map<string, () => unknown>()
  let ready = false, loads = 0
  const sdk = {
    IPCMode: { Both: 3 },
    init(settings: Record<string, unknown>) {
      assert.equal(ready, false, 'enabled protocol/crash startup must remain before app.ready')
      assert.equal(settings.ipcMode, 3)
      events.push('init')
    },
    setTags: () => {}, setTag: () => {},
    startupTracingIntegration: () => ({}),
  }
  const loadSdk = (name: string) => {
    assert.equal(name, '@sentry/electron/main')
    loads++
    if (options.failLoad) throw Error('SDK unavailable')
    return sdk
  }
  const dependencies: Record<string, unknown> = {
    '@inspector/observability': {},
    '@shared/observability/operational-warnings': { installOperationalWarningReporter: () => {}, inDiagnosticCohort: () => false },
    './ingestion-health': { installIngestionHealth: () => {} },
    './runtime-health': { startRuntimeHealth: () => {} },
    './sentry-session-protocol': { installSentrySessionProtocol: () => events.push('protocol') },
    './telemetry-switch': { telemetryDisabled: () => options.disabled === true },
    './sentry-diagnostic-state': { readSentryDiagnosticUser: () => null, writeSentryDiagnosticUser: () => {} },
    'node:module': { createRequire: () => loadSdk },
    electron: { app: { isPackaged: true, getPath: () => '/fixture', getVersion: () => '1.0.0', whenReady: () => Promise.resolve() },
      BrowserWindow: { getAllWindows: () => [] }, ipcMain: { handle: (name: string, callback: () => unknown) => handlers.set(name, callback) } },
    '@shared/observability/sentry-config': { readRadiusBrowserSentryDsn: () => 'https://public@sentry.invalid/1',
      shouldEnableRadiusBrowserSentry: () => options.enabled !== false, buildRadiusBrowserSentryTags: () => ({}),
      buildRadiusBrowserSentryRelease: () => 'fixture', getRadiusBrowserSentryEnvironment: () => 'fixture', RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_MAIN: [] },
    '@main/lib/build-metadata': { getRadiusBrowserBuildMetadata: () => ({}) },
    '@main/lib/install-id': { getInstallId: () => 'fixture' },
    '@main/features/profiles/registry/profile-registry': {},
    '@shared/observability/sentry-diagnostics': { isFullSentryDiagnosticsUser: () => false,
      SENTRY_DIAGNOSTICS_GET_STATE_CHANNEL: 'diagnostics', SENTRY_DIAGNOSTICS_CHANGED_EVENT: 'changed' },
  }
  const module = { exports: {} as {
    initSentryMain(): void; isSentryMainEnabled(): boolean
    setSentryDiagnosticUser(user: null): void
    withSentryMain<T>(callback: (value: typeof sdk) => T): T | undefined
  } }
  vm.runInNewContext(code, { module, exports: module.exports,
    console: { warn: () => events.push('warning') }, process: { env: {} },
    require: (name: string) => {
      if (name === '@sentry/electron/main') return loadSdk(name)
      if (!(name in dependencies)) throw Error(`Unexpected dependency ${name}`)
      return dependencies[name]
    },
  })
  return { runtime: module.exports, events, sdk, handlers, loads: () => loads, ready: () => { ready = true } }
}

for (const options of [{ disabled: true }, { enabled: false }]) {
  test(`disabled/ineligible telemetry never loads SDK even after diagnostics and readiness (${JSON.stringify(options)})`, () => {
    const f = fixture(options)
    assert.equal(f.loads(), 0, 'module evaluation must not import the SDK')
    assert.equal(f.runtime.withSentryMain(() => assert.fail('not initialized')), undefined)
    f.runtime.initSentryMain(); f.runtime.initSentryMain()
    f.ready(); f.runtime.setSentryDiagnosticUser(null)
    assert.equal(f.runtime.isSentryMainEnabled(), false)
    assert.equal(f.handlers.size, 1)
    assert.equal(f.handlers.get('diagnostics')?.(), false)
    assert.equal(f.loads(), 0)
  })
}

test('enabled instrumentation loads once synchronously and preserves the early protocol and SDK identity', () => {
  const f = fixture()
  assert.equal(f.loads(), 0)
  f.runtime.initSentryMain()
  assert.deepEqual(f.events, ['init', 'protocol'])
  assert.equal(f.runtime.isSentryMainEnabled(), true)
  assert.equal(f.runtime.withSentryMain(value => value), f.sdk)
  f.ready(); f.runtime.initSentryMain(); f.runtime.setSentryDiagnosticUser(null)
  assert.equal(f.loads(), 1)
})

test('SDK load failure is reported and leaves observability disabled without retrying application work', () => {
  const f = fixture({ failLoad: true })
  f.runtime.initSentryMain(); f.runtime.initSentryMain()
  assert.equal(f.loads(), 1)
  assert.equal(f.runtime.isSentryMainEnabled(), false)
  assert.deepEqual(f.events, ['warning'])
  assert.equal(f.runtime.withSentryMain(() => assert.fail('failed SDK cannot execute adapters')), undefined)
})
