import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { computeChatSnapshotSignature, sameChatSnapshot } from '../../src/shared/internal-pages/chat-snapshot-signature'

// Run the real snapshot builder and favicon synchronizer, with the surrounding
// Electron/React services stubbed. This exercises delivery and deduplication,
// rather than restating the streaming expression in a separate test helper.
const source = readFileSync(new URL('../../src/renderer/features/tabs/hooks/chat-command-bridge.ts', import.meta.url), 'utf8')
const ast = ts.createSourceFile('bridge.ts', source, ts.ScriptTarget.Latest, true)
function declaration(name: string): string {
  let found: ts.VariableDeclaration | undefined
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) found = node
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(found, `Missing production declaration ${name}`)
  return `const ${found.getText(ast)};`
}
const executable = ts.transpileModule([
  declaration('syncConversationFaviconStatus'), declaration('sendChatSnapshot'),
  'globalThis.sendSnapshot = sendChatSnapshot;',
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

for (const ending of ['completed', 'cancelled', 'failed'] as const) {
  test(`worktree refresh preserves submitted and agent turns, then settles after ${ending}`, () => {
    const messages = [{ id: 'user', role: 'user', parts: [{ type: 'text', text: 'hello' }] }]
    const context = { identity: { scopeId: '/test/worktree', sessionId: 'chat', conversationId: 'chat',
      cwdPath: '/test/worktree', projectPath: '/test/worktree' }, runtime: { provider: 'codex', model: 'test' } }
    const selected = { browserTabId: 1, conversation: { id: 'chat', label: 'Test' } }
    const turn = { isStreaming: false, activeTurnId: null as string | null, activeTurnIndex: null as number | null,
      end: null as null | { ok: boolean; message?: string }, agentRuns: [] }
    const session = { isStreaming: false, messages, error: null, lifecycle: { phase: 'submitted', activeTurnIndex: 0 } }
    const favicon: Record<string, string | null> = {}
    const snapshots: Array<{ session: { isStreaming: boolean; faviconStatus: string | null; errorMessage: string | null; activeTurnId: string | null } }> = []
    const noop = () => {}
    let branch = 0
    const sandbox = {
      getDeps: () => ({ conversationFaviconStatusById: favicon, getBrowserTabExtras: () => ({ projectPath: '/test/worktree' }),
        setConversationHoverPreviewText: noop, setConversationFaviconStatus: (id: string, status: string | null) => { favicon[id] = status } }),
      getTab: () => ({ tabId: 1 }),
      BrowserShellStreamingSessionService: { getMessages: () => messages, isStreaming: () => session.isStreaming },
      browserShellRadiusTurnStore: { getSnapshot: () => turn },
      pendingHistoryLoads: new Set(), initializingHistorySessions: new Set(), sessionKeyForContext: () => 'worktree:chat',
      lastFaviconStatusByConversationId: new Map(),
      buildProjectSnapshot: () => ({ projectPath: '/test/worktree' }), bindProjectGitLiveStatus: noop,
      buildGitSnapshot: () => ({ currentBranch: `branch-${branch}`, status: 'ready' }),
      debugProjectGitBranchSync: noop, resolvePendingReplacementIndex: () => 0, getSurfaceBinding: () => null,
      turnHydrationMode: 'surface', toConversationSnapshot: (value: unknown) => value,
      browserShellPendingSteersStore: { project: (_scope: string, _session: string, rows: unknown) => rows },
      rendererChatRuntimeService: { getDraftSeededRuntimeForTab: noop },
      browserShellQueuedMessagesStore: { getQueue: () => [] },
      computeChatSnapshotSignature, sameChatSnapshot, deliveredSnapshot: {},
      logChatSendDebug: noop, setRadiusCoreSurfaceChatConversationScope: noop,
      wc: { id: 1, internalPages: { postMessage: (_channel: string, payload: (typeof snapshots)[number]) => snapshots.push(payload) } },
      sendSnapshot: undefined as unknown as (...args: unknown[]) => void,
    }
    vm.createContext(sandbox)
    vm.runInContext(executable, sandbox)
    const push = (state?: typeof session, withContext = true) => {
      branch++ // Force a real Git update through snapshot deduplication.
      sandbox.sendSnapshot('chat', true, 'Test', selected, withContext ? context : undefined, undefined, state)
      return snapshots.at(-1)!.session
    }
    assert.equal(push().isStreaming, false, 'blank conversation remains idle')
    const refresh = () => sandbox.sendSnapshot('chat', true, 'Test', selected, context, undefined, session)
    refresh()
    const beforeEdit = snapshots.length
    refresh()
    assert.equal(snapshots.length, beforeEdit, 'unchanged transcript is not posted twice')
    messages[0].parts[0].text = 'world'
    refresh()
    assert.equal(snapshots.length, beforeEdit + 1, 'equal-length edits must reach the page')
    session.isStreaming = true
    assert.equal(push(session).isStreaming, true)
    const submittingRefresh = push()
    assert.equal(submittingRefresh.isStreaming, true, 'Git refresh cannot overwrite the submitting session')
    assert.equal(submittingRefresh.activeTurnId, null, 'turn-start has not returned yet')
    assert.equal(submittingRefresh.faviconStatus, 'streaming')
    turn.isStreaming = true
    turn.activeTurnId = 'turn'
    turn.activeTurnIndex = 0
    assert.equal(push().isStreaming, true)
    session.isStreaming = false // Agent-initiated turns can have no host send.
    assert.equal(push(session).isStreaming, true, 'live main turn also keeps the page active')
    turn.isStreaming = false
    turn.activeTurnId = null
    turn.end = ending === 'completed' ? { ok: true } : { ok: false, message: ending }
    const terminal = push()
    assert.equal(terminal.isStreaming, false)
    assert.equal(terminal.faviconStatus, 'done')
    assert.equal(terminal.errorMessage, ending === 'completed' ? null : ending)
    assert.equal(push().isStreaming, false, 'later refresh must not resurrect streaming')
    favicon.chat = 'streaming'
    assert.equal(push().isStreaming, false, 'known idle session overrides a stale favicon')
    favicon.chat = 'streaming'
    assert.equal(push(undefined, false).isStreaming, true, 'unresolved context retains its stored status')
  })
}
