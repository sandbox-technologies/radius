import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

import type {
  RadiusAutomationCommand,
  RadiusAutomationRequest,
  RadiusAutomationResponse,
} from '../src/protocol.js'

const execFileAsync = promisify(execFile)
const cli = resolve(import.meta.dirname, '../dist/radius')
const packageVersion = JSON.parse(readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8')).version as string

test('move and space commands negotiate capabilities and preserve explicit destinations', async () => {
  const cases = [
    { args: ['tab', 'move', 'tab_12', '--group', 'group_target', '--index', '0'], capability: 'tabs.move', options: { groupId: 'group_target', index: 0 } },
    { args: ['tab', 'move', 'tab_12', '--ungrouped'], capability: 'tabs.move', options: { ungrouped: true } },
    { args: ['tab', 'move', 'tab_12', '--space', 'space-work'], capability: 'tabs.move', options: { spaceId: 'space-work' } },
    { args: ['group', 'move', 'group_source', '--space', 'space-work'], capability: 'groups.move', options: { spaceId: 'space-work' } },
    { args: ['space', 'list'], capability: 'spaces.list', options: {} },
    { args: ['space', 'get', 'space-work'], capability: 'spaces.get', options: {} },
  ]
  for (const entry of cases) {
    let received: RadiusAutomationCommand | undefined
    await withFakeRadius(request => {
      if (request.method === 'handshake') return { id: request.id, ok: true, value: {
        appVersion: 'test', capabilities: { [entry.capability]: 1 }, channel: 'development', instanceId: 'fake', protocol: 1,
      } }
      received = request.params?.command as RadiusAutomationCommand
      return { id: request.id, ok: true, value: { id: 'receipt' } }
    }, async env => {
      const result = await execFileAsync(cli, [...entry.args, '--json'], { env })
      assert.deepEqual(JSON.parse(result.stdout), { id: 'receipt' })
    })
    assert.deepEqual(received, {
      resource: entry.args[0], verb: entry.args[1], ...(entry.args[2] ? { subject: entry.args[2] } : {}), values: [],
      options: { ...entry.options, windowId: 'window_1', timeoutMs: 25_000 },
    })
  }
})

test('invalid move destinations fail before connecting or mutating', async () => {
  for (const args of [
    ['tab', 'move', 'tab_12'],
    ['tab', 'move', 'tab_12', '--group', 'g', '--space', 's'],
    ['tab', 'move', 'tab_12', '--group', 'g', '--ungrouped'],
    ['group', 'move', 'g', '--group', 'other'],
    ['tab', 'move', 'tab_12', 'tab_13', '--space', 's'],
    ['tab', 'move', 'tab_12', '--group', '--ungrouped'],
    ['tab', 'move', 'tab_12', '--space', 's', '--index', '0'],
    ['tab', 'move', 'tab_12', '--group', 'g', '--index', 'NaN'],
    ['tab', 'move', 'tab_12', '--group', 'g', '--index', '-1'],
    ['tab', 'move', 'tab_12', '--group', 'g', '--index', '0.5'],
    ['tab', 'move', 'tab_12', '--group', 'g', '--right-of', 'tab_13'],
    ['tab', 'move', 'tab_12', '--group', 'g', '--if-workspace-revision', 'NaN'],
  ]) {
    await assert.rejects(execFileAsync(cli, [...args, '--json']), (error: unknown) => {
      const result = error as { code: number; stderr: string }
      assert.equal(result.code, 2, args.join(' '))
      assert.equal(JSON.parse(result.stderr).error.code, 'INVALID_REQUEST')
      return true
    })
  }
})

test('numeric flags reject values that are not whole numbers in range before connecting', async () => {
  for (const args of [
    ['tab', 'list', '--timeout-ms', '30s'],
    ['tab', 'list', '--timeout-ms', '0'],
    ['tab', 'list', '--timeout-ms', '-1'],
    ['tab', 'list', '--timeout-ms', '1.5'],
    ['tab', 'list', '--timeout-ms', '2147483648'],
    ['chat', 'events', 'conversation_1', '--limit', 'all'],
    ['chat', 'events', 'conversation_1', '--limit', '0'],
    ['tab', 'close', 'tab_12', '--if-workspace-revision', 'NaN'],
    ['tab', 'close', 'tab_12', '--if-workspace-revision', '-1'],
    ['tab', 'move', 'tab_12', '--group', 'g', '--index', '1e0'],
  ]) {
    await assert.rejects(execFileAsync(cli, [...args, '--json']), (error: unknown) => {
      const result = error as { code: number; stderr: string }
      assert.equal(result.code, 2, args.join(' '))
      const failure = JSON.parse(result.stderr).error
      assert.equal(failure.code, 'INVALID_REQUEST', args.join(' '))
      assert.match(failure.message, new RegExp(`^${args.at(-2)} must be a whole number`), args.join(' '))
      return true
    })
  }
})

test('a valid --timeout-ms reaches the app unchanged', async () => {
  let received: RadiusAutomationCommand | undefined
  await withFakeRadius(request => {
    if (request.method === 'handshake') return { id: request.id, ok: true, value: {
      appVersion: 'test', capabilities: { 'tabs.list': 1 }, channel: 'development', instanceId: 'fake', protocol: 1,
    } }
    received = request.params?.command as RadiusAutomationCommand
    return { id: request.id, ok: true, value: [] }
  }, async env => {
    await execFileAsync(cli, ['tab', 'list', '--timeout-ms', '30000', '--json'], { env })
  })
  assert.equal(received?.options?.timeoutMs, 30_000)
})

test('move is not sent to an older app without the capability', async () => {
  await withFakeRadius(request => {
    assert.equal(request.method, 'handshake')
    return { id: request.id, ok: true, value: { capabilities: {}, protocol: 1 } }
  }, async env => {
    await assert.rejects(execFileAsync(cli, ['tab', 'move', 'tab_12', '--space', 'work', '--json'], { env }),
      (error: unknown) => JSON.parse((error as { stderr: string }).stderr).error.code === 'CAPABILITY_UNAVAILABLE')
  })
})

test('prints the embedded CLI package version without connecting to Radius', async () => {
  const result = await execFileAsync(cli, ['--version'])
  assert.equal(result.stdout, `${packageVersion}\n`)
  assert.equal(result.stderr, '')
})

async function withFakeRadius(
  handler: (request: RadiusAutomationRequest) => RadiusAutomationResponse,
  run: (environment: NodeJS.ProcessEnv) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'radius-cli-test-'))
  const endpoint = join(directory, 'automation.sock')
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk
      const newline = buffer.indexOf('\n')
      if (newline < 0) return
      const request = JSON.parse(buffer.slice(0, newline)) as RadiusAutomationRequest
      socket.end(`${JSON.stringify(handler(request))}\n`)
    })
  })
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(endpoint, resolveListen)
  })
  try {
    await run({
      ...process.env,
      RADIUS_AUTOMATION_ENDPOINT: endpoint,
      RADIUS_AUTOMATION_TOKEN: 'test-token',
      RADIUS_GROUP_ID: 'group_test',
      RADIUS_WINDOW_ID: 'window_1',
    })
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    await rm(directory, { recursive: true, force: true })
  }
}

