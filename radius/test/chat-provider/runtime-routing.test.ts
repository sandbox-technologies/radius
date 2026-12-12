import { readChatPageSource } from '../helpers/chat-page-source.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID,
  CODEX_BRIDGE_PROVIDER_ID,
} from '../../src/shared/codex/codex-bridge-runtime.ts'
import {
  CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID,
  CURSOR_AGENT_PROVIDER_ID,
} from '../../src/shared/cursor/cursor-agent-runtime.ts'
import {
  clearBrowserShellChatContext,
  getBrowserShellChatContext,
  setBrowserShellChatContext,
} from '../../src/renderer/features/chat/host/browser-shell-chat-context-registry.ts'
import type {
  BrowserShellChatContext,
} from '../../src/renderer/features/chat/host/browser-shell-chat-host.tsx'
import {
  resolveBrowserShellRuntimeSelection,
  resolveBrowserShellRuntimeSelectionForModelSelection,
} from '../../src/renderer/features/chat/runtime/browser-shell-runtime-selection.ts'

function testChatContext({
  scopeId,
  sessionId,
  provider,
  model,
  revision,
  url,
}: {
  scopeId: string
  sessionId: string
  provider: string
  model: string
  revision: number
  url: string
}): BrowserShellChatContext {
  const runtime = resolveBrowserShellRuntimeSelection({
    patch: {
      provider,
      model,
      revision,
      agentExecutionMode: 'project',
    },
  })
  const browserTab = {
    tabId: '1',
    title: 'Test Tab',
    url,
  }
  return {
    identity: {
      browserTabId: 1,
      conversationId: 'test-conversation',
      sessionId,
      scopeId,
      persistenceRootPath: `test:${scopeId}:${sessionId}`,
      cwdPath: '/tmp/test-project',
    },
    runtime,
    currentBrowserTab: browserTab,
    visibleBrowserTabs: [browserTab],
    openBrowserTabs: [browserTab],
    browserUrl: url,
    capabilities: {
      images: provider !== CURSOR_AGENT_PROVIDER_ID,
      attachments: provider !== CURSOR_AGENT_PROVIDER_ID,
      pdfs: provider !== CURSOR_AGENT_PROVIDER_ID,
      mcp: false,
      skills: provider !== CURSOR_AGENT_PROVIDER_ID,
      checkpoints: false,
    },
  }
}

test('runtime model-selection helper switches to the explicit harness provider', () => {
  const runtime = resolveBrowserShellRuntimeSelection({
    patch: {
      provider: CODEX_BRIDGE_PROVIDER_ID,
      model: CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID,
    },
  })
  const nextRuntime = resolveBrowserShellRuntimeSelectionForModelSelection({
    runtime,
    selection: {
      provider: CURSOR_AGENT_PROVIDER_ID,
      model: CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID,
    },
  })

  assert.equal(nextRuntime.provider, CURSOR_AGENT_PROVIDER_ID)
  assert.equal(nextRuntime.model, CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID)
})

