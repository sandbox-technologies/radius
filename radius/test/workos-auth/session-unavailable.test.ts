import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { SecureJsonStoreTransientCryptoError } from '../../src/main/lib/storage/secure-json-store-errors'
import type { BrowserShellWorkOSAuthSession } from '../../src/shared/workos-auth/contracts'

const require = createRequire(import.meta.url)
const { transformSync } = createRequire(require.resolve('tsx/package.json'))('esbuild')

test('strict session reads distinguish temporary Keychain failures from confirmed sign-out', async () => {
  const failure = new SecureJsonStoreTransientCryptoError('Keychain locked')
  let unavailable = true
  let storedSession: Record<string, unknown> | null = null
  const { code } = transformSync(readFileSync(new URL('../../src/main/lib/workos-auth/auth.ts', import.meta.url), 'utf8'), {
    loader: 'ts', format: 'cjs',
    define: { 'import.meta': JSON.stringify({ env: {
      MAIN_VITE_WORKOS_CLIENT_ID: 'test-client',
      MAIN_VITE_INSPECTOR_API_BASE_URL: 'https://auth.invalid',
    } }) },
  })
  const module = { exports: {} as { getSession(options?: { rejectIfUnavailable?: boolean }): Promise<BrowserShellWorkOSAuthSession> } }
  const dependencies: Record<string, unknown> = {
    electron: { net: {} },
    '@main/lib/observability/operation': {},
    './client-loader': { createWorkOSClientLoader: () => () => assert.fail('Cached session reads must not load WorkOS') },
    './callback-url': {},
    './protocol': {},
    './debug': { workOSAuthDebug: () => {} },
    '@main/lib/observability/operation': {
      observeOperation: (_opts: unknown, fn: () => unknown) => fn(),
      ownedServiceTraceHeaders: () => ({}),
    },
    '../observability/sentry-platform': { captureMainException: () => {} },
    '../storage/secure-json-store-errors': { SecureJsonStoreTransientCryptoError },
    '../storage/secure-json-store': { SecureJsonStore: class {
      async load() {
        if (unavailable) throw failure
        return { session: storedSession, pkce: null }
      }
    } },
  }
  runInNewContext(code, {
    module, exports: module.exports, console, process: { platform: process.platform, env: {} },
    require: (name: string) => name in dependencies ? dependencies[name] : require(name),
  })

  assert.equal((await module.exports.getSession()).authenticated, false, 'existing UI callers keep their fallback')
  await assert.rejects(module.exports.getSession({ rejectIfUnavailable: true }), (error) => error === failure)
  unavailable = false
  storedSession = {
    accessToken: 'test-access', refreshToken: 'test-refresh', sessionId: 'test-session',
    expiresAt: Date.now() + 60_000, user: { id: 'user_01TESTDIAGNOSTIC0000000000' },
  }
  assert.equal((await module.exports.getSession({ rejectIfUnavailable: true })).user?.id, 'user_01TESTDIAGNOSTIC0000000000')
  storedSession = null
  assert.equal((await module.exports.getSession({ rejectIfUnavailable: true })).authenticated, false, 'a successful empty read confirms sign-out')
})
