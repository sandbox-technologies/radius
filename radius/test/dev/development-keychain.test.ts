import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { configureDevelopmentKeychain } from '../../src/main/lib/development-keychain.ts'

const { resolveDevElectronCliArgs } = createRequire(import.meta.url)('../../scripts/launch-electron.cjs')

function runtime(isPackaged = false, existing = false) {
  const switches = new Set(existing ? ['use-mock-keychain'] : [])
  const appended: string[] = []
  return { isPackaged, switches, appended, commandLine: {
    hasSwitch: (name: string) => switches.has(name),
    appendSwitch: (name: string) => { switches.add(name); appended.push(name) },
  } }
}

test('direct macOS dev starts get mock Keychain mode before encryption initializes', () => {
  const app = runtime()
  configureDevelopmentKeychain(app, {}, 'darwin')
  assert.deepEqual(app.appended, ['use-mock-keychain'])
  configureDevelopmentKeychain(app, {}, 'darwin')
  assert.equal(app.appended.length, 1)

  const source = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8')
  const configureAt = source.indexOf('configureDevelopmentKeychain(app, process.env, process.platform)')
  assert.ok(configureAt > 0)
  assert.ok(configureAt < source.indexOf('registerRadiusWebUiSchemeBeforeReady()'))
  assert.ok(configureAt < source.indexOf('app.whenReady()'))
})

test('packaged builds and non-macOS platforms retain their real encryption configuration', () => {
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    for (const setting of [undefined, '1', '0']) {
      const packaged = runtime(true)
      configureDevelopmentKeychain(packaged, { RADIUS_DEV_USE_MOCK_KEYCHAIN: setting }, platform)
      assert.equal(packaged.appended.length, 0)
    }
    if (platform !== 'darwin') {
      const dev = runtime()
      configureDevelopmentKeychain(dev, {}, platform)
      assert.equal(dev.appended.length, 0)
    }
  }
})

test('runtime policy matches the dev launcher and preserves deliberate opt-outs', () => {
  for (const setting of [undefined, '', '1', 'true', '0', 'false', 'NO', ' off ']) {
    const env = { RADIUS_DEV_USE_MOCK_KEYCHAIN: setting }
    const app = runtime()
    configureDevelopmentKeychain(app, env, 'darwin')
    assert.deepEqual(app.appended.map(name => `--${name}`), resolveDevElectronCliArgs(env, 'darwin'))
  }
  const app = runtime(false, true)
  configureDevelopmentKeychain(app, {}, 'darwin')
  assert.equal(app.appended.length, 0)
})
