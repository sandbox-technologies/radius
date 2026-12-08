import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

const radiusRoot = resolve(import.meta.dirname, '..', '..')
const workspaceRoot = resolve(radiusRoot, '..')

function readRadius(path: string): string {
  return readFileSync(resolve(radiusRoot, path), 'utf8')
}

test('Radius declares its fixed product scheme synchronously before app readiness', () => {
  const main = readRadius('src/main/index.ts')
  const startup = readRadius('src/main/features/radius-webui-resource-bundles/register-scheme.ts')
  const callIndex = main.indexOf('registerRadiusWebUiSchemeBeforeReady()')
  const readyIndex = main.indexOf('app.whenReady()')

  assert.ok(callIndex >= 0, 'main must register the Radius scheme')
  assert.ok(readyIndex > callIndex, 'scheme registration must precede app.whenReady')
  assert.match(startup, /if \(app\.isReady\(\)\)/)
  assert.match(
    startup,
    /protocol\.registerSchemesAsPrivileged\(\[[\s\S]*RADIUS_WEBUI_PRIVILEGED_SCHEME[\s\S]*BROWSER_SHELL_FILE_PREVIEW_SCHEME/,
  )
})

test('early registration and generated manifests share one scheme definition', () => {
  const config = JSON.parse(
    readRadius('src/shared/radius-webui-resource-bundles/scheme.json'),
  ) as { scheme: string; privileges: Record<string, boolean> }
  const buildScript = readRadius('scripts/build-radius-webui-resources.cjs')
  const shared = readRadius('src/shared/radius-webui-resource-bundles/scheme.ts')

  assert.equal(config.scheme, 'radius')
  assert.deepEqual(config.privileges, {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    codeCache: true,
  })
  assert.match(buildScript, /radius-webui-resource-bundles'[\s\S]*'scheme\.json'/)
  assert.match(shared, /import schemeConfig from '\.\/scheme\.json'/)
})

test('normal Radius development no longer injects the production scheme contract', () => {
  const makefile = readFileSync(resolve(workspaceRoot, 'Makefile'), 'utf8')
  const devTarget = makefile.slice(
    makefile.indexOf('dev-radius:'),
    makefile.indexOf('dev-radius-local-electron:'),
  )
  assert.doesNotMatch(devTarget, /ELECTRON_EARLY_REGISTER_SCHEMES/)
})

test('Radius performance harnesses use application-owned scheme registration', () => {
  const multitabBenchmarkPath = resolve(radiusRoot, 'scripts/radius-multitab-benchmark.mjs')
  if (existsSync(multitabBenchmarkPath)) {
    const multitabBenchmark = readFileSync(multitabBenchmarkPath, 'utf8')
    assert.doesNotMatch(multitabBenchmark, /ELECTRON_EARLY_REGISTER_SCHEMES/)
  }
  const restoredSessionE2e = readRadius('test/tabs/restored-session-population-radius-e2e.test.mjs')
  assert.doesNotMatch(restoredSessionE2e, /ELECTRON_EARLY_REGISTER_SCHEMES/)
})

test('headless product and visualization acceptance remove inherited early-scheme overrides', () => {
  for (const path of ['test/native-shell/headless-radius-electron.test.mjs', 'test/chat/visualization-preview/run-electron-test.mjs']) {
    assert.match(readRadius(path), /delete env\.ELECTRON_EARLY_REGISTER_SCHEMES/)
  }
})
