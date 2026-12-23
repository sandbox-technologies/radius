import assert from 'node:assert/strict'
import test from 'node:test'
import { createSettingsRuntime } from '../../src/main/features/settings/settings-runtime-core'
import { loadSourceDeclarations } from '../helpers/source-declarations'

type Router = Awaited<ReturnType<Parameters<typeof createSettingsRuntime>[0]>>
const tick = () => new Promise<void>(resolve => setImmediate(resolve))
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function fixture() {
  const events: unknown[][] = [], errors: unknown[] = []
  const loaded = deferred<Router>()
  let loads = 0
  const router: Router = {
    configureProfileSettingsActions: handlers => { events.push(['configure', handlers]) },
    updateNativeSettingsAppearance: appearance => { events.push(['appearance', appearance]); return true },
    openSettingsWindow: options => { events.push(['open', options]); return null },
    refreshSettingsWindow: options => { events.push(['refresh', options]) },
    refreshSyncSettingsWindow: () => { events.push(['sync']) },
    refreshSettingsPreferences: () => { events.push(['preferences']) },
    connectAgentHarnessFromChat: async (...args) => { events.push(['connect', ...args]); return { status: 'not-connected' } },
    setSpaceProfileFromMenu: async (...args) => { events.push(['space', ...args]) },
    shutdownSettingsRouter: async () => { events.push(['shutdown']) },
  }
  const runtime = createSettingsRuntime(() => { loads++; return loaded.promise }, error => errors.push(error))
  const handlers: Parameters<Router['configureProfileSettingsActions']>[0] = {
    getFocusedProfileId: () => 'profile', openProfileWindow() {}, openUrlInProfile() {},
    createProfile: () => null, renameProfile: () => null, deleteProfile: () => null,
    setDefaultProfile: () => null, setProfileColor: () => null, importChromeProfile() {},
  }
  return { runtime, router, loaded, handlers, events, errors, loads: () => loads }
}

test('boot configuration, appearance, notifications and shutdown never import unused Settings', async () => {
  const f = fixture()
  f.runtime.configureProfileSettingsActions(f.handlers)
  assert.equal(f.runtime.updateNativeSettingsAppearance({ preference: 'dark', resolvedTheme: 'dark', revision: 1 }), false)
  f.runtime.refreshSettingsWindow({ section: 'profiles' })
  f.runtime.refreshSyncSettingsWindow()
  f.runtime.refreshSettingsPreferences()
  await f.runtime.shutdownSettingsRouter()
  assert.equal(f.loads(), 0)
  assert.deepEqual(f.events, [])
  await assert.rejects(f.runtime.openSettingsWindow(), /disposed/)
  assert.equal(f.loads(), 0)
})

test('first-use imports once; latest configuration precedes ordered commands and queued notifications', async () => {
  const f = fixture()
  const first = f.runtime.openSettingsWindow({ section: 'profiles' })
  const second = f.runtime.connectAgentHarnessFromChat('codex-bridge', 'check')
  const third = f.runtime.setSpaceProfileFromMenu('space', 'profile')
  f.runtime.refreshSettingsWindow({ section: 'sync' })
  f.runtime.configureProfileSettingsActions(f.handlers)
  f.runtime.updateNativeSettingsAppearance({ preference: 'light', resolvedTheme: 'light', revision: 1 })
  const latest = { preference: 'dark', resolvedTheme: 'dark', revision: 2 } as const
  f.runtime.updateNativeSettingsAppearance(latest)
  await tick()
  assert.equal(f.loads(), 1)
  assert.deepEqual(f.events, [])
  f.loaded.resolve(f.router)
  assert.deepEqual(await Promise.all([first, second, third]), [null, { status: 'not-connected' }, undefined])
  assert.deepEqual(f.events, [
    ['configure', f.handlers], ['appearance', latest], ['open', { section: 'profiles' }],
    ['connect', 'codex-bridge', 'check'], ['space', 'space', 'profile'], ['refresh', { section: 'sync' }],
  ])
  f.runtime.refreshSettingsPreferences()
  assert.deepEqual(f.events.at(-1), ['preferences'], 'loaded notification is synchronous')
  const shutdown = f.runtime.shutdownSettingsRouter()
  assert.equal(f.runtime.shutdownSettingsRouter(), shutdown)
  await shutdown
  f.runtime.refreshSyncSettingsWindow()
  assert.deepEqual(f.events.at(-1), ['shutdown'])
})

test('quit while the import is pending suppresses commands and disposes the loaded module once', async () => {
  const f = fixture()
  const open = f.runtime.openSettingsWindow()
  const check = f.runtime.connectAgentHarnessFromChat('codex-bridge', 'check')
  f.runtime.refreshSettingsPreferences()
  f.runtime.configureProfileSettingsActions(f.handlers)
  const shutdown = f.runtime.shutdownSettingsRouter()
  f.loaded.resolve(f.router)
  await assert.rejects(open, /disposed/)
  await assert.rejects(check, /disposed/)
  await shutdown
  assert.deepEqual(f.events, [['shutdown']])
})

test('import failure reaches IPC and ignored menu calls without retrying side effects', async () => {
  const f = fixture()
  const failure = new Error('fixture import failure')
  const open = f.runtime.openSettingsWindow()
  f.loaded.reject(failure)
  await assert.rejects(open, error => error === failure)
  // Intentionally ignored, as in a native menu callback; the reporter handles it.
  void f.runtime.openSettingsWindow()
  await tick()
  assert.equal(f.loads(), 1)
  assert.deepEqual(f.errors, [failure, failure])
  assert.deepEqual(f.events, [])
  await assert.rejects(f.runtime.shutdownSettingsRouter(), error => error === failure)
})

