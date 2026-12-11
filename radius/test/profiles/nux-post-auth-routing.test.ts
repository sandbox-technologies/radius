import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const ts: typeof import('typescript') = createRequire(import.meta.url)('typescript')
const main = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8')
const controller = readFileSync(new URL('../../native/macos-settings/src/controllers/nux/nux_window_controller.inc.mm', import.meta.url), 'utf8')
const start = readFileSync(new URL('../../native/macos-settings/src/controllers/nux/nux_settings_start.inc.mm', import.meta.url), 'utf8')
const finish = readFileSync(new URL('../../native/macos-settings/src/controllers/nux/nux_settings_finish.inc.mm', import.meta.url), 'utf8')
const ast = ts.createSourceFile('main.ts', main, ts.ScriptTarget.Latest, true)
const route = ast.statements.find((node): node is import('typescript').FunctionDeclaration =>
  ts.isFunctionDeclaration(node) && node.name?.text === 'showNativeNuxAgentAfterAuth')
assert.ok(route)

function harness(updated = true) {
  const events: unknown[] = []
  const exports: Record<string, (...args: unknown[]) => unknown> = {}
  const js = ts.transpileModule(`export ${route!.getText(ast)}`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  runInNewContext(js, {
    exports,
    nativeNuxSkip: { requested: () => false },
    startupNativeNuxAuthOnly: false,
    nativeNuxFirstName: () => 'Alex', nativeNuxLastName: () => 'Example',
    nativeNuxAgentHarnesses: () => [{ id: 'openai-codex' }],
  })
  return {
    events,
    complete: (authenticated: boolean) => exports.showNativeNuxAgentAfterAuth({
      updateNuxWindow: (payload: unknown) => { events.push(JSON.parse(JSON.stringify(payload))); return updated },
      focusNuxWindow: () => { events.push('focus'); return true },
    }, { authenticated }),
  }
}

test('successful auth directly presents agents without an account-ready click', () => {
  const h = harness(); h.complete(true)
  assert.deepEqual(h.events, [{ phase: 'subscription', accountAuthenticated: true, firstName: 'Alex', lastName: 'Example',
    agentHarnesses: [{ id: 'openai-codex' }], busy: false }, 'focus'])
})

test('successful auth honors an earlier global Skip only after the auth callback finishes', async () => {
  const events: string[] = []
  const exports: Record<string, (...args: unknown[]) => unknown> = {}
  runInNewContext(ts.transpileModule(`export ${route!.getText(ast)}`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, startupNativeNuxAuthOnly: false, nativeNuxSkip: { requested: () => true, request: () => { events.push('skip') } } })
  exports.showNativeNuxAgentAfterAuth({ updateNuxWindow: () => assert.fail('optional agents not shown') }, { authenticated: true })
  assert.deepEqual(events, [])
  await Promise.resolve()
  assert.deepEqual(events, ['skip'])
})

test('returning native auth completes the existing browser instead of restarting optional setup', () => {
  const exports: Record<string, (...args: unknown[]) => unknown> = {}
  let completed = 0
  runInNewContext(ts.transpileModule(`export ${route!.getText(ast)}`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, startupNativeNuxAuthOnly: true, completeStartupNativeNuxInBrowserWindow: () => { completed++ } })
  const bridge = { updateNuxWindow: () => assert.fail('returning user must not see agents setup') }
  exports.showNativeNuxAgentAfterAuth(bridge, { authenticated: false });assert.equal(completed, 0)
  exports.showNativeNuxAgentAfterAuth(bridge, { authenticated: true });assert.equal(completed, 1)
})

test('unauthenticated and rejected native updates cannot advance/focus a new window', () => {
  const unauthenticated = harness(); unauthenticated.complete(false)
  assert.deepEqual(unauthenticated.events, [])
  const absent = harness(false); absent.complete(true)
  assert.equal(absent.events.length, 1)
  assert.equal((absent.events[0] as { phase: string }).phase, 'subscription')
})

test('password, verification and OAuth success branches all use the guarded direct route', () => {
  const calls: string[] = []
  const visit = (node: import('typescript').Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === 'showNativeNuxAgentAfterAuth') {
      let parent: import('typescript').Node | undefined = node.parent
      let guarded = false
      while (parent && !ts.isFunctionDeclaration(parent)) {
        if (ts.isIfStatement(parent) && parent.expression.getText(ast).includes('result.success')) guarded = true
        parent = parent.parent
      }
      assert.ok(guarded, 'Only a successful auth result reaches the agent route')
      assert.ok(parent && ts.isFunctionDeclaration(parent))
      calls.push(parent.name!.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.deepEqual(calls.sort(), ['applyNativeNuxOAuthResult', 'handleNativeNuxPasswordAuth', 'handleNativeNuxVerifyEmail', 'restoreNativeNuxOAuthCallback'].sort())
  assert.doesNotMatch(main, /phase: 'welcome'/)
})

test('relaunch callbacks route success and verification to the mounted native onboarding window', () => {
  const handlers = ['restoreNativeNuxOAuthCallback', 'showNativeNuxOAuthEmailVerification']
    .map(name => {
      const handler = ast.statements.find((node): node is import('typescript').FunctionDeclaration =>
        ts.isFunctionDeclaration(node) && node.name?.text === name)
      assert.ok(handler)
      return `export ${handler.getText(ast)}`
    })
  const exports: Record<string, (...args: unknown[]) => unknown> = {}
  const events: unknown[] = []
  const state = {
    exports,
    startupNativeNuxInProgress: false,
    startupNativeNuxAuthOnly: true,
    startupNativeNuxBrowserWindow: { isDestroyed: () => false },
    nativeNuxPendingEmailVerification: null,
    nativeNuxAnalytics: { markAuthenticated: () => events.push('authenticated') },
    createMacNativeSettingsBridge: () => ({
      updateNuxWindow: (data: unknown) => events.push(structuredClone(data)),
      focusNuxWindow: () => events.push('focus'),
    }),
    showNativeNuxAgentAfterAuth: (_bridge: unknown, session: unknown) => events.push(session),
  }
  runInNewContext(ts.transpileModule(handlers.join('\n'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, state)

  const restoredSession = { authenticated: true }
  const success = { success: true, session: restoredSession }
  assert.equal(exports.restoreNativeNuxOAuthCallback(success), false)
  state.startupNativeNuxInProgress = true
  assert.equal(exports.restoreNativeNuxOAuthCallback(success), true)
  assert.deepEqual(events.splice(0), ['authenticated', restoredSession])

  const verification = { email: 'test@example.test', pendingAuthenticationToken: 'test-token' }
  assert.equal(exports.restoreNativeNuxOAuthCallback({
    success: false, error: 'Verification required', pendingEmailVerification: verification,
  }), true)
  assert.deepEqual(structuredClone(state.nativeNuxPendingEmailVerification), {
    ...verification, mode: 'signin',
  })
  assert.deepEqual(events, [{
    phase: 'auth', authMode: 'signin', authStep: 'verify-email', email: verification.email,
    busy: false, error: '',
  }, 'focus'])
  assert.match(main, /bridge\.focusNuxWindow\(\)\s+startWorkOSAuthCallbackRouting\(\)/)
})

function method(source: string, signature: string): string {
  const begin = source.indexOf(signature)
  assert.notEqual(begin, -1)
  const end = source.indexOf('\n- (', begin + signature.length)
  return source.slice(begin, end === -1 ? undefined : end)
}

test('legacy welcome rendering is an idempotent action-free agent alias', () => {
  const welcome = method(start, '- (void)renderSettingsWelcomeScene {')
  assert.match(welcome, /isEqual:@"subscription".*currentSceneContainer\.superview == self\.sceneView\) return;/)
  assert.match(welcome, /\[self renderSubscriptionScene\]/)
  assert.doesNotMatch(welcome, /EmitNux|settingsPageForPhase|placePrimaryButton/)
  assert.doesNotMatch(start, /Your account is ready|Next, connect your agent/)
  const legacy = method(controller, '- (BOOL)renderWelcomeSceneFromAuthContinuityIfPossible {')
  assert.match(legacy, /\[self renderSettingsWelcomeScene\]/)
  assert.doesNotMatch(legacy, /EmitNux|self\.phase = @"welcome"/)
  assert.match(method(finish, '- (void)renderSettingsSubscriptionScene {'), /sceneContainerForPhase:@"subscription"/)
})

test('initial and update replay routes reach the welcome alias, without recreating its phase', () => {
  for (const signature of ['- (BOOL)showWithData:(NSDictionary*)data {', '- (BOOL)updateWithData:(NSDictionary*)data {']) {
    assert.match(method(controller, signature), /isEqualToString:@"welcome"\]\) \{\s*\[self renderWelcomeScene\]/)
  }
  assert.match(method(controller, '- (void)renderWelcomeScene {'), /\[self renderSettingsWelcomeScene\]/)
  assert.doesNotMatch(controller, /self\.phase = @"welcome"/)
})

test('Back from agent selection returns to auth without reintroducing welcome or emitting actions', () => {
  const back = method(controller, '- (void)navigateBackward:(id)sender {')
  const branch = back.split('if ([phase isEqualToString:@"subscription"]) {')[1].split('\n  }')[0]
  assert.match(branch, /renderAuthFormSceneWithMode:/)
  assert.match(branch, /self\.authSignupMode.*email:email error:@"" busy:NO/)
  assert.doesNotMatch(branch, /renderWelcome|renderSettingsWelcome|EmitNuxAction/)
  assert.match(method(controller, '- (BOOL)canNavigateBackward {'), /isEqualToString:@"auth"\]\) return !self\.authBusy/)
})
