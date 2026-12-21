import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import type { ChatPageSnapshot } from '../../src/shared/internal-pages/contracts/chat'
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
  'globalThis.sendSnapshot = sendChatSnapshot;',
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

function fixture() {
  const tabs = [{ tabId: 1, title: 'First', url: 'https://example.test' }]
  const context = { identity: { scopeId: '/test/worktree', sessionId: 'chat', conversationId: 'chat',
    profileId: 'local', browserTabId: 1, cwdPath: '/test/worktree', projectPath: '/test/worktree' },
    openBrowserTabs: tabs, runtime: { provider: 'codex', model: 'test' } }
  const selected = { browserTabId: 1, conversation: { id: 'chat', label: 'Test', inputState: { inputValue: 'draft' } } }
  const target = { count: 5, active: null as null | { turnId: string; requestId: string },
    queued: [{ id: 'q', text: 'queued' }] }
  const favicon: Record<string, string | null> = {}
  const snapshots: ChatPageSnapshot[] = []
  const scopes: unknown[] = [], projectBindings: unknown[] = []
  let reads = 0
  const noop = () => {}
  let branch = 0
  const sandbox = {
    activeChatTarget: () => { reads++; return target },
    deliveredSignature: undefined,
    getDeps: () => ({ conversationFaviconStatusById: favicon, getBrowserTabExtras: () => ({ projectPath: '/test/worktree' }),
      setConversationHoverPreviewText: noop, setConversationFaviconStatus: (id: string, status: string | null) => { favicon[id] = status } }),
    getTab: () => ({ tabId: 1 }),
    lastFaviconStatusByConversationId: new Map(),
    buildProjectSnapshot: (value: typeof context | undefined, extras: { projectPath?: string } | undefined) =>
      ({ projectPath: value?.identity.projectPath ?? extras?.projectPath ?? null }),
    bindProjectGitLiveStatus: (path: unknown) => projectBindings.push(path),
    buildGitSnapshot: () => ({ currentBranch: `branch-${branch}`, status: 'ready' }),
    debugProjectGitBranchSync: noop, resolvePendingReplacementIndex: () => 0, getSurfaceBinding: () => null,
    toConversationSnapshot: (value: unknown) => value,
    computeChatSnapshotSignature, sameChatSnapshot,
    logChatSendDebug: noop, setRadiusCoreSurfaceChatConversationScope: (_wc: unknown, id: unknown) => scopes.push(id),
    wc: { id: 1, internalPages: { postMessage: (_channel: string, payload: (typeof snapshots)[number]) => snapshots.push(structuredClone(payload)) } },
    sendSnapshot: undefined as unknown as (...args: unknown[]) => void,
  }
  vm.createContext(sandbox)
  vm.runInContext(executable, sandbox)
  const refresh = () => sandbox.sendSnapshot('chat', true, 'Test', selected, context)
  return { snapshots, context, target, selected, favicon, tabs, refresh, scopes, projectBindings,
    workspaceChange() { branch++; refresh() },
    ready() { sandbox.deliveredSignature = undefined; refresh() },
    get reads() { return reads },
    missing() { sandbox.sendSnapshot('chat', false, 'Stale label', selected, context, { prompt: 'must not run' }) },
  }
}

test('an unavailable chat snapshot revokes its scope and cannot replay a transcript, seed or workspace producer', () => {
  const f = fixture()
  f.target.active = { turnId: 'a', requestId: 'r' }
  f.refresh()
  const reads = f.reads
  f.missing()
  const missing = f.snapshots.at(-1)!
  assert.equal(missing.route.exists, false)
  assert.equal(missing.route.chatId, 'chat', 'Keep the page route and its local draft identity')
  assert.equal(missing.route.label, undefined)
  assert.equal(missing.conversation, undefined)
  assert.equal(missing.context, undefined)
  assert.equal(missing.composer, undefined)
  assert.equal('messages' in missing.session!, false)
  assert.equal(missing.session?.isStreaming, false)
  assert.equal(missing.session?.faviconStatus, null)
  assert.equal(f.favicon.chat, 'streaming', 'an unavailable route cannot mutate cached conversation status')
  assert.equal(f.reads, reads)
  assert.equal(f.scopes.at(-1), null)
  assert.equal(f.projectBindings.at(-1), null)
})

test('workspace metadata never transfers transcript rows; only daemon activity drives the favicon', () => {
  const f = fixture()
  f.refresh()
  f.refresh()
  assert.equal(f.snapshots.length, 1)
  f.target.active = { turnId: 'a', requestId: 'r' }
  f.refresh()
  f.workspaceChange()
  assert.equal(f.snapshots.length, 3)
  assert.equal(f.snapshots.at(-1)?.session?.isStreaming, true)
  assert.equal(f.favicon.chat, 'streaming')
  f.target.active = null
  f.refresh()
  assert.equal(f.favicon.chat, 'done')
  for (const { session } of f.snapshots) {
    assert.deepEqual(Object.keys(session!).sort(), ['faviconStatus', 'isStreaming', 'messageCount'])
    assert.equal(session!.messageCount, 5)
  }
})

test('new documents receive complete drafts, queue and ordered tabs without a previous reference', () => {
  const f = fixture()
  f.refresh()
  f.selected.conversation.inputState.inputValue = 'edits'
  f.refresh()
  f.target.queued[0].text = 'edited'
  f.refresh()
  f.tabs[0].title = 'Same tab, new title'
  f.refresh()
  f.context.identity.profileId = 'other'
  f.refresh()
  assert.equal(f.snapshots.length, 5)
  assert.equal(f.snapshots[0].context?.openBrowserTabs?.[0].title, 'First')
  assert.equal(f.snapshots[0].composer?.draft, 'draft')
  assert.equal(f.snapshots[0].composer?.queuedMessages?.[0].text, 'queued')
  f.ready()
  assert.equal(f.snapshots.length, 6)
  assert.deepEqual(f.snapshots[5], f.snapshots[4])
  assert.equal(f.snapshots[5].composer?.draft, 'edits')
  assert.equal(f.snapshots[5].composer?.queuedMessages?.[0].text, 'edited')
  assert.equal(f.snapshots[5].context?.openBrowserTabs?.[0].title, 'Same tab, new title')
})