test('fresh chat start composer preserves harness selection before first send', async () => {
  const internalChatSource = readChatPageSource(
    'use-chat-model-controls.ts', 'use-chat-submission.ts', 'use-chat-runtime-selection.ts',
    'chat-send-payload.ts', 'use-chat-queue.ts',
  )

  const modelChangeStart = internalChatSource.indexOf('const handleModelChange')
  const modelChangeEnd = internalChatSource.indexOf('const handleIntelligenceChange')
  const modelChangeBlock = internalChatSource.slice(modelChangeStart, modelChangeEnd)

  assert.match(internalChatSource, /const \[startRuntimeOverride, setStartRuntimeOverride\]/)
  assert.match(internalChatSource, /const \[conversationRuntimeOverride, setConversationRuntimeOverride\]/)
  assert.match(internalChatSource, /const localRuntimeOverride = conversationRuntimeOverride\?\.chatId === resolvedChatId/)
  assert.match(internalChatSource, /resolveChatPageRuntime\(\{[\s\S]*?localRuntimeOverride, firstSubmitRuntime/)
  assert.match(internalChatSource, /resolveBrowserShellRuntimeSelectionForModelSelection\({/)
  assert.match(internalChatSource, /const applyOptimisticRuntimePatch = React\.useCallback/)
  assert.match(modelChangeBlock, /applyOptimisticRuntimePatch\(runtimePatch, 'model'\)[\s\S]*if \(!resolvedChatId\) return/)
  assert.match(internalChatSource, /debugHarnessSelection\('internal-chat:optimistic-runtime-selected'/)
  assert.match(internalChatSource, /debugHarnessSelection\('internal-chat:start-chat-runtime-sent'/)
  assert.match(internalChatSource, /const sendRuntime = runtimeForModelSelection\(content\.modelSelection\)/)
  assert.match(internalChatSource, /post\('newtab:start-chat'[\s\S]*runtime: \{[\s\S]*provider: sendRuntime\.provider,[\s\S]*model: sendRuntime\.model/)
})

test('existing chat pages defer settings-triggered snapshot refresh until host runtime updates', async () => {
  const bridgeSource = await readFile(
    join(
      import.meta.dirname,
      '../../src/renderer/features/tabs/hooks/chat-command-bridge.ts',
    ),
    'utf8',
  )

  assert.match(bridgeSource, /const scheduleActiveTabSnapshotRefresh = \(\) => \{[\s\S]*?setTimeout/)
  assert.match(bridgeSource, /scheduleActiveTabSnapshotRefresh\(\)/)
  assert.match(bridgeSource, /runChatReadyForUrl\(getTab\(\)\?\.url\)/)
  assert.match(bridgeSource, /if \(activeTabSnapshotRefreshTimer\) clearTimeout\(activeTabSnapshotRefreshTimer\)/)
})

test('internal chat page uses select-runtime and host pushes runtime revision snapshots', async () => {
  const [internalChatSource, bridgeSource, bridgeRuntimeSource, bridgeBootstrapSource] = await Promise.all([
    readChatPageSource(
      'use-chat-model-controls.ts', 'use-chat-submission.ts', 'use-chat-runtime-selection.ts',
      'chat-send-payload.ts', 'use-chat-queue.ts',
    ),
    readFile(
      join(
        import.meta.dirname,
        '../../src/renderer/features/tabs/hooks/chat-command-bridge.ts',
      ),
      'utf8',
    ),
    readFile(
      join(
        import.meta.dirname,
        '../../src/renderer/features/tabs/runtime/renderer-chat-internal-page-runtime-service.ts',
      ),
      'utf8',
    ),
    readFile(
      join(
        import.meta.dirname,
        '../../src/renderer/features/tabs/runtime/renderer-chat-internal-page-runtime.ts',
      ),
      'utf8',
    ),
  ])

  assert.match(internalChatSource, /type: 'select-runtime'/)
  assert.doesNotMatch(internalChatSource, /type: 'update-runtime'/)
  assert.match(bridgeSource, /'select-runtime': handleRuntimeSelectionCommand/)
  assert.match(bridgeSource, /'update-runtime': handleRuntimeSelectionCommand/)
  assert.match(bridgeSource, /resolveBrowserShellRuntimeSelection\({/)
  assert.match(bridgeSource, /selectedSession = \{ identity: session\.identity, context: optimisticContext \}/)
  assert.match(bridgeSource, /setBrowserShellChatContext\(\s*optimisticContext\.identity\.scopeId/)
  assert.match(bridgeSource, /chatSnapshotRefreshByWebContentsId/)
  assert.match(bridgeRuntimeSource, /runtimeSelectionRevision: chatState\.runtimeSelectionRevision/)
  assert.match(bridgeBootstrapSource, /refresh: refreshInstalledChatBridgeSnapshot/)
})

test('chat page send commands carry the selected runtime and bridge applies it before routing', async () => {
  const [contractSource, internalChatSource, bridgeSource] = await Promise.all([
    readFile(
      join(
        import.meta.dirname,
        '../../src/shared/internal-pages/contracts/chat.ts',
      ),
      'utf8',
    ),
    readChatPageSource(
      'use-chat-model-controls.ts', 'use-chat-submission.ts', 'use-chat-runtime-selection.ts',
      'chat-send-payload.ts', 'use-chat-queue.ts',
    ),
    readFile(
      join(
        import.meta.dirname,
        '../../src/renderer/features/tabs/hooks/chat-command-bridge.ts',
      ),
      'utf8',
    ),
  ])

  assert.match(contractSource, /type: 'send'[\s\S]*?runtime\?: Partial<BrowserShellRuntimeSelection>/)
  assert.match(contractSource, /type: 'steer'[\s\S]*?runtime\?: Partial<BrowserShellRuntimeSelection>/)
  assert.match(internalChatSource, /function runtimeCommandSnapshot\(runtime: BrowserShellRuntimeSelection\)/)
  assert.match(internalChatSource, /const runtimeForModelSelection = React\.useCallback/)
  assert.match(internalChatSource, /resolveBrowserShellRuntimeSelectionForModelSelection\({/)
  assert.match(internalChatSource, /internal-chat:content-runtime-override/)
  assert.match(internalChatSource, /type: 'send'[\s\S]*?runtime: runtimeCommandSnapshot\(sendRuntime\)/)
  assert.match(internalChatSource, /type: 'steer'[\s\S]*?runtime: runtimeCommandSnapshot\(sendRuntime\)/)
  assert.match(bridgeSource, /function toRuntimeSelectionPatch\(value: unknown\)/)
  assert.match(bridgeSource, /const runtime = toRuntimeSelectionPatch\(message\.runtime\)/)
  assert.match(bridgeSource, /contextWithCommandRuntime\(/)
  assert.match(bridgeSource, /ensureCommandSession\(command\.chatId, command\.runtime, 'send'\)/)
  assert.match(bridgeSource, /ensureCommandSession\(command\.chatId, command\.runtime, 'steer'\)/)
  assert.match(bridgeSource, /chat-bridge:command-runtime-applied/)
  assert.match(bridgeSource, /getDeps\(\)\.setRuntimeSelection\(context\.identity\.conversationId/)
  assert.match(bridgeSource, /chat-bridge:command-runtime-committed/)
})

test('host send and transport preserve explicit selected runtime fields', async () => {
  const [sendHookSource, sessionHookSource, transportSource] = await Promise.all([
    readFile(
      join(
        import.meta.dirname,
        '../../src/renderer/features/chat/host/hooks/use-chat-send.ts',
      ),
      'utf8',
    ),
    readFile(
      join(
        import.meta.dirname,
        '../../src/renderer/features/chat/host/hooks/use-browser-shell-chat-session.ts',
      ),
      'utf8',
    ),
    readFile(
      join(
        import.meta.dirname,
        '../../src/renderer/features/chat/transport/browser-shell-chat-transport.ts',
      ),
      'utf8',
    ),
  ])

  assert.match(sendHookSource, /modelSelection\?: ChatInputModelSelection/)
  assert.match(sendHookSource, /resolveBrowserShellRuntimeSelectionForModelSelection\({/)
  assert.doesNotMatch(sendHookSource, /function runtimeForModelSelection/)
  assert.match(sendHookSource, /runtime,[\s\S]*body: \{[\s\S]*model: runtime\.model,[\s\S]*provider: runtime\.provider/)
  assert.match(sendHookSource, /preparedRuntimeMetadata\(chatContext, stampedRuntime\)/)
  assert.match(sessionHookSource, /model: options\?\.body\?\.model \?\? host\.runtime\.model/)
  assert.match(sessionHookSource, /provider: options\?\.body\?\.provider \?\? host\.runtime\.provider/)
  assert.match(sessionHookSource, /agentExecutionMode: options\?\.body\?\.agentExecutionMode \?\? host\.runtime\.agentExecutionMode/)
  assert.match(transportSource, /function effectiveRuntimeForRequest/)
  assert.match(transportSource, /chat-transport:runtime-from-request/)
  assert.match(transportSource, /const baseContext = getBrowserShellChatContext\(request\.scopeId, sessionId\)/)
  assert.match(transportSource, /const context = contextWithRequestRuntime\(request, baseContext\)/)
  assert.match(transportSource, /runtimeSelectionForProviderExecution\(\s*effectiveRuntimeForRequest\(request, context\),?\s*\)/)
  assert.match(transportSource, /context,[\s\S]*request: withRuntimeRequestFields\(request, context\)/)
})

test('chat context registry preserves fresher runtime revisions while accepting context updates', () => {
  const scopeId = 'test-runtime-revision-scope'
  const sessionId = 'test-runtime-revision-session'
  clearBrowserShellChatContext(scopeId, sessionId)

  setBrowserShellChatContext(
    scopeId,
    sessionId,
    testChatContext({
      scopeId,
      sessionId,
      provider: CURSOR_AGENT_PROVIDER_ID,
      model: CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID,
      revision: 3,
      url: 'https://old.example/',
    }),
  )
  setBrowserShellChatContext(
    scopeId,
    sessionId,
    testChatContext({
      scopeId,
      sessionId,
      provider: CODEX_BRIDGE_PROVIDER_ID,
      model: CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID,
      revision: 2,
      url: 'https://new.example/',
    }),
  )

  const preserved = getBrowserShellChatContext(scopeId, sessionId)
  assert.equal(preserved?.runtime.provider, CURSOR_AGENT_PROVIDER_ID)
  assert.equal(preserved?.runtime.model, CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID)
  assert.equal(preserved?.runtime.revision, 3)
  assert.equal(preserved?.currentBrowserTab?.url, 'https://new.example/')
  assert.equal(preserved?.browserUrl, 'https://new.example/')

  setBrowserShellChatContext(
    scopeId,
    sessionId,
    testChatContext({
      scopeId,
      sessionId,
      provider: CODEX_BRIDGE_PROVIDER_ID,
      model: CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID,
      revision: 4,
      url: 'https://latest.example/',
    }),
  )

  const advanced = getBrowserShellChatContext(scopeId, sessionId)
  assert.equal(advanced?.runtime.provider, CODEX_BRIDGE_PROVIDER_ID)
  assert.equal(advanced?.runtime.revision, 4)
  assert.equal(advanced?.currentBrowserTab?.url, 'https://latest.example/')

  clearBrowserShellChatContext(scopeId, sessionId)
})

test('existing chat streaming snapshots use the latest runtime context after settings changes', async () => {
  const bridgeSource = await readFile(
    join(
      import.meta.dirname,
      '../../src/renderer/features/tabs/hooks/chat-command-bridge.ts',
    ),
    'utf8',
  )

  assert.match(bridgeSource, /const latestSessionForSnapshot = \(/)
  assert.match(
    bridgeSource,
    /BrowserShellStreamingSessionService\.subscribe\([\s\S]*?const latestSession = latestSessionForSnapshot\(selected, context\)[\s\S]*?latestSession\.context[\s\S]*?state/,
  )
  assert.match(
    bridgeSource,
    /browserShellRadiusTurnStore\.subscribe\([\s\S]*?const latestSession = latestSessionForSnapshot\(selected, context\)[\s\S]*?latestSession\.context/,
  )
  assert.doesNotMatch(
    bridgeSource,
    /sendChatSnapshot\(\s*selected\.conversation\.id,\s*true,\s*selected\.conversation\.label,\s*selected,\s*context,\s*seed,\s*state,?\s*\)/,
  )
})

test('chat turn routing fails unsupported harnesses instead of falling back to Pi', async () => {
  const source = await readFile(
    join(
      import.meta.dirname,
      '../../src/main/lib/chat/chat-turn-service.ts',
    ),
    'utf8',
  )

  assert.match(source, /const extension = getRuntimeManagedAgentExtensionForProvider\(provider\)/)
  assert.match(source, /return extension \? provider : null/)
  assert.match(source, /unsupported-runtime: Harness unavailable/)
  assert.match(source, /active\.source !== PI_RUNTIME_PROVIDER_ID/)
  assert.doesNotMatch(source, /getRuntimeManagedAgentExtensionForProvider\(provider\) \? provider : 'pi'/)
})

test('active turn steering is scoped to the selected harness runtime', async () => {
  const source = await readFile(
    join(
      import.meta.dirname,
      '../../src/main/lib/chat/chat-turn-service.ts',
    ),
    'utf8',
  )

  assert.match(source, /const source = activeTurnSourceForRequest\(request\)[\s\S]*?const modelId = modelIdForRequest\(request, source\)[\s\S]*?findActiveTurnForRequest\(request, cwd, source, modelId\)/)
  assert.match(source, /requestedSource: BrowserShellRuntimeProvider/)
  assert.match(source, /requestedModelId: string/)
  assert.match(source, /active\.source !== requestedSource \|\| active\.modelId !== requestedModelId/)
  assert.match(source, /chat-turn-service:skip-active-runtime-mismatch/)
  assert.match(source, /existingSource: existingActive\.source/)
  assert.match(source, /requestedSource: source/)
})

test('browser-shell bound chat sessions refresh when runtime selection changes', async () => {
  const source = await readFile(
    join(
      import.meta.dirname,
      '../../src/renderer/features/chat/host/hooks/use-browser-shell-chat-session.ts',
    ),
    'utf8',
  )
  assert.match(source, /const chatContext = resolveChatContext\(identity\)/)
  assert.doesNotMatch(source, /React\.useMemo\(\s*\(\) => resolveChatContext\(identity\)/)
  assert.match(source, /BrowserShellStreamingSessionService\.setModel\(scopeId, sessionId, chatContext\.runtime\.model\)/)
})