async function runEventCli(
  args: string[],
  capabilities: Record<string, number>,
  event: Record<string, unknown> = {
    schemaVersion: 1,
    event: 'workspace.snapshot',
    timestamp: '2026-08-21T20:00:00.000Z',
    scope: { instanceId: 'fake', windowId: 'window_1', groupIds: [], tabIds: [] },
    windowId: 'window_1',
    payload: { workspaceRevision: 1 },
  },
): Promise<{ requests: RadiusAutomationRequest[]; stderr: string; stdout: string }> {
  const directory = await mkdtemp(join(tmpdir(), 'radius-cli-events-test-'))
  const endpoint = join(directory, 'automation.sock')
  const requests: RadiusAutomationRequest[] = []
  const sockets = new Set<import('node:net').Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.setEncoding('utf8')
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk
      const newline = buffer.indexOf('\n')
      if (newline < 0) return
      const request = JSON.parse(buffer.slice(0, newline)) as RadiusAutomationRequest
      requests.push(request)
      if (request.method === 'handshake') {
        socket.end(`${JSON.stringify({
          id: request.id,
          ok: true,
          value: {
            appVersion: 'test',
            capabilities,
            channel: 'development',
            instanceId: 'fake',
            protocol: 1,
          },
        })}\n`)
        return
      }
      assert.equal(request.method, 'subscribe')
      socket.write(`${JSON.stringify({ id: request.id, ok: true, value: { subscribed: true } })}\n`)
      socket.write(`${JSON.stringify(event)}\n`)
    })
  })
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(endpoint, resolveListen)
  })
  try {
    const child = spawn(cli, args, {
      env: {
        ...process.env,
        RADIUS_AUTOMATION_ENDPOINT: endpoint,
        RADIUS_AUTOMATION_TOKEN: 'test-token',
        RADIUS_GROUP_ID: 'group_environment',
        RADIUS_WINDOW_ID: 'window_9',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let interrupted = false
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      if (!interrupted && stdout.includes('\n')) {
        interrupted = true
        child.kill('SIGINT')
      }
    })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        reject(new Error('radius events did not exit after SIGINT'))
      }, 5_000)
      child.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.once('exit', (code, signal) => {
        clearTimeout(timer)
        resolveExit({ code, signal })
      })
    })
    assert.deepEqual(result, { code: 0, signal: null })
    return { requests, stdout, stderr }
  } finally {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    await rm(directory, { recursive: true, force: true })
  }
}

