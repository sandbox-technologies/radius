import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { connectAcp, type AcpClient } from '../../src/main/lib/acp/connection.ts'
import { acpCatalogFromModels, type AcpSessionCatalog } from '../../src/main/lib/acp/model-catalog.ts'
import { ensureAgentRuntimeExecutable } from '../../src/main/lib/agent-runtime/binary-installer.ts'
import { ANTIGRAVITY_ACP_APP_DATA_DIRECTORY, launchAntigravityAcp } from '../../src/main/lib/antigravity/launch.ts'

test('the pinned Antigravity CLI loads a session created by a previous process', {
  skip: process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch),
  timeout: 180_000,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'radius-antigravity-cli-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const executable = await ensureAgentRuntimeExecutable({
    agentId: 'antigravity',
    manifestPath: fileURLToPath(new URL('../../resources/agent-binaries.yaml', import.meta.url)),
    runtimeRoot: join(root, 'runtimes'),
    fetchImpl: (input, init) => fetch(input, {
      ...init,
      signal: AbortSignal.any([t.signal, ...(init?.signal ? [init.signal] : [])]),
    }),
  })
  const profile = join(root, 'profile')
  const cwd = join(root, 'workspace')
  const configDirectory = join(profile, ANTIGRAVITY_ACP_APP_DATA_DIRECTORY)
  await mkdir(cwd)
  await mkdir(configDirectory, { recursive: true })
  // API-key mode can create and load sessions locally without a Google login.
  await writeFile(join(configDirectory, 'settings.json'), JSON.stringify({
    auth: { type: 'gemini-api-key' },
  }))
  const environment = { HOME: root, GEMINI_API_KEY: 'radius-session-test-key' }

  async function withAcp<T>(use: (acp: AcpClient) => Promise<T>): Promise<T> {
    const child = await launchAntigravityAcp(executable, cwd, profile, environment, AbortSignal.timeout(20_000))
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
    const closed = once(child, 'close')
    const exited = closed.then((): never => { throw new Error(`Antigravity exited during an ACP request. ${stderr}`) })
    const acp = connectAcp(child, { label: 'Antigravity', exited })
    try {
      const initialized = await acp.initialize()
      assert.equal(initialized.agentCapabilities?.loadSession, true)
      return await use(acp)
    } finally {
      child.stdin.end()
      const [exitCode] = await closed
      assert.equal(exitCode, 0, stderr)
    }
  }

  const params = { cwd, mcpServers: [] }
  // Radius has no other source for the model picker.
  const assertModels = (session: AcpSessionCatalog) => {
    const catalog = acpCatalogFromModels({
      provider: 'antigravity', label: 'Antigravity', shortLabel: 'Antigravity', defaultModel: 'antigravity-default', models: [],
    }, session)
    assert.ok(catalog?.models.length)
    assert.ok(catalog.providerDefaultModel)
  }
  const created = await withAcp((acp) => acp.newSession(params))
  assert.ok(created.sessionId)
  assertModels(created)
  assertModels(await withAcp((acp) => acp.loadSession({ ...params, sessionId: created.sessionId })))
})
