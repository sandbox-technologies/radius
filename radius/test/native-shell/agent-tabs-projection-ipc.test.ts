import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import * as channels from '../../src/shared/tabs/agent-tabs'
import { AgentTabsOwnershipStore } from '../../src/shared/tabs/agent-tabs-ownership-store'

function fixture() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const frame = { url: 'radius://trusted-shell' }
  const sent: unknown[] = []
  const sender = Object.assign(new EventEmitter(), { id: 5, mainFrame: frame, isDestroyed: () => false,
    send: (channel: string, payload: unknown) => { sent.push({channel,payload}) } })
  const window = { webContents: sender, isDestroyed: () => false }
  const policy = new AgentTabsOwnershipStore()
  policy.set(42, { ownership: 'owned', controlLease: { requestId: 'request', turnId: 'turn', token: 'secret' } }, 'private-owner-key')
  const file = resolve(import.meta.dirname, '../../src/main/features/browser-harness/agent-tabs/agent-tabs-projection-ipc.ts')
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} as typeof import('../../src/main/features/browser-harness/agent-tabs/agent-tabs-projection-ipc') }
  runInNewContext(compiled, { module, exports: module.exports,
    require: (id: string) => {
      if (id === 'electron') return { BrowserWindow: { fromWebContents: (value: unknown) => value === sender ? window : null },
        ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) } }
      if (id === '@shared/tabs/agent-tabs') return channels
      if (id === './native-agent-tabs-registry') return { agentTabsProjection: () => policy.snapshot(new Set([42])),
        observeAgentTabsProjection: policy.subscribe }
      throw new Error(`Unexpected dependency: ${id}`)
    },
  }, { filename: file })
  module.exports.registerAgentTabsProjectionIpc((_window, url) => url === 'radius://trusted-shell')
  const event = { sender, senderFrame: frame }
  const invoke = (channel: string, token: unknown) => handlers.get(channel)?.(event, token)
  return { event, invoke, sender, sent, policy }
}

test('only the trusted owning document receives agent policy and lease projections', () => {
  const f = fixture()
  f.event.senderFrame = { url: f.sender.mainFrame.url }
  assert.throws(() => f.invoke(channels.AGENT_TABS_CONNECT, 'token'), /Untrusted/)
  f.event.senderFrame = f.sender.mainFrame
  f.sender.mainFrame.url = 'https://unrelated.test/'
  assert.throws(() => f.invoke(channels.AGENT_TABS_CONNECT, 'token'), /Untrusted/)
  f.sender.mainFrame.url = 'radius://trusted-shell'
  for (const token of ['', null, 'x'.repeat(129)]) assert.throws(() => f.invoke(channels.AGENT_TABS_CONNECT, token), /Invalid/)
  const initial = f.invoke(channels.AGENT_TABS_CONNECT, 'owner')
  assert.equal(JSON.stringify(initial).includes('private-owner-key'), false)
  assert.equal(JSON.stringify(initial).includes('secret'), true)
  f.policy.setOwnerControlState('private-owner-key', 'stale')
  assert.equal(f.sent.length, 1)
  f.sender.emit('did-start-navigation', {}, 'https://replacement.test/', false, true)
  f.policy.setOwnerControlState('private-owner-key', 'active')
  assert.equal(f.sent.length, 1, 'navigation detaches secret-bearing projections immediately')
  assert.deepEqual([...f.policy.ownedTabIds()], [42], 'UI detachment does not release policy')
})

test('late disconnect cannot dispose a replacement subscription; crash detaches only UI', () => {
  const f = fixture()
  f.invoke(channels.AGENT_TABS_CONNECT, 'old')
  f.invoke(channels.AGENT_TABS_CONNECT, 'new')
  f.invoke(channels.AGENT_TABS_DISCONNECT, 'old')
  f.policy.deleteOwner('private-owner-key')
  assert.equal(f.sent.length, 1)
  f.sender.emit('render-process-gone')
  f.policy.set(42, {ownership:'borrowed'}, 'new-owner')
  assert.equal(f.sent.length, 1)
})
