import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { isChatPageUrl, parseChatPageUrl } from '../../src/shared/chat/chat-url'
import { summarizeChatPageCommand, toChatPageCommand } from '../../src/renderer/features/tabs/hooks/chat-page-command'

const repoRoot = resolve(import.meta.dirname, '../..')

function readRadiusSource(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8')
}

test('draft runtime acknowledgment keeps the blank composer present and rejects conversation tabs', () => {
  const source = readRadiusSource('src/renderer/features/tabs/hooks/chat-command-bridge.ts')
  const ast = ts.createSourceFile('bridge.ts', source, ts.ScriptTarget.Latest, true)
  let handler: ts.Expression | undefined
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.name)
      && node.name.text === 'select-start-runtime') handler = node.initializer
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(handler, 'run the production draft command handler')
  const executable = ts.transpileModule(`globalThis.handle = ${handler.getText(ast)}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
  let tab: { tabId: number; url: string } | null = { tabId: 4, url: 'radius://chat/' }
  const calls: unknown[][] = []
  const sandbox = {
    getTab: () => tab, parseChatPageUrl, DEFAULT_CHAT_CHROME_TITLE: 'New Chat',
    rendererChatRuntimeService: { setStartRuntimeSelection: (...args: unknown[]) => calls.push(['runtime', ...args]) },
    sendChatSnapshot: (...args: unknown[]) => calls.push(['snapshot', ...args]),
    handle: undefined as unknown as (command: unknown) => { handled: boolean },
  }
  vm.createContext(sandbox)
  vm.runInContext(executable, sandbox)
  const runtime = { provider: 'codex-bridge', model: 'codex-bridge/gpt-5.4', intelligenceLevel: 'xhigh', speed: 'fast', revision: 3 }
  const command = { type: 'select-start-runtime', runtime }
  assert.equal(sandbox.handle(command).handled, true)
  assert.deepEqual(calls, [['runtime', 4, runtime], ['snapshot', null, true, 'New Chat']],
    'persist before acknowledging an existing blank composer, never a missing chat')
  tab = { tabId: 4, url: 'radius://chat/?id=existing' }
  assert.equal(sandbox.handle(command).handled, false)
  tab = null
  assert.equal(sandbox.handle(command).handled, false)
  assert.equal(calls.length, 2, 'rejected commands do not change runtime or publish a snapshot')
})

test('chat bridge ready recovery keeps blank chat pages idle', () => {
  const bridgeSource = readRadiusSource('src/renderer/features/tabs/hooks/chat-command-bridge.ts')

  assert.match(
    bridgeSource,
    /const effectiveChatId = getSurfaceBinding\(\)\?\.conversationId[\s\S]*?\?\? chatId[\s\S]*?\?\? resolveReadyChatIdForActiveTab/,
    'handleReady should prefer an explicit surface binding, then route and restored tab metadata',
  )
  assert.match(
    bridgeSource,
    /const runChatReadyForUrl = \(url: string \| undefined\) => \{[\s\S]*const urlChatId = parseChatPageUrl\(resolvedUrl\)[\s\S]*handleReady\(urlChatId\)/,
    'ready recovery should call handleReady even for a bare radius://chat/ URL',
  )
  assert.match(
    bridgeSource,
    /if \(!effectiveChatId\) \{[\s\S]*sendChatSnapshot\(null, true, DEFAULT_CHAT_CHROME_TITLE,[\s\S]*startContext\)[\s\S]*return/,
    'blank chat pages should publish an idle snapshot instead of creating a conversation on ready',
  )
  assert.doesNotMatch(
    bridgeSource,
    /ready-newtab-open-chat-current-tab/,
    'blank chat pages must not be promoted to conversation chats just because the page became ready',
  )
  assert.doesNotMatch(
    bridgeSource,
    /void openChatInCurrentTab\(\{[\s\S]*transitionInPlace: true/,
    'ready handling must not navigate the tab in place unless the user actually starts a chat',
  )
})

test('chat bridge resends the surface snapshot when the active tab switches worktrees', () => {
  const bridgeSource = readRadiusSource('src/renderer/features/tabs/hooks/chat-command-bridge.ts')

  // Selecting/attaching/clearing a project (worktree) updates the tab-extras
  // store but issues no chat:command, so the bridge must observe that store and
  // resend the snapshot — otherwise the chat surface keeps rendering the stale
  // `surface.project`, leaving the worktree dropdown pinned to the old workspace.
  assert.match(
    bridgeSource,
    /browserShellTabExtrasStore\.subscribe\(\(\) => \{[\s\S]*activeTabProjectAttachmentSignature\(\)[\s\S]*scheduleActiveTabSnapshotRefresh\(\)/,
    'the bridge should resend the snapshot when the active tab project attachment changes',
  )
  assert.match(
    bridgeSource,
    /const activeTabProjectAttachmentSignature = \(\): string => \{[\s\S]*browserShellTabExtrasStore\.getExtras\(activeTab\.tabId\)[\s\S]*extras\?\.projectPath[\s\S]*extras\?\.workspaceId/,
    'the project-attachment signature should key off the active tab worktree fields',
  )
  assert.match(
    bridgeSource,
    /const scheduleActiveTabSnapshotRefresh = \(\) => \{[\s\S]*runChatReadyForUrl\(getTab\(\)\?\.url\)/,
    'the deferred refresh should update this tab without reloading durable history on every settings or queue change',
  )
  assert.match(
    bridgeSource,
    /subscribeProjectGitSurfaceStatus\(\(projectPath\) => \{[\s\S]*getDeps\(\)\.getBrowserTabExtras\(/,
    'project-git updates should resolve tab extras through the bridge dependency accessor',
  )
})

test('chat bridge terminal fallback sends one toggle message', () => {
  const bridgeSource = readRadiusSource('src/renderer/features/tabs/hooks/chat-command-bridge.ts')
  const cellTopBarSource = readRadiusSource('src/renderer/features/shell/components/browser-cell-top-bar.tsx')

  assert.match(
    bridgeSource,
    /const postTerminalToggleToInternalPage = \(options: \{ focusIfOpen\?: boolean \} = \{\}\) => \{[\s\S]*const payload = options\.focusIfOpen === true \? \{ focusIfOpen: true \} : \{\}[\s\S]*typeof wc\.sendToInternalPage === 'function'[\s\S]*wc\.sendToInternalPage\('newtab:toggle-terminal', payload\)[\s\S]*return[\s\S]*typeof wc\.internalPages\?\.postMessage === 'function'[\s\S]*wc\.internalPages\.postMessage\('newtab:toggle-terminal', payload\)[\s\S]*return[\s\S]*typeof wc\.internalPages\?\.send === 'function'[\s\S]*wc\.internalPages\.send\('newtab:toggle-terminal', payload\)/,
    'fallback terminal toggle should prefer the host-to-page transport while still sending exactly one toggle message',
  )
  assert.doesNotMatch(
    bridgeSource,
    /postMessage\?\.\('chat:toggle-terminal'[\s\S]*postMessage\?\.\('newtab:toggle-terminal'/,
    'chat and newtab aliases both toggle the same dock, so sending both cancels the click',
  )
  assert.match(
    cellTopBarSource,
    /typeof wc\?\.sendToInternalPage === 'function'[\s\S]*wc\.sendToInternalPage\('newtab:toggle-terminal'[\s\S]*return true[\s\S]*typeof wc\?\.internalPages\?\.postMessage === 'function'[\s\S]*return true[\s\S]*typeof wc\?\.internalPages\?\.send === 'function'[\s\S]*return true/,
    'chrome terminal button should also use exactly one available bridge transport',
  )
  assert.doesNotMatch(
    cellTopBarSource,
    /executeJavaScript[\s\S]*newtab:toggle-terminal/,
    'terminal toggles should stay on the internal-page bridge instead of injecting DOM events',
  )
})

test('rename-conversation command normalizes input, avoids logging title text, and updates the active conversation', () => {
  const parsed = toChatPageCommand({
    type: 'rename-conversation',
    chatId: ' chat-42 ',
    title: '  Renamed   Chat  ',
  })
  assert.deepEqual(parsed, {
    type: 'rename-conversation',
    chatId: 'chat-42',
    title: 'Renamed Chat',
  })
  assert.deepEqual(summarizeChatPageCommand(parsed), {
    parsed: true,
    type: 'rename-conversation',
    chatId: 'chat-42',
  })
  assert.equal(toChatPageCommand({ type: 'rename-conversation', chatId: 'chat-42', title: '   ' }), null)
  assert.equal(toChatPageCommand({ type: 'rename-conversation', chatId: '   ', title: 'Valid' }), null)

  const source = readRadiusSource('src/renderer/features/tabs/hooks/chat-command-bridge.ts')
  const ast = ts.createSourceFile('bridge.ts', source, ts.ScriptTarget.Latest, true)
  let handler: ts.Expression | undefined
  let resolveTabChatId: ts.FunctionDeclaration | undefined
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.name)
      && node.name.text === 'rename-conversation') handler = node.initializer
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'resolveReadyChatIdForActiveTab') resolveTabChatId = node
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(handler, 'run the production rename-conversation command handler')
  assert.ok(resolveTabChatId, 'run the production tab conversation lookup')
  const executable = ts.transpileModule(`${resolveTabChatId.getText(ast)}\nglobalThis.handle = ${handler.getText(ast)}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
  const calls: unknown[][] = []
  const session = {
    identity: {
      scopeId: 'scope:project:demo',
      conversation: { id: 'chat-42', label: 'Old Title' },
    },
  }
  let tab: { tabId: number; url: string } | null = { tabId: 7, url: 'radius://chat/?id=chat-42' }
  let restoredChatId: string | null = null
  const sandbox = {
    currentSession: (chatId: string) => (chatId === 'chat-42' ? session : null),
    getTab: () => tab,
    getDeps: () => ({ getBrowserTabExtras: () => ({ activeConversationId: restoredChatId }) }),
    isChatPageUrl,
    parseChatPageUrl,
    rendererChatConversationService: {
      updateConversationLabel: (...args: unknown[]) => {
        calls.push(['label', ...args])
        return true
      },
    },
    rendererTabProductService: {
      setTabTitleOverride: (...args: unknown[]) => {
        calls.push(['override', ...args])
        return true
      },
    },
    handleReady: (...args: unknown[]) => calls.push(['ready', ...args]),
    handle: undefined as unknown as (command: unknown) => { handled: boolean },
  }
  vm.createContext(sandbox)
  vm.runInContext(executable, sandbox)
  assert.equal(sandbox.handle(parsed).handled, true)
  assert.deepEqual(structuredClone(calls), [
    ['label', null, 'chat-42', 'Renamed Chat', { source: 'user', replacePolicy: 'always' }],
    ['override', 7, 'Renamed Chat'],
    ['ready', 'chat-42', 'page'],
  ])
  assert.equal(sandbox.handle({ type: 'rename-conversation', chatId: 'other-chat', title: 'Nope' }).handled, false)

  const tabEffectsFor = (nextTab: typeof tab, activeConversationId: string | null = null) => {
    tab = nextTab
    restoredChatId = activeConversationId
    calls.length = 0
    assert.equal(sandbox.handle(parsed).handled, true)
    assert.equal(calls[0]?.[0], 'label', 'the conversation itself is always renamed')
    return structuredClone(calls.slice(1))
  }
  assert.deepEqual(tabEffectsFor({ tabId: 8, url: 'radius://chat/?id=other-chat' }), [],
    'a late rename must not retitle or re-select a tab that moved to another conversation')
  assert.deepEqual(tabEffectsFor({ tabId: 9, url: 'https://example.com/' }), [])
  assert.deepEqual(tabEffectsFor({ tabId: 10, url: 'radius://chat/' }, 'chat-42'), [
    ['override', 10, 'Renamed Chat'],
    ['ready', 'chat-42', 'page'],
  ], 'a restored chat tab without an id in its URL still takes the new title')
  assert.deepEqual(tabEffectsFor({ tabId: 10, url: 'radius://chat/' }, 'other-chat'), [])
  assert.deepEqual(tabEffectsFor(null), [])
})
