import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../../src/renderer/features/chat/transport/browser-shell-chat-persistence.ts', import.meta.url), 'utf8')
const executable = ts.transpileModule(source.replace(/^import .*$/gm, '').replace('export function', 'function'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText

test('provider commands share one read and never overwrite a live session', async () => {
  let reads = 0
  let resolve!: (data: { messages: string[] }) => void
  let messages: string[] = []
  const identity = { scopeId: 'scope', sessionId: 'chat', persistenceRootPath: 'root' }
  const prepare = vm.runInNewContext(executable + '\nprepareProviderHistory', {
    sessions: {
      getMessages: () => messages, isStreaming: () => false,
      setMessages: (_scope: string, _session: string, next: string[]) => { messages = next },
    },
    window: { browserShell: { loadChatHistory() { reads++; return new Promise(done => { resolve = done }) } } },
  })
  const loading = prepare(identity)
  assert.equal(prepare(identity), loading)
  assert.equal(reads, 1)
  messages = ['live']
  resolve({ messages: ['older'] })
  await loading
  assert.deepEqual(messages, ['live'])
  assert.equal(prepare(identity), undefined)
  messages = []
  const restored = prepare(identity)
  resolve({ messages: ['restored'] })
  await restored
  assert.deepEqual(messages, ['restored'])
  assert.equal(reads, 2)
})