test('action failure is not replayed and does not poison unrelated commands', async () => {
  const f = fixture()
  const failure = new Error('fixture action failure')
  f.router.setSpaceProfileFromMenu = async () => { f.events.push(['attempt']); throw failure }
  f.loaded.resolve(f.router)
  await assert.rejects(f.runtime.setSpaceProfileFromMenu('space', 'profile'), error => error === failure)
  await f.runtime.openSettingsWindow()
  assert.deepEqual(f.events, [['attempt'], ['open', undefined]])
  assert.deepEqual(f.errors, [failure])
  assert.equal(f.loads(), 1)
  await f.runtime.shutdownSettingsRouter()
})

test('refreshing an unopened or closed Settings router never creates a presenter or watcher', () => {
  const router = loadSourceDeclarations('src/main/features/settings/settings-router.ts', [
    'macPresenter', 'latestMacOptions', 'refreshSettingsWindow',
  ], { process: { platform: 'darwin' } })
  assert.equal(router.refreshSettingsWindow({ section: 'profiles' }), undefined)
  assert.equal(router.macPresenter, null)
  assert.equal(router.latestMacOptions, undefined)
})

test('a loaded router whose configuration fails still receives shutdown', async () => {
  const f = fixture()
  const failure = new Error('fixture configuration failure')
  f.router.configureProfileSettingsActions = () => { throw failure }
  f.runtime.configureProfileSettingsActions(f.handlers)
  f.loaded.resolve(f.router)
  await assert.rejects(f.runtime.openSettingsWindow(), error => error === failure)
  await f.runtime.shutdownSettingsRouter()
  assert.deepEqual(f.events, [['shutdown']])
})

test('connectAgentHarnessFromChat forwards projectPath and honors project environment without global auth broadcast', async () => {
  const f = fixture()
  const forwarded = f.runtime.connectAgentHarnessFromChat('pi-acp', 'check', '/tmp/project-a')
  f.loaded.resolve(f.router)
  assert.deepEqual(await forwarded, { status: 'not-connected' })
  assert.deepEqual(f.events, [['connect', 'pi-acp', 'check', '/tmp/project-a']])
  await f.runtime.shutdownSettingsRouter()

  const statusCalls: Array<{ provider: string; input: Record<string, unknown> }> = []
  let broadcastCount = 0
  const router = loadSourceDeclarations('src/main/features/settings/settings-router.ts', [
    'resolveProjectEnvironmentForAuthCheck',
    'connectAgentHarnessFromChat',
  ], {
    CHAT_HARNESS_SIGN_IN_REPLY_WAIT_MS: 4_000,
    getAgentHarnessSetupLane: () => ({
      config: { id: 'pi-acp', runtimeProvider: 'pi-acp', setupLanes: [] },
    }),
    getNativeSettingsPreferences: () => ({ agentHarnessActiveSetupLanes: {} }),
    resolveSourceProjectPathForWorkspace: (projectPath: string) => `${projectPath}/resolved`,
    getProjectSettingsEnvironment: (projectPath: string) => {
      if (projectPath === '/missing/resolved') throw new Error('Project folder was not found.')
      return projectPath === '/project-with-secret/resolved'
        ? { ANTHROPIC_API_KEY: 'sk-ant-project-only' }
        : {}
    },
    getRuntimeManagedAgentAuthStatus: async (provider: string, input: Record<string, unknown>) => {
      statusCalls.push({ provider, input })
      const env = input.environment as Record<string, string> | undefined
      return { connected: Boolean(env?.ANTHROPIC_API_KEY) }
    },
    emitAgentAuthChanged: () => { broadcastCount += 1 },
  })

  const projectResult = await router.connectAgentHarnessFromChat('pi-acp', 'check', '/project-with-secret')
  assert.deepEqual(projectResult, { status: 'connected' })
  assert.equal(broadcastCount, 0)
  assert.deepEqual(statusCalls, [
    { provider: 'pi-acp', input: {} },
    { provider: 'pi-acp', input: { environment: { ANTHROPIC_API_KEY: 'sk-ant-project-only' } } },
  ])

  const missingResult = await router.connectAgentHarnessFromChat('pi-acp', 'check', '/missing')
  assert.deepEqual(missingResult, { status: 'not-connected' })
  assert.equal(broadcastCount, 0)
})

test('registerAgentAuthIpcHandlers forwards trimmed projectPath for local project checks', async () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const connectCalls: unknown[][] = []
  const authService = loadSourceDeclarations('src/main/lib/agent-auth/agent-auth-service.ts', [
    'registered',
    'registerAgentAuthIpcHandlers',
  ], {
    AGENT_AUTH_GET_STATUSES_CHANNEL: 'get-statuses',
    AGENT_AUTH_CONNECT_HARNESS_CHANNEL: 'connect-harness',
    getAgentAuthStatuses: async () => ({}),
    remoteProjectOf: (projectPath: string) => projectPath === '/remote/project',
    ipcMain: {
      handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
        handlers.set(channel, handler)
      },
    },
  })

  authService.registerAgentAuthIpcHandlers({
    connectHarness: async (...args: unknown[]) => {
      connectCalls.push(args)
      return { status: 'connected' }
    },
  })

  const connectHandler = handlers.get('connect-harness')
  assert.ok(connectHandler)
  assert.deepEqual(
    await connectHandler({}, { provider: 'pi-acp', mode: 'check', projectPath: ' /local/project ' }),
    { status: 'connected' },
  )
  assert.deepEqual(connectCalls, [['pi-acp', 'check', '/local/project']])

  assert.deepEqual(
    await connectHandler({}, { provider: 'pi-acp', mode: 'check', projectPath: '/remote/project' }),
    { status: 'connected' },
  )
  assert.equal(connectCalls.length, 1)
})
