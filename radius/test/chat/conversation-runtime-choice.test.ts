import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite'
import { SqliteChatConversationIndexStore } from '../../src/main/lib/chat/chat-conversation-index'
import { RendererChatRuntimeService } from '../../src/renderer/features/chat/host/renderer-chat-runtime-service'
import { chatHostReducer, type ChatHostAction } from '../../src/renderer/features/chat/host/browser-shell-chat-host-reducer'
import { CHAT_HOST_REDUCER_DEPS, createInitialBrowserShellChatHostState } from '../../src/renderer/features/chat/host/browser-shell-chat-host-state'

const identity = {
  browserTabId: 1, conversationId: 'chat', sessionId: 'session', scopeId: 'no-project:default:1', persistenceRootPath: '/state',
}

test('an empty chat keeps following settings after one choice; its first message ends that', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-runtime-choice-'))
  try {
    const index = new SqliteChatConversationIndexStore(openAgentChatDatabase({ dbPath: join(dir, 'chat.sqlite') }))
    let state = createInitialBrowserShellChatHostState()
    let defaults = { model: 'codex-bridge/gpt-5.5', intelligenceLevel: 'medium', permissions: 'auto' }
    const service = new RendererChatRuntimeService({
      getSnapshot: () => state,
      dispatch: (action: ChatHostAction) => { state = chatHostReducer(state, action, CHAT_HOST_REDUCER_DEPS); return true },
    } as never, { getSnapshot: () => ({ declaredChatDefaults: defaults }), subscribe: () => () => {} } as never,
    { getSnapshot: () => ({ statuses: null }), subscribe: () => () => {} } as never)
    const save = () => index.selectRuntime(identity, service.getRuntimeChoice('chat'))
    const saved = () => index.getByConversationId('chat')?.runtime

    service.setRuntimeSelection('chat', { chatMode: 'plan' }, false)
    save()
    assert.equal(saved(), undefined, 'No model was chosen, so none is saved')
    defaults = { ...defaults, model: 'codex-bridge/gpt-5.4' }
    assert.equal(service.getRuntimeSelection('chat').model, 'codex-bridge/gpt-5.4')

    service.setRuntimeSelection('chat', { provider: 'codex-bridge', model: 'codex-bridge/gpt-5.5' }, false)
    save()
    assert.equal(saved()?.status, 'inheriting')
    assert.equal(saved()?.selection.permissionMode, undefined, 'The default permission mode is not a choice')
    defaults = { ...defaults, permissions: 'bypass' }
    assert.equal(service.getRuntimeSelection('chat').model, 'codex-bridge/gpt-5.5')
    assert.equal(service.getRuntimeChoice('chat').permissionMode, service.getRuntimeSelection('chat').permissionMode)

    service.beginConversationTurn('scope', 'chat', service.getRuntimeSelection('chat'))
    save()
    assert.equal(saved()?.status, 'conversation-scoped')
    const mode = saved()?.selection.permissionMode
    assert(mode)
    // A window that has not seen the first message must not undo it.
    index.selectRuntime(identity, { status: 'inheriting', selection: { model: 'codex-bridge/gpt-5.4' } })
    assert.deepEqual([saved()?.status, saved()?.selection.model, saved()?.selection.permissionMode],
      ['conversation-scoped', 'codex-bridge/gpt-5.4', mode])
    index.selectRuntime(identity, { status: 'inheriting', selection: { permissionMode: 'ask' } })
    assert.deepEqual([saved()?.selection.model, saved()?.selection.permissionMode], ['codex-bridge/gpt-5.4', 'ask'])
  } finally { await rm(dir, { recursive: true, force: true }) }
})
