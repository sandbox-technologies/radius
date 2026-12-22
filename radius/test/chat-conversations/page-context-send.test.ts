import { readChatPageSource } from '../helpers/chat-page-source.ts'
import { pendingMessageToEntry } from '../../src/renderer/internal-pages/chat/pending-user-message-reconciliation.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { pageReferencesFromTabAttachments } from '../../src/renderer/features/chat/input/browser-shell-page-references.ts'
import { buildUserMessageEntries } from '../../src/renderer/features/chat/components/chat-surface.helpers.ts'
import { createChatPageContextBootstrap } from '../../src/renderer/internal-pages/chat/page-context-bootstrap.ts'
import { pageContextForChat, withChatPageContextSeed } from '../../src/shared/chat/chat-page-context.ts'
import { runtimeSelectionForProviderExecution } from '../../src/shared/chat/browser-shell-runtime-selection.ts'
import type { ChatMessage } from '@inspector/contracts'

const page = { kind: 'browser-tab' as const, path: 'browser-tab', id: 'tab:7', tabId: 'tab:7',
  label: 'Source page', url: 'https://example.test/article', favicon: 'https://example.test/icon.png' }
const tabAttachments = [{ kind: 'browser-tab' as const, tabId: page.tabId, tabIds: [page.tabId],
  title: page.label, url: page.url, favicon: page.favicon }]
const references = pageReferencesFromTabAttachments(tabAttachments)
const read = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8')
function find(source: ts.Node, predicate: (node: ts.Node) => boolean): ts.Node | undefined {
  if (predicate(source)) return source
  return ts.forEachChild(source, child => find(child, predicate))
}
function source(path: string) { return ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX) }
function evaluate(code: string, context: Record<string, unknown>) {
  const compiled = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  return vm.runInNewContext(compiled, { exports: {}, ...context })
}
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value))

test('page context survives the optimistic-to-confirmed message handoff as one reference card', () => {
  const message = { clientMessageId: 'sent-1', displayText: 'How did I do?', htmlContent: '<p>How did I do?</p>',
    createdAt: 100, imageAttachments: [], pageReferences: references }
  const entry = pendingMessageToEntry(message, 0, 0)
  assert.deepEqual(entry.pageReferences, references)
  const confirmed: ChatMessage = { id: 'host-1', role: 'user', parts: [{ type: 'text', text: message.displayText }],
    metadata: { clientMessageId: message.clientMessageId, pageReferences: references, htmlContent: message.htmlContent } }
  assert.deepEqual(buildUserMessageEntries([confirmed])[0].pageReferences, entry.pageReferences)
})

for (const queue of [true, false]) {
  test('page attachments and runtime follow one admission request, queued=' + queue, async () => {
    const transport = source('renderer/features/chat/transport/submit-page-message.ts')
    const submit = find(transport, node => ts.isFunctionDeclaration(node) && node.name?.text === 'submitPageMessage')!
    const runtime = { provider: 'pi', model: 'fixture', agentExecutionMode: 'local' }
    const calls: any[] = []
    await evaluate(submit.getText(transport) + '\nsubmitPageMessage(context, message, options)', {
      context: { runtime, identity: { sessionId: 's', conversationId: 'c', scopeId: 'd' } },
      message: { clientMessageId: 'sent', text: 'Question', displayText: 'Question', tabAttachments, mentionContexts: [page] },
      options: { queue }, pageReferencesFromTabAttachments,
      window: { browserShell: { chatWrite: (write: any) => { assert.equal(write.type, 'submit'); calls.push(plain(write.request)); return { ok: true } } } },
      runtimeSelectionForProviderExecution: () => runtime, stripTransientAttachmentData: () => [],
      startChatSubmissionTrace: () => ({ finish() {} }), chatSteerBlockReason: () => null,
    })
    assert.equal(calls.length, 1)
    const [call] = calls
    assert.equal(call.queue?.id, queue ? 'sent' : undefined)
    assert.deepEqual(call.context.runtime, runtime)
    assert.equal(call.request.model, runtime.model)
    assert.equal(call.request.agentExecutionMode, runtime.agentExecutionMode)
    assert.deepEqual(call.request.tabAttachments, tabAttachments)
    assert.deepEqual(call.request.messages[0].metadata.pageReferences, references)
    assert.equal(call.request.messages[0].metadata.tabAttachments, undefined)
  })
}