test('tab open prints one capture-safe ID after a compatible handshake', async () => {
  await withFakeRadius((request) => request.method === 'handshake'
    ? {
        id: request.id,
        ok: true,
        value: {
          appVersion: 'test',
          capabilities: { 'tabs.open': 1 },
          channel: 'development',
          instanceId: 'fake',
          protocol: 1,
        },
      }
    : { id: request.id, ok: true, value: { id: 'tab_42', workspaceRevision: 2, nativeRevision: 4 } }, async (env) => {
    const result = await execFileAsync(cli, ['tab', 'open', 'https://example.com'], { env })
    assert.equal(result.stdout, 'tab_42\n')
    assert.equal(result.stderr, '')
  })
})

test('tab open forwards background group placement and prints the created tab id', async () => {
  let command: RadiusAutomationCommand | undefined
  await withFakeRadius((request) => request.method === 'handshake'
    ? {
        id: request.id,
        ok: true,
        value: {
          appVersion: 'test',
          capabilities: { 'tabs.open': 1 },
          channel: 'development',
          instanceId: 'fake',
          protocol: 1,
        },
      }
    : (() => {
        command = request.params?.command as RadiusAutomationCommand
        return { id: request.id, ok: true, value: { id: 'tab_43', workspaceRevision: 3 } }
      })(), async (env) => {
    const result = await execFileAsync(cli, [
      'tab', 'open', 'https://example.com', '--group', 'group_test', '--background',
    ], { env })
    assert.equal(result.stdout, 'tab_43\n')
    assert.equal(command?.resource, 'tab')
    assert.equal(command?.verb, 'open')
    assert.equal(command?.options?.groupId, 'group_test')
    assert.equal(command?.options?.background, true)
  })
})

test('tab open forwards an explicit project path', async () => {
  let command: RadiusAutomationCommand | undefined
  await withFakeRadius((request) => request.method === 'handshake'
    ? {
        id: request.id,
        ok: true,
        value: {
          appVersion: 'test',
          capabilities: { 'tabs.openAdjacent': 1 },
          channel: 'development',
          instanceId: 'fake',
          protocol: 1,
        },
      }
    : (() => {
        command = request.params?.command as RadiusAutomationCommand
        return { id: request.id, ok: true, value: { id: 'tab_44', workspaceRevision: 3 } }
      })(), async (env) => {
    const result = await execFileAsync(cli, [
      'tab', 'open', 'radius://diffs',
      '--project-path', '/tmp/demo worktree',
      '--right-of', 'tab_12',
    ], { env })
    assert.equal(result.stdout, 'tab_44\n')
    assert.equal(command?.options?.projectPath, '/tmp/demo worktree')
    assert.equal(command?.options?.anchorTabId, 'tab_12')
  })
})

