import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

import {
  RADIUS_AUTOMATION_CAPABILITIES,
  type RadiusAutomationCommand,
  type RadiusAutomationRequest,
  type RadiusAutomationResponse,
} from '../src/protocol.js'

const execFileAsync = promisify(execFile)
const cli = resolve(import.meta.dirname, '../dist/radius')

type Reply = { value: unknown } | { code: string; message: string }

/** A scripted Radius: answers the handshake itself and hands every command to `onCommand`. */
async function withRadius(
  onCommand: (command: RadiusAutomationCommand) => Reply,
  run: (invoke: (args: string[]) => Promise<{ code: number; stderr: string; stdout: string }>) => Promise<void>,
  capabilities: Record<string, number> = RADIUS_AUTOMATION_CAPABILITIES,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'radius-chat-test-'))
  const endpoint = join(directory, 'automation.sock')
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let buffer = ''
    socket.on('data', (chunk: string) => {
      buffer += chunk
      const newline = buffer.indexOf('\n')
      if (newline < 0) return
      const request = JSON.parse(buffer.slice(0, newline)) as RadiusAutomationRequest
      let response: RadiusAutomationResponse
      if (request.method === 'handshake') {
        response = { id: request.id, ok: true, value: { appVersion: '1.0.0', capabilities, channel: 'stable', instanceId: 'i', protocol: 1 } }
      } else {
        const reply = onCommand(request.params?.command as RadiusAutomationCommand)
        response = 'value' in reply
          ? { id: request.id, ok: true, value: reply.value }
          : { id: request.id, ok: false, error: { code: reply.code as never, message: reply.message } }
      }
      socket.end(`${JSON.stringify(response)}\n`)
    })
  })
  await new Promise<void>((resolveListen) => server.listen(endpoint, resolveListen))
  const env = { ...process.env, RADIUS_AUTOMATION_ENDPOINT: endpoint, RADIUS_AUTOMATION_TOKEN: 't' }
  delete (env as Record<string, unknown>).RADIUS_WINDOW_ID
  try {
    await run(async (args) => {
      try {
        const result = await execFileAsync(cli, args, { env })
        return { code: 0, stderr: result.stderr, stdout: result.stdout }
      } catch (error) {
        const failure = error as { code?: number; stderr?: string; stdout?: string }
        return { code: failure.code ?? -1, stderr: failure.stderr ?? '', stdout: failure.stdout ?? '' }
      }
    })
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    await rm(directory, { recursive: true, force: true })
  }
}

const status = (activeTurnId: string | null, turns: Array<{ error?: string; id: string; status: string }>) => ({
  activeTurnId, conversationId: 'conv-1', pendingPermissions: [], turns,
})
const event = (turnId: string, seq: number, kind = 'message.delta') => ({ cursor: `${turnId}:${seq}`, kind, seq, turnId })
const lines = (stdout: string) => stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)

test('chat send --watch: prints where to resume, waits for the turn to start, then streams it to the end', async () => {
  const commands: RadiusAutomationCommand[] = []
  let reads = 0
  await withRadius((command) => {
    commands.push(command)
    if (command.verb === 'send') return { value: { conversationId: 'conv-1', projectPath: '/p', tabId: 'tab_9', workspaceRevision: 3 } }
    reads += 1
    // The journal has no such conversation until the queued message becomes a turn.
    if (reads === 1) return { code: 'CHAT_NOT_FOUND', message: 'No conversation conv-1 has run a turn here' }
    if (reads === 2) return { value: { ...status('turn-a', [{ id: 'turn-a', status: 'running' }]), cursor: 'turn-a:1', events: [event('turn-a', 0), event('turn-a', 1)], truncated: true } }
    if (reads === 3) return { value: { ...status('turn-a', [{ id: 'turn-a', status: 'running' }]), cursor: 'turn-a:2', events: [event('turn-a', 2, 'permission.requested')], truncated: false } }
    if (reads === 4) return { value: { ...status(null, [{ id: 'turn-a', status: 'completed' }]), cursor: 'turn-a:3', events: [event('turn-a', 3, 'turn.completed')], truncated: false } }
    return { value: { ...status(null, [{ id: 'turn-a', status: 'completed' }]), cursor: 'turn-a:3', events: [], truncated: false } }
  }, async (invoke) => {
    const result = await invoke(['chat', 'send', 'Run the tests', '--project-path', '/p', '--watch'])
    assert.equal(result.code, 0, result.stderr)
    const printed = lines(result.stdout)
    assert.deepEqual(printed[0], { kind: 'radius.chat.sent', conversationId: 'conv-1', projectPath: '/p', tabId: 'tab_9', workspaceRevision: 3 })
    assert.deepEqual(printed.slice(1).map((line) => line.cursor), ['turn-a:0', 'turn-a:1', 'turn-a:2', 'turn-a:3'])
    assert.deepEqual(commands[0], {
      resource: 'chat', verb: 'send', subject: 'Run the tests', values: [], options: { projectPath: '/p', timeoutMs: 25_000 },
    })
    // Every read after the first asks only for what came after the last cursor.
    assert.deepEqual(commands.slice(1).map((command) => command.options?.after), [undefined, undefined, 'turn-a:1', 'turn-a:2', 'turn-a:3'])
  })
})

