import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import test from 'node:test'
import { createWorkOSClientLoader } from '../../src/main/lib/workos-auth/client-loader'

test('WorkOS construction is demand-driven and concurrent URL operations share one client', async () => {
  let loads = 0
  const get = createWorkOSClientLoader('client_fixture', async () => { loads++; return import('@workos-inc/node') })
  assert.equal(loads, 0)
  const first = get(), second = get()
  assert.equal(first, second)
  const client = await first
  assert.equal(loads, 1)
  const { codeVerifier, codeChallenge } = await client.pkce.generate()
  assert.ok(codeVerifier.length >= 43)
  assert.ok(codeChallenge.length >= 43)
  assert.equal(await get(), client)
})

test('failed SDK initialization remains explicit without retry or request replay', async () => {
  let loads = 0
  const get = createWorkOSClientLoader('client_fixture', async () => { loads++; throw Error('SDK unavailable') })
  await assert.rejects(get(), /SDK unavailable/)
  await assert.rejects(get(), /SDK unavailable/)
  assert.equal(loads, 1)
})

test('real auth module retains cached sessions and PKCE/logout URL contracts across first use', async () => {
  const require = createRequire(import.meta.url)
  const { transformSync } = createRequire(require.resolve('tsx/package.json'))('esbuild')
  const { code } = transformSync(readFileSync(new URL('../../src/main/lib/workos-auth/auth.ts', import.meta.url), 'utf8'), {
    loader: 'ts', format: 'cjs', define: { 'import.meta': JSON.stringify({ env: {
      MAIN_VITE_WORKOS_CLIENT_ID: 'client_fixture', MAIN_VITE_INSPECTOR_API_BASE_URL: 'https://auth.invalid',
    } }) },
  })
  let loads = 0
  let state: { session: unknown; pkce: Record<string, string> | null } = { session: null, pkce: null }
  const dependencies: Record<string, unknown> = {
    electron: { net: { fetch: () => assert.fail('URL generation must not make a request') } },
    '@main/lib/observability/operation': {},
    './client-loader': { createWorkOSClientLoader: (id: string) => createWorkOSClientLoader(id, async () => { loads++; return import('@workos-inc/node') }) },
    './callback-url': {}, './protocol': { WORKOS_AUTH_REDIRECT_URI: 'radius-auth://callback' },
    './debug': { workOSAuthDebug: () => {} },
    '../observability/sentry-platform': { captureMainException: () => {} },
    '../storage/secure-json-store-errors': { SecureJsonStoreTransientCryptoError: class extends Error {} },
    '../storage/secure-json-store': { SecureJsonStore: class {
      async load() { return state }
      async save(next: typeof state) { state = next }
      async clear() { state = { session: null, pkce: null } }
    } },
  }
  const module = { exports: {} as {
    getSession(): Promise<{ authenticated: boolean }>
    getSignInUrl(input: { provider: string; loginHint: string }): Promise<string>
    getLogoutUrl(id: string, returnTo?: string): Promise<string>
  } }
  vm.runInNewContext(code, { module, exports: module.exports, console, Buffer, URL,
    process: { platform: process.platform, env: {} },
    require: (name: string) => name in dependencies ? dependencies[name] : require(name),
  })
  assert.equal((await module.exports.getSession()).authenticated, false)
  assert.equal(loads, 0)
  const authorization = new URL(await module.exports.getSignInUrl({ provider: 'GitHubOAuth', loginHint: 'fixture@example.invalid' }))
  assert.equal(loads, 1)
  assert.equal(authorization.searchParams.get('client_id'), 'client_fixture')
  assert.equal(authorization.searchParams.get('redirect_uri'), 'radius-auth://callback')
  assert.equal(authorization.searchParams.get('provider'), 'GitHubOAuth')
  assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(authorization.searchParams.get('state'), state.pkce?.state)
  assert.ok(state.pkce?.codeVerifier)
  const logout = new URL(await module.exports.getLogoutUrl('session_fixture', authorization.href))
  assert.equal(logout.searchParams.get('session_id'), 'session_fixture')
  assert.equal(logout.searchParams.get('return_to'), authorization.href)
  assert.equal(loads, 1)
})