test('a provider permission fallback is sent beside the choice it replaces', async () => {
  const transport = source('renderer/features/chat/transport/submit-page-message.ts')
  const submit = find(transport, node => ts.isFunctionDeclaration(node) && node.name?.text === 'submitPageMessage')!
  const send = async (permissionMode: string) => {
    let request: any
    await evaluate(submit.getText(transport) + '\nsubmitPageMessage(context, message, {})', {
      context: { runtime: { provider: 'cursor', model: 'cursor/composer-2.5', permissionMode }, identity: { sessionId: 's', conversationId: 'c', scopeId: 'd' } },
      message: { clientMessageId: 'sent', text: 'Hi', displayText: 'Hi' }, pageReferencesFromTabAttachments,
      window: { browserShell: { chatWrite: (write: any) => { request = plain(write.request); return { ok: true } } } },
      runtimeSelectionForProviderExecution, stripTransientAttachmentData: () => [],
      startChatSubmissionTrace: () => ({ finish() {} }), chatSteerBlockReason: () => null,
    })
    return [request.context.runtime.permissionMode, request.selectedPermissionMode]
  }
  assert.deepEqual(await send('ask'), ['default', 'ask'])
  assert.deepEqual(await send('default'), ['default', undefined])
})

test('consuming a sent seed survives reload and queue-edit restores only that document context', () => {
  let url = withChatPageContextSeed('radius://chat/?id=chat', { chatId: 'chat', page })
  let stored = {}
  const history = { get state() { return stored }, replaceState(next: object, _unused: string, clean?: string | URL | null) {
    stored = next; if (clean) url = String(clean)
  } }
  const bootstrap = createChatPageContextBootstrap(url, history)
  bootstrap.dismiss(page.id)
  let reloaded = createChatPageContextBootstrap(url, history)
  assert.equal(pageContextForChat(reloaded.read().seed, 'chat', reloaded.read().dismissedPageContextId), null)
  reloaded.restore('tab:99')
  assert.equal(reloaded.read().dismissedPageContextId, page.id)
  reloaded.restore(page.id)
  reloaded = createChatPageContextBootstrap(url, history)
  assert.deepEqual(pageContextForChat(reloaded.read().seed, 'chat', reloaded.read().dismissedPageContextId), page)
  assert.equal(pageContextForChat(reloaded.read().seed, 'other-chat', null), null)
  assert.equal(createChatPageContextBootstrap('radius://chat/?id=chat').read().seed, undefined)
})

test('composer send, queue and edit paths keep the seed in exactly one place', () => {
  const main = readChatPageSource(
    'use-chat-submission.ts', 'use-chat-queue.ts', 'use-chat-attachments.tsx',
    'host-queue-feature.ts',
  )
  assert.equal((main.match(/consumePageContext\(mentionContexts\)/g) ?? []).length, 3,
    'start, ordinary send and the shared enqueue path each consume their snapshot once')
  assert.match(main, /pageReferences,\s+providerId:/)
  assert.equal((main.match(/echoUserMessage\(clientMessageId\)/g) ?? []).length, 3,
    'start, ordinary send and its retry use the same page reference')
  assert.match(main, /const shouldClearComposer = \(\) => options\.clearComposerOnSend !== false && !heldDraftChanged\(\)/)
  assert.match(main, /if \(!shouldClearComposer\(\)\) return[\s\S]*if \(options\.includeComposerAttachments !== false\) \{[^}]+consumePageContext\(mentionContexts\)/)
  assert.match(main, /if \(clearComposer && options\.includeComposerAttachments !== false\) \{\s+consumePageContext\(mentionContexts\)/)
  assert.match(main, /chatPageContextBootstrap\.restore\(seed\.page\.id\)/)
  assert.equal((main.match(/restoreQueuedPageContext\(queued\.mentionContexts(?: \?\? \[\])?\)/g) ?? []).length, 1)
  assert.equal((main.match(/restoreQueuedMessage\(queued\)/g) ?? []).length, 1)
})
