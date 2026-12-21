import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { chatSteerAttachments, chatSteerFileAttachments } from '../../src/shared/chat/steer-attachments'
import { chatSteerBlockReason } from '../../src/renderer/features/chat/host/chat-steer-policy'
import type { BrowserShellChatTurnSteerRequest, BrowserShellChatTurnSteerResponse } from '../../src/shared/chat/contracts'
function parse(relative: string) {
  return ts.createSourceFile(relative, readFileSync(new URL(relative, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
}
const bridge = parse('../../src/renderer/features/tabs/hooks/chat-command-bridge.ts')
const install = bridge.statements.find((node): node is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(node) && node.name?.text === 'installChatCommandBridge')!
const handlers = install.body!.statements.filter(node => ts.isVariableStatement(node)
  && node.declarationList.declarations.some(declaration => ['isDuplicateMessage', 'handleSteerCommand', 'updateQueue'].includes(declaration.name.getText(bridge))))
const toImage = bridge.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'toSteerImage')!
const compiled = ts.transpileModule([
  'const handledClientMessageIds = new Set()',
  toImage.getText(bridge),
  ...handlers.map(node => node.getText(bridge)),
  'exports.direct = handleSteerCommand',
  'exports.queue = updateQueue',
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

export function fixture(chatQueue?: (command: unknown) => Promise<boolean>) {
  const fallback: unknown[] = []
  const requests: BrowserShellChatTurnSteerRequest[] = []
  const results: unknown[] = []
  let reply!: (response: BrowserShellChatTurnSteerResponse) => void
  let active: { turnId: string; requestId: string } | null = { turnId: 'turn', requestId: 'request' }
  const exports = {} as { direct: (command: unknown) => unknown; queue: (command: unknown) => unknown }
  vm.runInNewContext(compiled, {
    exports, Error, chatSteerAttachments, chatSteerFileAttachments, chatSteerBlockReason,
    activeChatTarget: () => ({ active }), stripTransientAttachmentData: (a: unknown) => a,
    logChatSendDebug() {}, warnChatSendDebug() {}, wc: {},
    getDeps: () => ({ beginConversationTurn() {} }),
    ensureCommandSession: () => ({ identity: { scopeId: 'scope', conversation: { id: 'chat' } },
      context: { runtime: { provider: 'codex-bridge', model: 'test' } } }),
    enqueuePageChatMessage: async (_context: unknown, message: unknown) => { fallback.push(message) },
    fanOutInternalPageMessage: (_wc: unknown, _event: string, result: unknown) => results.push(result),
    window: { browserShell: {
      chatQueue,
      chatTurnActiveForConversation: async () => active ?? {},
      chatTurnSteer: (request: BrowserShellChatTurnSteerRequest) => {
        requests.push(request)
        return new Promise(resolve => { reply = resolve })
      },
    } },
  })
  return { requests, results, fallback, direct: exports.direct, queue: exports.queue,
    reply: (result: BrowserShellChatTurnSteerResponse) => reply(result),
    replace: () => { active = { turnId: 'other', requestId: 'another' } },
    stop: () => { active = null },
    file: { id: 'f', originalName: 'foo.pdf', mimeType: 'application/pdf', dataUrl: 'data:application/pdf;base64,YQ==' },
  }
}
