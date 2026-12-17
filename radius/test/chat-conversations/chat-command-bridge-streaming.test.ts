import { toChatPageCommand } from '../../src/renderer/features/tabs/hooks/chat-page-command.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { createChatBootstrapSnapshot } from '../../src/renderer/internal-pages/chat/bootstrap-snapshot'
import { type ChatPageSnapshot } from '../../src/shared/internal-pages/contracts/chat'
import { computeChatSnapshotSignature, sameChatSnapshot } from '../../src/shared/internal-pages/chat-snapshot-signature'

// Run the real snapshot builder and favicon synchronizer, with the surrounding
// Electron/React services stubbed. This exercises delivery and deduplication,
// rather than restating the streaming expression in a separate test helper.
const source = readFileSync(new URL('../../src/renderer/features/tabs/hooks/chat-command-bridge.ts', import.meta.url), 'utf8')
const ast = ts.createSourceFile('bridge.ts', source, ts.ScriptTarget.Latest, true)
function declaration(name: string): string {
  let found: ts.VariableDeclaration | ts.FunctionDeclaration | undefined
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) found = node
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(found, `Missing production declaration ${name}`)
  return ts.isVariableDeclaration(found) ? `const ${found.getText(ast)};` : found.getText(ast)
}
const executable = ts.transpileModule([
  declaration('syncConversationFaviconStatus'), declaration('sendChatSnapshot'),
  declaration('commandHandlers'),
  'globalThis.sendSnapshot = sendChatSnapshot;',
  'globalThis.ready = payload => commandHandlers.ready(toChatPageCommand(payload));',
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

function fixture() {
  const messages = [{ id: 'user', role: 'user', parts: [{ type: 'text', text: 'hello' }] }]
  const context = { identity: { scopeId: '/test/worktree', sessionId: 'chat', conversationId: 'chat',
    cwdPath: '/test/worktree', projectPath: '/test/worktree' }, runtime: { provider: 'codex', model: 'test' } }
  const selected = { browserTabId: 1, conversation: { id: 'chat', label: 'Test' } }
  const turn = { isStreaming: false, activeTurnId: null as string | null, activeTurnIndex: null as number | null,
    end: null as null | { ok: boolean; message?: string } }
  const session = { isStreaming: false, messages, error: null, lifecycle: { phase: 'submitted', activeTurnIndex: 0 } }
  const favicon: Record<string, string | null> = {}
  const snapshots: ChatPageSnapshot[] = []
  const noop = () => {}
  let branch = 0
  const sandbox = {
    toChatPageCommand,
    crypto: globalThis.crypto,
    handleReady: () => refresh(), ready: undefined as unknown as (payload: unknown) => void,
    handleQueueCommand: noop, handleQueueSteerCommand: noop, handleRuntimeSelectionCommand: noop,
    getDeps: () => ({ conversationFaviconStatusById: favicon, getBrowserTabExtras: () => ({ projectPath: '/test/worktree' }),
      setConversationHoverPreviewText: noop, setConversationFaviconStatus: (id: string, status: string | null) => { favicon[id] = status } }),
    getTab: () => ({ tabId: 1 }),
    BrowserShellStreamingSessionService: { getSession: () => ({ state: session }), isStreaming: () => session.isStreaming },
    browserShellRadiusTurnStore: { getSnapshot: () => turn },
    pendingHistoryLoads: new Set(), initializingHistorySessions: new Set(), sessionKeyForContext: () => 'worktree:chat',
    lastFaviconStatusByConversationId: new Map(),
    buildProjectSnapshot: () => ({ projectPath: '/test/worktree' }), bindProjectGitLiveStatus: noop,
    buildGitSnapshot: () => ({ currentBranch: `branch-${branch}`, status: 'ready' }),
    debugProjectGitBranchSync: noop, getSurfaceBinding: () => null,
    toConversationSnapshot: (value: unknown) => value,
    rendererChatRuntimeService: { getDraftSeededRuntimeForTab: noop },
    browserShellQueuedMessagesStore: { getQueue: () => [] },
    computeChatSnapshotSignature, sameChatSnapshot, deliveredSignature: undefined,
    logChatSendDebug: noop, setRadiusCoreSurfaceChatConversationScope: noop,
    wc: { id: 1, internalPages: { postMessage: (_channel: string, payload: (typeof snapshots)[number]) => snapshots.push(structuredClone(payload)) } },
    sendSnapshot: undefined as unknown as (...args: unknown[]) => void,
  }
  vm.createContext(sandbox)
  vm.runInContext(executable, sandbox)
  const push = (state?: typeof session, withContext = true) => {
    branch++ // Force a real Git update through snapshot deduplication.
    sandbox.sendSnapshot('chat', true, 'Test', selected, withContext ? context : undefined, undefined, state)
    return snapshots.at(-1)!.session!
  }
  const refresh = () => sandbox.sendSnapshot('chat', true, 'Test', selected, context, undefined, session)
  return { session, messages, snapshots, context, turn, favicon, push, refresh, ready: sandbox.ready }
}

for (const ending of ['completed', 'cancelled', 'failed'] as const) {
  test(`worktree refresh preserves submitted and agent turns, then settles after ${ending}`, () => {
    const { session, messages, snapshots, turn, favicon, push, refresh } = fixture()
    assert.equal(push().isStreaming, false, 'blank conversation remains idle')
    refresh()
    const beforeEdit = snapshots.length
    refresh()
    assert.equal(snapshots.length, beforeEdit, 'unchanged transcript is not posted twice')
    messages[0].parts[0].text = 'world'
    refresh()
    assert.equal(snapshots.length, beforeEdit, 'transcript edits never invalidate host metadata')
    session.isStreaming = true
    assert.equal(push(session).isStreaming, true)
    const submittingRefresh = push()
    assert.equal(submittingRefresh.isStreaming, true, 'Git refresh cannot overwrite the submitting session')
    assert.equal('activeTurnId' in submittingRefresh, false, 'only the attached model identifies the active turn')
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
    const reconnecting = push(undefined, false)
    assert.equal(reconnecting.isStreaming, false, 'a cached tab spinner cannot keep Stop visible')
    assert.equal(reconnecting.faviconStatus, 'streaming', 'retain the tab status until rebind')
  })
}


test('metadata updates never transmit a second transcript', () => {
  const { ready, snapshots, messages, push } = fixture()
  ready({ type: 'ready', chatId: 'chat' })
  const page = createChatBootstrapSnapshot()
  let receive!: (value: unknown) => void
  page.connect({
    onMessage(_channel, callback) { receive = callback; return () => {} },
    postMessage(_channel, command) { ready(command) },
  }, 'chat', null)
  push()
  receive(snapshots.at(-1))
  assert.equal(page.read('chat')?.session?.messageCount, messages.length)
  for (const { session } of snapshots) {
    assert.ok(session && !('messages' in session) && !('messagePatch' in session))
  }
})
