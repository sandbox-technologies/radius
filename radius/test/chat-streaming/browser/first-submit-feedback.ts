import type { NewtabStartChatPayload } from '../../../src/shared/internal-pages/newtab-commands'
import '../../../src/renderer/shared/styles/browser-shell.css'

// Mount the production internal page. Only its host is simulated, so replies
// can be held independently of the actual editor, outbox, routing and CSS.
const listeners = new Map<string, Set<(payload: unknown) => void>>()
const runtime = { provider: 'codex', model: 'gpt-5.5', intelligenceLevel: 'high', speed: 'standard', permissionMode: 'full-access', chatMode: 'agent' }
const projectPath = '/test/new-worktree'
let request: NewtabStartChatPayload | undefined
let accepted = false
let live = false
let finished = false
let conversationListener: ((payload: unknown) => void) | undefined
const samples: Array<Record<string, unknown>> = []
const posts: Array<{ channel: string; payload: unknown }> = []
let submittedAt = 0
let sampling = false
const nodeIds = new WeakMap<Node, number>()
let nextNodeId = 0
function nodeId(node: Node | null) {
  if (!node) return null
  if (!nodeIds.has(node)) nodeIds.set(node, ++nextNodeId)
  return nodeIds.get(node)
}
const emit = (channel: string, payload: unknown) => {
  for (const listener of listeners.get(channel) ?? []) listener(payload)
}
function snapshot() {
  const chatId = accepted ? 'feedback-chat' : null
  return {
    route: { chatId, exists: true, label: 'New Chat' }, runtime,
    surface: { project: { projectPath, projectLabel: 'New worktree', workspaceKind: 'worktree', workspaceId: 'new-worktree', worktreeStatus: 'ready' }, git: { projectPath, status: 'ready', currentBranch: 'new-worktree', defaultBranch: 'main', dirtyFileCount: 0, branches: [] } },
    ...(chatId ? { context: { identity: { conversationId: chatId, sessionId: 'feedback-session', scopeId: projectPath, cwdPath: projectPath, projectPath }, runtime } } : {}),
    session: { isStreaming: live, messageCount: accepted ? 1 : 0,
      activeTurnId: live ? 'feedback-turn' : null, activeTurnIndex: live ? 0 : null,
      lastTurnEnd: finished ? { ok: true } : null, errorMessage: null },
  }
}
function publish() {
  const id = 'feedback-turn'
  const changed = live || finished ? [{
    id, index: 0, seq: finished ? 2 : 1, status: live ? 'running' : 'completed', plans: [], runs: [],
    messages: [{ role: 'user', id: 'user-first', metadata: { clientMessageId: request?.clientMessageId, activeTurnIndex: 0 },
      parts: [{ type: 'text', text: request?.displayText ?? request?.prompt }] }],
  }] : []
  conversationListener?.({ conversationId: 'feedback-chat', order: changed.map(t => t.id), changed, hasEarlier: false })
}
function capture() {
  const editor = document.querySelector<HTMLElement>('[contenteditable="true"]')
  const action = document.querySelector<HTMLButtonElement>('.chat-input-send')
  const response = document.querySelector<HTMLElement>('[data-chat-agent-response]')
  const responseStyle = response ? getComputedStyle(response) : null
  const label = response?.querySelector<HTMLElement>('[data-streaming-style-part="planning-label"]') ?? null
  let thinkingOpacity = label ? 1 : 0
  for (let ancestor = label; ancestor; ancestor = ancestor.parentElement) {
    const style = getComputedStyle(ancestor)
    thinkingOpacity *= Number(style.opacity)
    if (style.visibility !== 'visible' || style.display === 'none') thinkingOpacity = 0
  }
  return {
    elapsedMs: performance.now() - submittedAt,
    text: editor?.textContent ?? null,
    editorNodeId: nodeId(editor),
    action: action?.getAttribute('aria-label'), disabled: action?.disabled,
    runningIcon: Boolean(action?.querySelector('span[aria-hidden="true"]')),
    generating: Boolean(document.querySelector('.generating-indicator')),
    thinking: response?.textContent?.includes('Thinking') ?? false,
    thinkingVisible: Boolean(response?.textContent?.includes('Thinking'))
      && responseStyle?.visibility === 'visible' && Number(responseStyle.opacity) > 0,
    thinkingOpacity,
    responseNodeId: nodeId(response),
    labelNodeId: nodeId(label),
    groupKey: response?.parentElement?.getAttribute('data-message-key'),
    bubbles: document.querySelectorAll('[data-chat-turn-group]').length,
  }
}
function sampleFrame() {
  if (!sampling) return
  samples.push(capture())
  requestAnimationFrame(sampleFrame)
}
document.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || submittedAt) return
  submittedAt = performance.now()
  sampling = true
  requestAnimationFrame(sampleFrame)
}, true)
window.contentViewPage = {
  info: { scheme: 'radius', url: 'radius://chat/?projectAttached=1&projectLabel=New%20worktree', path: '/', pattern: '/', params: {},
    query: { projectAttached: '1', projectLabel: 'New worktree', projectPath }, allowedEmbedderChannels: [], allowedPageChannels: [] },
  onMessage(channel, listener) {
    let set = listeners.get(channel)
    if (!set) listeners.set(channel, set = new Set())
    set.add(listener)
    return () => { set.delete(listener) }
  },
  offMessage(channel, listener) { listeners.get(channel)?.delete(listener) },
  postMessage(channel, payload) {
    posts.push({ channel, payload })
    if (channel === 'radius-api:ready-request') queueMicrotask(() => emit('radius-api:ready', { ready: true, hostGeneration: 1 }))
    if (channel === 'radius-api:subscribe') {
      const { path, subscriptionId } = payload as { path: string; subscriptionId: string }
      if (path === 'agent.conversation') {
        conversationListener = value => emit('radius-api:event', { subscriptionId, payload: value })
        queueMicrotask(publish)
      }
    }
    if (channel === 'newtab:start-chat') request = payload as NewtabStartChatPayload
    if (channel === 'chat:command' && (payload as { type?: string })?.type === 'ready') {
      queueMicrotask(() => {
        emit('chat:snapshot', snapshot())
        emit('newtab:global-snapshot', { skills: [], recentProjects: [], archivedProjects: [], defaultRuntimeSelection: runtime })
      })
    }
  },
}
Object.assign(window, { feedbackTest: {
  capture, samples, posts,
  get request() { return request },
  accept() {
    accepted = true
    emit('newtab:start-chat-result', { clientMessageId: request!.clientMessageId, ok: true, browserTabId: 1, chatId: 'feedback-chat' })
    emit('chat:snapshot', snapshot())
  },
  refresh() { emit('chat:snapshot', snapshot()) },
  start() { live = true; publish(); emit('chat:snapshot', snapshot()) },
  finish() {
    live = false
    finished = true
    publish()
    emit('chat:snapshot', snapshot())
  },
  stopSampling() { sampling = false },
} })
void import('../../../src/renderer/internal-pages/chat/boot')
