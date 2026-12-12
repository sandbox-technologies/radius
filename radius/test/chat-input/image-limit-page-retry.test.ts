import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { getCodexImageLimitRecoveryInput } from '../../src/renderer/features/chat/host/chat-error-recovery.ts'
import { ChatCommandResultWaiter } from '../../src/renderer/internal-pages/chat/chat-command-result-waiter.ts'
import type { ChatPageCommand, ChatPageCommandResult } from '../../src/shared/internal-pages/contracts/chat.ts'

// Execute the actual page handler, wire parser, and host send handler so a
// helper test cannot pass while the full-page surface still resubmits history.
function declaration(path: string, name: string): string {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  let found: ts.Node | undefined
  const visit = (node: ts.Node) => {
    if ((ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) && node.name?.getText(ast) === name) found = node
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(found, `Missing production declaration ${name}`)
  return `${ts.isVariableDeclaration(found) ? 'const ' : ''}${found.getText(ast)};`
}

const pagePath = '../../src/renderer/internal-pages/chat/use-chat-recovery.ts'
const bridgePath = '../../src/renderer/features/tabs/hooks/chat-command-bridge.ts'
const declarations = [
  ...['toMessagePayload', 'toChatAttachments', 'toQuoteAttachments', 'toTabAttachments',
    'toRuntimeSelectionPatch', 'toChatPageCommand', 'handleSendCommand'].map(name => declaration(bridgePath, name)),
  declaration(pagePath, 'handleErrorRetry'),
  'globalThis.retry = handleErrorRetry; globalThis.parse = toChatPageCommand;',
].join('\n')
const executable = ts.transpileModule(declarations, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
const errorText = 'Exceeded maximum number of images (50) allowed in the request.'

function harness() {
  const waiter = new ChatCommandResultWaiter()
  const commands: Extract<ChatPageCommand, { type: 'send' }>[] = []
  const sends: Array<{ input: { text: string; metadata: { codexContextRecovery?: string } }; options: Record<string, unknown> }> = []
  const receipts: ChatPageCommandResult[] = []
  const resubmits: unknown[] = []
  const history = [{ role: 'user', parts: [{ text: 'Finish the task' }] },
    { role: 'assistant', parts: [{ text: 'Already changed the file' }] }]
  const noop = () => {}
  let accept!: () => void
  let reject!: (error: Error) => void
  let draftClears = 0
  let firstRetries = 0
  const runtime = { provider: 'codex-bridge', model: 'test' }
  const identity = { scopeId: 'worktree', sessionId: 'chat', conversation: { id: 'chat' } }
  const session = { identity, context: { identity, runtime } }
  const sandbox = {
    React: { useCallback: (callback: unknown) => callback, useMemo: (callback: () => unknown) => callback() },
    Error, getCodexImageLimitRecoveryInput, startSubmitError: null as string | null,
    startSubmitPendingRef: { current: false }, recoveryInFlightRef: { current: null },
    recoveryRetryError: null as { chatId: string; message: string } | null,
    setRecoveryRetryError: (error: { chatId: string; message: string } | null) => { sandbox.recoveryRetryError = error },
    setDismissedErrorMessage: noop, setStartSubmitError: noop, setIsStartSubmitPending: noop,
    dismissedErrorMessage: null, firstChatSubmit: { retry: async () => { firstRetries++ } }, post: noop,
    snapshot: { session: { errorMessage: `[provider:codex-bridge] ${errorText}` } },
    runtime, resolvedChatId: 'chat', isStreaming: false, runtimeSelectionAuthoritative: true,
    createClientMessageId: () => `recovery-${commands.length}`, runtimeCommandSnapshot: (value: unknown) => value,
    chatCommandResultWaiter: waiter, confirmedMessages: history, userMessageEntries: [],
    findErrorRetryUserMessageEntry: () => ({ messageIndex: 0 }),
    getChatMessageText: () => 'Finish the task', submitText: (...args: unknown[]) => resubmits.push(args),
    getDeps: () => ({ beginConversationTurn: noop, updateConversationInputState: () => { draftClears++ }, clearPendingSeedForBrowserTab: noop }),
    getTab: () => ({ tabId: 1 }), handledClientMessageIds: new Set(),
    ensureCommandSession: () => session, stripTransientAttachmentData: (value: unknown) => value,
    logChatSendDebug: noop, warnChatSendDebug: noop, summarizeChatPageCommand: noop,
    syncConversationFaviconStatus: noop, sendChatSnapshot: noop, wc: {},
    pageReferencesFromTabAttachments: () => [],
    fanOutInternalPageMessage: (_wc: unknown, _channel: string, receipt: ChatPageCommandResult) => {
      receipts.push(receipt)
      waiter.settle(receipt)
    },
    BrowserShellStreamingSessionService: {
      getMessages: () => { assert.fail('recovery must not read history for pruning') },
      sendMessage: () => { assert.fail('recovery requires a preflight receipt') },
      isStreaming: () => false,
      sendMessageWithPreflight: (_scope: unknown, _session: unknown, input: (typeof sends)[number]['input'], options: Record<string, unknown>) => {
        sends.push({ input, options })
        accept = options.onAccepted as () => void
        return new Promise<void>((_resolve, rejectSend) => { reject = rejectSend })
      },
    },
    postChatCommand: (command: Extract<ChatPageCommand, { type: 'send' }>) => {
      commands.push(command)
      vm.runInContext('handleSendCommand(toChatPageCommand(globalThis.command))', Object.assign(sandbox, { command }))
    },
    retry: undefined as unknown as () => void,
    parse: undefined as unknown as (command: unknown) => ChatPageCommand,
  }
  vm.createContext(sandbox)
  vm.runInContext(executable, sandbox)
  return { sandbox, waiter, commands, sends, history, receipts, resubmits,
    accept: () => accept(), reject: (error: Error) => reject(error),
    draftClears: () => draftClears, firstRetries: () => firstRetries,
    visibleError: () => vm.runInContext(`${declaration('../../src/renderer/internal-pages/chat/use-chat-history.ts', 'visibleError')} visibleError`, sandbox) as Error | null }
}

test('full-page Try again carries legacy image recovery through the wire and preserves history and draft', async t => {
  const h = harness()
  t.after(() => h.waiter.dispose())
  const before = JSON.stringify(h.history)
  h.sandbox.retry()
  h.sandbox.retry()
  assert.equal(h.commands.length, 1)
  assert.equal(h.sends.length, 1)
  assert.equal(h.commands[0].preserveDraft, true)
  assert.equal(h.commands[0].resubmit, undefined)
  assert.equal(h.sends[0].input.metadata.codexContextRecovery, 'image-limit')
  assert.match(h.sends[0].input.text, /do not repeat actions that already succeeded/)
  assert.equal(h.sends[0].options.kind, undefined)
  assert.equal(h.sends[0].options.baseMessages, undefined)
  assert.equal(h.draftClears(), 0)
  assert.equal(h.resubmits.length, 0)
  assert.equal(JSON.stringify(h.history), before)
  h.accept()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.receipts[0].ok, true)
  assert.equal(h.sandbox.recoveryInFlightRef.current, null)
})

test('full-page retry displays actual host rejection and permits another recovery attempt', async t => {
  const h = harness()
  t.after(() => h.waiter.dispose())
  h.sandbox.retry()
  h.reject(new Error('Could not preserve historical image: ENOSPC'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.visibleError()?.message, 'Could not preserve historical image: ENOSPC')
  assert.equal(h.sandbox.startSubmitError, null, 'normal retry never enters the first-chat outbox')
  h.sandbox.retry()
  assert.equal(h.sends.length, 2)
  h.accept()
})

test('full-page retry respects runtime readiness, active turns, and the other retry paths', async t => {
  const h = harness()
  t.after(() => h.waiter.dispose())
  h.sandbox.isStreaming = true
  h.sandbox.retry()
  h.sandbox.isStreaming = false
  h.sandbox.runtimeSelectionAuthoritative = false
  h.sandbox.retry()
  assert.equal(h.commands.length, 0)
  h.sandbox.runtimeSelectionAuthoritative = true
  h.sandbox.runtime.provider = 'claude-code'
  h.sandbox.retry()
  assert.equal(h.resubmits.length, 1)
  h.sandbox.runtime.provider = 'codex-bridge'
  h.sandbox.snapshot.session.errorMessage = 'An unrelated failure'
  h.sandbox.retry()
  assert.equal(h.resubmits.length, 2)
  h.sandbox.startSubmitError = 'First-message delivery failed'
  h.sandbox.retry()
  h.sandbox.retry()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.firstRetries(), 1)
  assert.equal(h.commands.length, 0)
})

test('command parser accepts only the known recovery action on sends', t => {
  const h = harness()
  t.after(() => h.waiter.dispose())
  for (const command of [
    { type: 'send', codexContextRecovery: 'anything' },
    { type: 'steer', codexContextRecovery: 'image-limit' },
  ]) {
    assert.equal(Reflect.get(h.sandbox.parse({ ...command, chatId: 'chat', text: 'hello' }), 'codexContextRecovery'), undefined)
  }
})
