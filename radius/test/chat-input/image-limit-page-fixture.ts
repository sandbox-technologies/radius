import { parseConversationMutation } from '../../src/renderer/features/chat/transport/conversation-mutation.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { getCodexImageLimitRecoveryInput } from '../../src/renderer/features/chat/host/chat-error-recovery.ts'
import type { ConversationMutation, MutationResult } from '../../src/shared/internal-pages/contracts/chat.ts'

// Execute the actual page handler, wire parser, and asynchronous admission result so a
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
const declarations = [
  declaration(pagePath, 'handleErrorRetry'),
  'globalThis.retry = handleErrorRetry; globalThis.parse = parseConversationMutation;',
].join('\n')
const executable = ts.transpileModule(declarations, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
const errorText = 'Exceeded maximum number of images (50) allowed in the request.'

export function harness() {
  const commands: Extract<ConversationMutation, { type: 'send' }>[] = []
  const sends: Array<{ input: { text: string }; options: Record<string, unknown> }> = []
  const receipts: MutationResult[] = []
  const resubmits: unknown[] = []
  const history = [{ role: 'user', parts: [{ text: 'Finish the task' }] },
    { role: 'assistant', parts: [{ text: 'Already changed the file' }] }]
  const noop = () => {}
  let accept!: () => void
  let reject!: (error: Error) => void
  let firstRetries = 0
  const runtime = { provider: 'codex-bridge', model: 'test' }
  const surfaceTurns = { lastTurnEnd: { message: `[provider:codex-bridge] ${errorText}` } }
  const sandbox = {
    parseConversationMutation,
    React: { useCallback: (callback: unknown) => callback, useMemo: (callback: () => unknown) => callback() },
    Error, getCodexImageLimitRecoveryInput, startSubmitError: null as string | null,
    startSubmitPendingRef: { current: false }, recoveryInFlightRef: { current: null },
    recoveryRetryError: null as { chatId: string; message: string; retrySend?: () => void } | null,
    setRecoveryRetryError: (error: { chatId: string; message: string } | null) => { sandbox.recoveryRetryError = error },
    setDismissedErrorMessage: noop, setStartSubmitError: noop, setIsStartSubmitPending: noop,
    dismissedErrorMessage: null, firstChatSubmit: { retry: async () => { firstRetries++ } }, post: noop,
    surfaceTurns, bridge: { surfaceTurns },
    runtime, resolvedChatId: 'chat', isStreaming: false, runtimeSelectionAuthoritative: true,
    createClientMessageId: () => `recovery-${commands.length}`, runtimeCommandSnapshot: (value: unknown) => value,
    confirmedMessages: history, userMessageEntries: [],
    findErrorRetryUserMessageEntry: () => ({ messageIndex: 0 }),
    getChatMessageText: () => 'Finish the task', submitText: async (...args: unknown[]) => { resubmits.push(args); return true },
    mutateConversation: async (command: Extract<ConversationMutation, { type: 'send' }>) => {
      commands.push(command)
      const input = parseConversationMutation(command)
      assert.ok(input?.type === 'send')
      sends.push({ input, options: input })
      const result = await new Promise<MutationResult>(resolve => {
        accept = () => resolve({ ok: true })
        reject = error => resolve({ ok: false, error: error.message })
      })
      receipts.push(result)
      return result
    },
    retry: undefined as unknown as () => void,
    parse: undefined as unknown as (command: unknown) => ConversationMutation,
  }
  vm.createContext(sandbox)
  vm.runInContext(executable, sandbox)
  return { sandbox, commands, sends, history, receipts, resubmits,
    accept: () => accept(), reject: (error: Error) => reject(error),
    firstRetries: () => firstRetries,
    visibleError: () => vm.runInContext(`{ ${declaration('../../src/renderer/internal-pages/chat/use-chat-history.ts', 'visibleError')} visibleError }`, sandbox) as Error | null }
}
