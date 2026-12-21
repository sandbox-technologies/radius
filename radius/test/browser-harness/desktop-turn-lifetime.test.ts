import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

const path = '../../src/main/lib/chat/chat-turn-runtime.ts'
const source = readFileSync(new URL(path, import.meta.url), 'utf8')
const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
const declarations = ast.statements.filter(node => ts.isFunctionDeclaration(node)
  && ['onEffect', 'releaseControl', 'onDaemonDisconnect'].includes(node.name?.text ?? ''))
assert.equal(declarations.length, 3)
const script = ts.transpileModule(declarations.map(node => node.getText(ast)).join('\n'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

test('desktop releases only the ended turn and detaches surviving cursor on disconnect', async () => {
  const calls: string[] = []
  const controls = new Map()
  const origins = new Map(['a', 'b'].map(id => [id, { sender: { isDestroyed: () => false } }] as const))
  const api = {} as { onEffect: (effect: unknown) => void; onDaemonDisconnect: () => void }
  const record = (action: string) => ({ turnId }: { turnId: string }) => calls.push(action + ':' + turnId)
  type Context = { controlLease: { turnId: string } }
  vm.runInNewContext(script, {
    exports: api, origins, controls, takenOverTurnIds: new Set(), withSentryMain() {},
    setInterval: () => ({}), clearInterval: () => {},
    adoptBrowserHarnessControlLease: record('adopt'), releaseBrowserHarnessControlLease: record('release'),
    registerBrowserHarnessCursorTurn: record('register'), unregisterBrowserHarnessCursorTurn: record('unregister'),
    setBrowserHarnessCursorLabel: record('label'),
    browserSessions: { peek: () => ({
      releaseAgentControlledTabsAtTurnEnd: async (context: Context) => record('tabs')(context.controlLease),
    }) },
    agentTabsController: { releaseOwner: (context: Context) => record('owner')(context.controlLease) },
    chatTurnTelemetryRecorder: { abandonTurn() {} }, chatTurnSentryRecorder: { finish() {} },
  })
  for (const requestId of ['a', 'b']) {
    const context = { controlLease: { requestId, turnId: 'turn-' + requestId } }
    api.onEffect({ type: 'started', context })
    api.onEffect({ type: 'started', context })
  }
  assert.deepEqual(calls.splice(0), ['adopt:turn-a', 'register:turn-a', 'adopt:turn-b', 'register:turn-b'])
  api.onEffect({ type: 'ended', requestId: 'unrelated', ok: true })
  api.onEffect({ type: 'ended', requestId: 'a', ok: false })
  api.onEffect({ type: 'ended', requestId: 'a', ok: false })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls.splice(0), ['unregister:turn-a', 'release:turn-a', 'tabs:turn-a', 'owner:turn-a'])
  assert.deepEqual([...controls.keys()], ['turn-b'])
  api.onEffect({ type: 'cursor', turnId: 'turn-b', label: 'Next step' })
  api.onDaemonDisconnect()
  assert.deepEqual(calls, ['label:turn-b', 'unregister:turn-b', 'release:turn-b'])
  assert.equal(controls.size, 0)
  assert.equal(origins.size, 0)
})

test('a user takeover survives the daemon reconnecting and re-announcing the turn', () => {
  const adopted: string[] = []
  const registered: string[] = []
  const api = {} as { onEffect: (effect: unknown) => void; onDaemonDisconnect: () => void }
  const takenOverTurnIds = new Set<string>()
  vm.runInNewContext(script, {
    exports: api, controls: new Map(), takenOverTurnIds, withSentryMain() {},
    origins: { get: () => ({ sender: { isDestroyed: () => false } }), clear() {}, delete() {} },
    setInterval: () => ({}), clearInterval() {},
    adoptBrowserHarnessControlLease: (lease: { turnId: string }, _: string, state: string) => adopted.push(lease.turnId + ':' + state),
    registerBrowserHarnessCursorTurn: (lease: { turnId: string }) => registered.push(lease.turnId),
    releaseBrowserHarnessControlLease() {}, unregisterBrowserHarnessCursorTurn() {},
    chatTurnTelemetryRecorder: { abandonTurn() {} }, chatTurnSentryRecorder: { finish() {} },
  })
  const started = (id: string, takenOver?: boolean) =>
    ({ type: 'started', context: { controlLease: { requestId: id, turnId: id } }, takenOver })
  api.onEffect(started('a'))
  takenOverTurnIds.add('a')
  api.onDaemonDisconnect()
  api.onEffect(started('a'))
  // After an app restart only the daemon remembers the takeover.
  api.onEffect(started('b', true))
  assert.deepEqual(adopted, ['a:active', 'a:user-takeover', 'b:user-takeover'])
  assert.deepEqual(registered, ['a'])
})

const runtimeScript = ts.transpileModule(source.slice(source.indexOf('export const chatTurnService')), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

for (const stop of ['cancelTurn', 'cancelConversation', 'stopProject'] as const) {
  test(`${stop} catches a retry accepted after stop`, async () => {
    const calls: string[] = []
    let accept!: () => void
    let sent!: () => void
    const started = new Promise<void>(resolve => { sent = resolve })
    const api = {} as { chatTurnService: typeof import('../../src/main/lib/chat/chat-turn-runtime').chatTurnService }
    vm.runInNewContext(runtimeScript, {
      exports: api, preparing: new Map(), origins: new Map(), app: {}, process: { env: {} },
      resolveRuntimeCwd: () => '/project', isPathWithinWorkspace: (a: string, b: string) => a === b,
      harnessProviderForRuntimeModel: () => 'claude', blockedWorkspaceActivity: () => false,
      getRuntimeManagedAgentSecretValuesForTurn: async () => [], loadRadiusProductSkillRuntimeContext: async () => {},
      resolveSkillMentionPaths: async () => {}, attachTabContextForTurn: async () => {},
      environment: () => ({}), shouldRecordChatTelemetry: () => false,
      getNativeSettingsPreferences: () => ({}), isPrivateBrowsingProfileId: () => false,
      async call(method: string, arg: { requestId?: string }) {
        calls.push(method)
        if (method === 'cancelTurn') assert.equal(arg.requestId, 'retry')
        if (method === 'startTurn') {
          sent()
          await new Promise<void>(resolve => { accept = resolve })
          return { ok: true, requestId: 'retry' }
        }
      },
    })
    const service = api.chatTurnService
    const result = service.startTurn({
      requestId: 'retry', conversationId: 'chat', context: { runtime: {}, identity: {} }, request: {},
    } as Parameters<typeof service.startTurn>[0], {} as Parameters<typeof service.startTurn>[1])
    await started
    const stopping = stop === 'stopProject' ? service.stopProject('/project')
      : stop === 'cancelTurn' ? service.cancelTurn({ requestId: 'retry' }) : service.cancelConversation('chat')
    assert.ok(!calls.includes('stopProject'))
    accept()
    await assert.rejects(result, /Cancelled during startup/)
    await stopping
    assert.deepEqual(calls, stop === 'stopProject'
      ? ['startTurn', 'cancelTurn', 'stopProject'] : ['startTurn', stop, 'cancelTurn'])
  })
}