test('project-aware chat open negotiates its capability and ignores the ambient group', async () => {
  let command: RadiusAutomationCommand | undefined
  await withFakeRadius((request) => request.method === 'handshake'
    ? {
        id: request.id,
        ok: true,
        value: {
          appVersion: 'test',
          capabilities: { 'tabs.openProjectChat': 1 },
          channel: 'development',
          instanceId: 'fake',
          protocol: 1,
        },
      }
    : (() => {
        command = request.params?.command as RadiusAutomationCommand
        return { id: request.id, ok: true, value: { id: 'tab_45', workspaceRevision: 4 } }
      })(), async (env) => {
    const projectPath = resolve('demo-worktree')
    const result = await execFileAsync(cli, [
      'tab', 'open', 'radius://chat/', '--project-path', './demo-worktree',
    ], { env })
    assert.equal(result.stdout, 'tab_45\n')
    assert.equal(command?.options?.projectPath, projectPath)
    assert.equal(command?.options?.groupId, undefined)
  })
})

test('project-aware chat open fails before dispatch when the app lacks the capability', async () => {
  let commandRequested = false
  await withFakeRadius((request) => {
    if (request.method === 'handshake') {
      return {
        id: request.id,
        ok: true,
        value: {
          appVersion: 'test',
          capabilities: { 'tabs.open': 1 },
          channel: 'development',
          instanceId: 'fake',
          protocol: 1,
        },
      }
    }
    commandRequested = true
    return { id: request.id, ok: true, value: {} }
  }, async (env) => {
    await assert.rejects(
      execFileAsync(cli, ['tab', 'open', 'radius://chat/', '--project-path', '/tmp/project'], { env }),
      (error: Error & { stderr?: string }) => {
        assert.match(error.stderr ?? '', /does not support tabs\.openProjectChat/)
        return true
      },
    )
    assert.equal(commandRequested, false)
  })
})

test('group create forwards its source tab and prints the created group id', async () => {
  let command: RadiusAutomationCommand | undefined
  await withFakeRadius((request) => request.method === 'handshake'
    ? {
        id: request.id,
        ok: true,
        value: {
          appVersion: 'test',
          capabilities: { 'groups.create': 1 },
          channel: 'development',
          instanceId: 'fake',
          protocol: 1,
        },
      }
    : (() => {
        command = request.params?.command as RadiusAutomationCommand
        return { id: request.id, ok: true, value: { id: 'group_research', workspaceRevision: 3 } }
      })(), async (env) => {
    const result = await execFileAsync(cli, ['group', 'create', 'Research task', '--tab', 'tab_12'], { env })
    assert.equal(result.stdout, 'group_research\n')
    assert.equal(command?.resource, 'group')
    assert.equal(command?.verb, 'create')
    assert.equal(command?.subject, 'Research task')
    assert.equal(command?.options?.tabId, 'tab_12')
  })
})

test('an agent-scoped handshake cannot execute tab focus', async () => {
  let commandRequested = false
  await withFakeRadius((request) => {
    if (request.method === 'handshake') {
      return {
        id: request.id,
        ok: true,
        value: {
          appVersion: 'test',
          capabilities: { 'tabs.open': 1 },
          channel: 'development',
          instanceId: 'fake',
          protocol: 1,
        },
      }
    }
    commandRequested = true
    return { id: request.id, ok: true, value: {} }
  }, async (env) => {
    await assert.rejects(
      execFileAsync(cli, ['tab', 'focus', 'tab_42'], {
        env: { ...env, RADIUS_AUTOMATION_ACCESS: 'agent' },
      }),
      (error: Error & { stderr?: string }) => {
        assert.match(error.stderr ?? '', /CAPABILITY_UNAVAILABLE: The connected Radius app does not support tabs\.focus/)
        return true
      },
    )
    assert.equal(commandRequested, false)
  })
})

