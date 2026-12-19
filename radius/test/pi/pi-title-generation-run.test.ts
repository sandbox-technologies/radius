import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import type { RadiusAgentHostClientMessage, RadiusAgentHostServerMessage } from '@shared/agent-runtime/agent-host-contracts'

const radiusRoot = fileURLToPath(new URL('../../', import.meta.url))
const agentHostEntryPath = path.join(radiusRoot, 'src/main/lib/agent-runtime/host/agent-host-entry.ts')
const tsxBinPath = path.join(
  radiusRoot,
  'node_modules/.bin',
  process.platform === 'win32' ? 'tsx.cmd' : 'tsx',
)

const FAKE_PI_RPC_SCRIPT = `
import readline from 'node:readline'

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
const send = (payload) => process.stdout.write(JSON.stringify(payload) + '\\n')

rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  const command = JSON.parse(trimmed)
  if (command.type === 'set_model' || command.type === 'set_thinking_level') {
    send({ id: command.id, type: 'response', command: command.type, success: true })
    return
  }
  if (command.type === 'prompt') {
    send({ id: command.id, type: 'response', command: 'prompt', success: true })
    send({
      type: 'tool_execution_start',
      toolCallId: 'title-write-1',
      toolName: 'write',
      args: { path: 'notes.txt', content: 'draft title\\n' },
    })
    send({
      type: 'tool_execution_end',
      toolCallId: 'title-write-1',
      toolName: 'write',
      result: {
        success: {
          content: [{ type: 'text', text: 'Successfully wrote 12 bytes to notes.txt' }],
        },
      },
    })
    send({ type: 'agent_end', messages: [] })
    return
  }
  if (command.type === 'get_last_assistant_text') {
    send({
      id: command.id,
      type: 'response',
      command: 'get_last_assistant_text',
      success: true,
      data: { text: 'Generated Title' },
    })
  }
})
`

function spawnAgentHost(): ChildProcessWithoutNullStreams {
  return spawn(
    tsxBinPath,
    ['--tsconfig', path.join(radiusRoot, 'tsconfig.test.json'), agentHostEntryPath],
    {
      cwd: radiusRoot,
      env: process.env,
      stdio: 'pipe',
      shell: process.platform === 'win32',
    },
  )
}

function waitForHostMessage<T extends RadiusAgentHostServerMessage['type']>(
  child: ChildProcessWithoutNullStreams,
  expectedType: T,
  onStderr: () => string,
  timeoutMs = 10_000,
): Promise<Extract<RadiusAgentHostServerMessage, { type: T }>> {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const cleanup = () => {
      clearTimeout(timer)
      child.stdout.off('data', onData)
      child.off('exit', onExit)
      child.off('error', onError)
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(`Timed out waiting for agent-host message "${expectedType}". stderr:\n${onStderr()}`))
    }, timeoutMs)
    const onError = (error: Error) => {
      cleanup()
      reject(error)
    }
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup()
      reject(new Error(`agent-host exited before "${expectedType}" (code=${code}, signal=${signal}). stderr:\n${onStderr()}`))
    }
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      let newlineIndex = buffer.indexOf('\n')
      while (newlineIndex >= 0) {
        const line = buffer.slice(0, newlineIndex).trim()
        buffer = buffer.slice(newlineIndex + 1)
        if (line) {
          const parsed = JSON.parse(line) as RadiusAgentHostServerMessage
          if (parsed.type === expectedType) {
            cleanup()
            resolve(parsed as Extract<RadiusAgentHostServerMessage, { type: T }>)
            return
          }
        }
        newlineIndex = buffer.indexOf('\n')
      }
    }
    child.stdout.on('data', onData)
    child.once('exit', onExit)
    child.once('error', onError)
  })
}

async function stopChild(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolve()
    }, 2_000)
    timer.unref()
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    child.kill('SIGTERM')
  })
}

test('Pi title-generation run handles write-tool events without throwing', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'radius-pi-title-run-'))
  const fakePiPath = path.join(tempDir, 'fake-pi-rpc.mjs')
  const sessionsRoot = path.join(tempDir, 'sessions')
  await writeFile(fakePiPath, FAKE_PI_RPC_SCRIPT, 'utf8')

  const child = spawnAgentHost()
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8')
  })

  try {
    await waitForHostMessage(child, 'ready', () => stderr)

    const titleMessagePromise = waitForHostMessage(child, 'pi_title_generated', () => stderr)
    const request: RadiusAgentHostClientMessage = {
      type: 'generate_pi_title',
      requestId: 'title-req-1',
      chatId: 'chat-title-1',
      cwd: tempDir,
      selectedModel: {
        provider: 'openai-codex',
        modelId: 'gpt-5.4',
        runtimeModelId: 'openai-codex/gpt-5.4',
      },
      runtimeSettings: {
        intelligenceLevel: 'low',
        speed: 'standard',
        chatMode: 'agent',
        addCoAuthorTrailer: false,
        purpose: 'title-generation',
      },
      prompt: 'Summarize this chat into a short title.',
      pi: {
        cliPath: fakePiPath,
        nodeRuntimeCommand: process.execPath,
        extensionPath: path.join(tempDir, 'unused-extension.mjs'),
        sessionsRoot,
        env: {},
      },
    }
    child.stdin.write(`${JSON.stringify(request)}\n`)

    const response = await titleMessagePromise
    assert.equal(response.requestId, 'title-req-1')
    assert.equal(response.title, 'Generated Title')
    assert.equal(response.error, undefined)
  } finally {
    await stopChild(child)
    await rm(tempDir, { recursive: true, force: true })
  }
})
