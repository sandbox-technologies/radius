import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

const repoRoot = join(import.meta.dirname, '../../..')

test('permission replies are acknowledged and routed by the active turn provider', async () => {
  const [mainSource, replySource, automationSource, serviceSource, preloadSource] = await Promise.all([
    readFile(join(repoRoot, 'radius/src/main/index.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/main/lib/chat/chat-permission-reply.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/main/features/automation/automation-server.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/main/lib/agent-runtime/extensions/service.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/preload/lib/browser-shell.ts'), 'utf8'),
  ])

  assert.match(preloadSource, /ipcRenderer\.invoke\(\s*CHAT_PERMISSION_REPLY_CHANNEL/)
  // Every way of answering a chat's own prompt (the chat surface over IPC, the
  // CLI over the automation socket) goes through the one function that delivers
  // and journals it. The IPC handler first offers the reply to a subagent that
  // is waiting on it, so look at the whole handler, not a fixed number of
  // characters after the channel name.
  const handlerStart = mainSource.search(/ipcMain\.handle\(\s*CHAT_PERMISSION_REPLY_CHANNEL,/)
  assert.ok(handlerStart > 0, 'main registers a handler for permission replies')
  const handlerEnd = mainSource.indexOf('ipcMain.handle(', handlerStart + 1)
  const handlerSource = mainSource.slice(handlerStart, handlerEnd === -1 ? undefined : handlerEnd)
  assert.match(handlerSource, /call\('replyToChatPermission', payload\)/)
  assert.match(automationSource, /replyToPermission: replyToChatPermission|replyToChatPermission/)
  assert.match(replySource, /const provider = await chatTurnService\.pendingPermissionProvider\(/)
  assert.match(
    replySource,
    /respondToRuntimeManagedAgentPermission\(provider, payload\)/,
  )
  assert.match(serviceSource, /provider: BrowserShellRuntimeProvider,\s*input: BrowserShellPermissionReplyPayload/)
  const relayFunctionStart = serviceSource.indexOf('export async function respondToRuntimeManagedAgentPermission(')
  const relayFunctionEnd = serviceSource.indexOf('\nexport async function ', relayFunctionStart + 1)
  assert.doesNotMatch(serviceSource.slice(relayFunctionStart, relayFunctionEnd), /input\.provider/)

  const relayIndex = replySource.indexOf('await respondToRuntimeManagedAgentPermission(provider, payload)')
  const recordIndex = replySource.indexOf('chatTurnService.recordPermissionResolved(payload)', relayIndex)
  assert.ok(relayIndex > 0)
  assert.ok(recordIndex > relayIndex, 'resolution is journaled only after the harness acknowledges delivery')
})

test('external harness permission responses report whether a worker waiter was settled', async () => {
  const [workerSource, managerSource, routerSource] = await Promise.all([
    readFile(join(repoRoot, 'radius/src/main/lib/agent-runtime/extensions/agent-harness-worker.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/main/lib/agent-runtime/extensions/external-process-manager.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/main/lib/agent-runtime/permission-router.ts'), 'utf8'),
  ])

  assert.match(workerSource, /return \{ handled: resolvePermissionReply\(params\) \}/)
  assert.match(managerSource, /return result\.handled === true/)
  assert.match(routerSource, /resolvePermissionReply\([^)]*\): boolean/)
})

test('radius chat pages preserve the permission acknowledgement round trip', async () => {
  const [shimSource, dispatchSource] = await Promise.all([
    readFile(join(repoRoot, 'radius/src/renderer/features/radius-core-surfaces/browser-shell-shim.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/renderer/features/radius-core-surfaces/host-api-dispatch.ts'), 'utf8'),
  ])

  assert.match(shimSource, /requestOne\(client, 'agent\.replyToPermission', payload\)/)
  assert.match(dispatchSource, /return await browserShell\.chatPermissionReply\(/)
})