test('chat send --watch into an existing conversation: skips its history and does not stop before the new turn exists', async () => {
  let sent = false
  let reads = 0
  const history = [{ id: 'turn-a', status: 'completed' }]
  await withRadius((command) => {
    if (command.verb === 'send') { sent = true; return { value: { conversationId: 'conv-1', projectPath: null, tabId: 'tab_9' } } }
    if (!sent) return { value: { ...status(null, history), cursor: 'turn-a:5', events: [event('turn-a', 5)], truncated: false } }
    reads += 1
    // Idle and unchanged right after the send: the new turn has not been created yet.
    if (reads <= 2) return { value: { ...status(null, history), cursor: 'turn-a:5', events: [], truncated: false } }
    if (reads === 3) return { value: { ...status('turn-b', [...history, { id: 'turn-b', status: 'running' }]), cursor: 'turn-b:0', events: [event('turn-b', 0)], truncated: false } }
    return { value: { ...status(null, [...history, { id: 'turn-b', status: 'completed' }]), cursor: 'turn-b:0', events: [], truncated: false } }
  }, async (invoke) => {
    const result = await invoke(['chat', 'send', 'And lint', '--conversation', 'conv-1', '--watch'])
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(lines(result.stdout).slice(1).map((line) => line.cursor), ['turn-b:0'])
    assert.ok(reads >= 4)
  })
})

test('chat send --watch into a busy conversation: time queued behind the running turn is not a failed start', async () => {
  const previous = process.env.RADIUS_CHAT_TURN_START_GRACE_MS
  process.env.RADIUS_CHAT_TURN_START_GRACE_MS = '500'
  try {
    let sentAt = 0
    const running = [{ id: 'turn-a', status: 'running' }]
    await withRadius((command) => {
      if (command.verb === 'send') { sentAt = Date.now(); return { value: { conversationId: 'conv-1', projectPath: null, tabId: 'tab_9' } } }
      if (!sentAt) return { value: { ...status('turn-a', running), cursor: 'turn-a:5', events: [event('turn-a', 5)], truncated: false } }
      // The earlier turn runs for three times the grace period before the queued message gets its turn.
      if (Date.now() - sentAt < 1_500) return { value: { ...status('turn-a', running), cursor: 'turn-a:5', events: [], truncated: false } }
      const turns = [{ id: 'turn-a', status: 'completed' }, { id: 'turn-b', status: 'completed' }]
      return { value: { ...status(null, turns), cursor: 'turn-b:0', events: command.options?.after === 'turn-b:0' ? [] : [event('turn-b', 0)], truncated: false } }
    }, async (invoke) => {
      const result = await invoke(['chat', 'send', 'And lint', '--conversation', 'conv-1', '--watch'])
      assert.equal(result.code, 0, result.stderr)
      assert.deepEqual(lines(result.stdout).at(-1)?.cursor, 'turn-b:0')
    })

    // With nothing running, a message whose turn never appears still fails after the grace period.
    let idleSent = false
    await withRadius((command) => {
      if (command.verb === 'send') { idleSent = true; return { value: { conversationId: 'conv-1', projectPath: null, tabId: 'tab_9' } } }
      void idleSent
      return { value: { ...status(null, [{ id: 'turn-a', status: 'completed' }]), cursor: 'turn-a:5', events: [], truncated: false } }
    }, async (invoke) => {
      const result = await invoke(['chat', 'send', 'x', '--conversation', 'conv-1', '--watch', '--json'])
      assert.equal(result.code, 1)
      assert.equal((JSON.parse(result.stderr) as { error: { code: string } }).error.code, 'CHAT_TURN_FAILED')
    })
  } finally {
    if (previous === undefined) delete process.env.RADIUS_CHAT_TURN_START_GRACE_MS
    else process.env.RADIUS_CHAT_TURN_START_GRACE_MS = previous
  }
})

test('chat send --watch: a failed turn is a failed command, with the reason', async () => {
  await withRadius((command) => {
    if (command.verb === 'send') return { value: { conversationId: 'conv-1', projectPath: '/p', tabId: 'tab_9' } }
    return { value: { ...status(null, [{ id: 'turn-a', status: 'failed', error: 'Not signed in to the model provider.' }]), cursor: null, events: [], truncated: false } }
  }, async (invoke) => {
    const result = await invoke(['chat', 'send', 'x', '--project-path', '/p', '--watch', '--json'])
    assert.equal(result.code, 1)
    const error = (JSON.parse(result.stderr) as { error: { code: string; message: string } }).error
    assert.deepEqual([error.code, error.message], ['CHAT_TURN_FAILED', 'Not signed in to the model provider.'])
  })
})