test('typed conflicts use exit status 4 and remain machine-readable', async () => {
  await withFakeRadius((request) => request.method === 'handshake'
    ? {
        id: request.id,
        ok: true,
        value: {
          appVersion: 'test',
          capabilities: { 'groups.rename': 1 },
          channel: 'development',
          instanceId: 'fake',
          protocol: 1,
        },
      }
    : {
        id: request.id,
        ok: false,
        error: { code: 'REVISION_CONFLICT', message: 'stale workspace' },
      }, async (env) => {
    await assert.rejects(
      execFileAsync(cli, ['group', 'rename', 'group_test', 'Renamed', '--json'], { env }),
      (error: Error & { code?: number; stderr?: string }) => {
        assert.equal(error.code, 4)
        assert.deepEqual(JSON.parse(error.stderr ?? ''), {
          error: { code: 'REVISION_CONFLICT', message: 'stale workspace' },
        })
        return true
      },
    )
  })
})

test('doctor reports CLI distribution and negotiated compatibility', async () => {
  let handshakeVersion = ''
  await withFakeRadius((request) => {
    if (request.method === 'handshake') {
      handshakeVersion = String(request.params?.clientVersion ?? '')
      return {
        id: request.id,
        ok: true,
        value: {
          appVersion: '0.1.63',
          capabilities: {},
          channel: 'stable',
          instanceId: 'fake',
          protocol: 1,
        },
      }
    }
    return {
      id: request.id,
      ok: true,
      value: { appVersion: '0.1.63', channel: 'stable', windows: [] },
    }
  }, async (env) => {
    const machineId = `m_${'d'.repeat(32)}`
    const result = await execFileAsync(cli, ['doctor', '--json'], {
      env: { ...env, RADIUS_CLI_DISTRIBUTION: 'app', RADIUS_MACHINE_ID: machineId },
    })
    assert.equal(handshakeVersion, packageVersion)
    assert.deepEqual(JSON.parse(result.stdout), {
      appVersion: '0.1.63',
      channel: 'stable',
      windows: [],
      cliVersion: packageVersion,
      distribution: 'app',
      protocol: 1,
      compatible: true,
      machineId,
    })
  })
})

test('events handshakes before subscribing and forwards only explicit filters', async () => {
  const result = await runEventCli([
    'events', '--window', 'window_1', '--group', 'group_alpha',
  ], { 'events.subscribe': 1 })
  assert.equal(result.stderr, '')
  assert.deepEqual(result.requests.map((request) => request.method), ['handshake', 'subscribe'])
  assert.deepEqual(result.requests[1].params, { windowId: 'window_1', groupId: 'group_alpha' })
  assert.equal(result.stdout.trim().split('\n').length, 1)
  assert.deepEqual(JSON.parse(result.stdout), {
    schemaVersion: 1,
    event: 'workspace.snapshot',
    timestamp: '2026-08-21T20:00:00.000Z',
    scope: { instanceId: 'fake', windowId: 'window_1', groupIds: [], tabIds: [] },
    windowId: 'window_1',
    payload: { workspaceRevision: 1 },
  })
})

test('events supports older apps and accepts legacy format flags as no-ops', async () => {
  const legacyEvent = {
    event: 'workspace.changed',
    timestamp: '2026-08-21T20:00:00.000Z',
    windowId: 'window_1',
    payload: { workspaceRevision: 1 },
  }
  const result = await runEventCli(['events', '--follow', '--jsonl', '--json'], {}, legacyEvent)
  assert.equal(result.stderr, '')
  assert.deepEqual(result.requests.map((request) => request.method), ['handshake', 'subscribe'])
  assert.deepEqual(result.requests[1].params, {})
  assert.equal(result.stdout.trim().split('\n').length, 1)
  assert.deepEqual(JSON.parse(result.stdout), legacyEvent)
})

test('events help documents only the canonical stream command', async () => {
  const result = await execFileAsync(cli, ['--help'])
  assert.match(result.stdout, /radius events --window/)
  assert.doesNotMatch(result.stdout, /--follow|--jsonl/)
})