test('chat send without --watch prints only the conversation id; chat events reads one page and stops', async () => {
  const commands: RadiusAutomationCommand[] = []
  await withRadius((command) => {
    commands.push(command)
    if (command.verb === 'send') return { value: { conversationId: 'conv-1', projectPath: '/p', tabId: 'tab_9' } }
    return { value: { ...status('turn-a', [{ id: 'turn-a', status: 'running' }]), cursor: 'turn-a:4', events: [event('turn-a', 4)], truncated: false } }
  }, async (invoke) => {
    assert.equal((await invoke(['chat', 'send', 'x', '--project-path', '/p'])).stdout, 'conv-1\n')
    const page = await invoke(['chat', 'events', 'conv-1', '--after', 'turn-a:3'])
    assert.deepEqual(lines(page.stdout).map((line) => line.cursor), ['turn-a:4'])
    assert.equal(commands.filter((command) => command.verb === 'events').length, 1)
    assert.equal(commands.at(-1)?.options?.after, 'turn-a:3')
    const whole = JSON.parse((await invoke(['chat', 'events', 'conv-1', '--json'])).stdout) as { cursor: string }
    assert.equal(whole.cursor, 'turn-a:4')
  })
})

test('chat send forwards a chosen provider and model', async () => {
  const commands: RadiusAutomationCommand[] = []
  await withRadius((command) => {
    commands.push(command)
    return { value: { conversationId: 'conv-1', projectPath: '/p', tabId: 'tab_9' } }
  }, async (invoke) => {
    const result = await invoke(['chat', 'send', 'x', '--project-path', '/p', '--provider', 'codex-bridge', '--model', 'gpt-6.1-sol'])
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(
      [commands[0].options?.provider, commands[0].options?.model, commands[0].options?.projectPath],
      ['codex-bridge', 'gpt-6.1-sol', '/p'],
    )
  })
})

test('chat approve, deny and cancel forward the conversation, the prompt and the guidance', async () => {
  const commands: RadiusAutomationCommand[] = []
  await withRadius((command) => {
    commands.push(command)
    return { value: { conversationId: 'conv-1' } }
  }, async (invoke) => {
    assert.equal((await invoke(['chat', 'approve', 'conv-1', '--json'])).code, 0)
    assert.equal((await invoke(['chat', 'deny', 'conv-1', 'perm-2', '--guidance', 'use staging', '--json'])).code, 0)
    assert.equal((await invoke(['chat', 'cancel', 'conv-1', '--json'])).code, 0)
    assert.deepEqual(commands.map((command) => [command.verb, command.subject, command.values, command.options?.guidance]), [
      ['approve', 'conv-1', [], undefined],
      ['deny', 'conv-1', ['perm-2'], 'use staging'],
      ['cancel', 'conv-1', [], undefined],
    ])
  })
})

test('chat commands fail before dispatch against an app that cannot do them, and missing chats exit 3', async () => {
  const older = { ...RADIUS_AUTOMATION_CAPABILITIES }
  delete (older as Record<string, number>)['chat.send']
  delete (older as Record<string, number>)['chat.reply']
  let dispatched = 0
  await withRadius(() => { dispatched += 1; return { code: 'CHAT_NOT_FOUND', message: 'No conversation conv-9 has run a turn here' } }, async (invoke) => {
    for (const args of [['chat', 'send', 'x', '--project-path', '/p'], ['chat', 'approve', 'conv-1']]) {
      const result = await invoke([...args, '--json'])
      assert.equal(result.code, 1)
      assert.equal((JSON.parse(result.stderr) as { error: { code: string } }).error.code, 'CAPABILITY_UNAVAILABLE')
    }
    assert.equal(dispatched, 0)
    const missing = await invoke(['chat', 'status', 'conv-9', '--json'])
    assert.equal(missing.code, 3)
  }, older)
})

test('chat synced lists chats; chat pull forwards the folder and prints the conversation id', async () => {
  const seen: RadiusAutomationCommand[] = []
  await withRadius((command) => {
    seen.push(command)
    return { value: command.verb === 'pull' ? { conversationId: 'conv-1', added: 2 } : [{ id: 'conv-1', title: 'Fix login' }] }
  }, async (invoke) => {
    assert.match((await invoke(['chat', 'synced'])).stdout, /Fix login/)
    assert.equal((await invoke(['chat', 'pull', 'conv-1', '--project-path', '/code/app'])).stdout, 'conv-1\n')
  })
  assert.equal(seen[1]?.options?.projectPath, '/code/app')
})
