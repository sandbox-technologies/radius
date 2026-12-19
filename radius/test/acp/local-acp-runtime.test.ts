import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { BUNDLED_AGENT_HARNESS_EXTENSIONS, BUNDLED_AGENT_HARNESS_SETTINGS_CONFIGS } from '../../src/main/extensions/agent-harnesses/bundled.ts'
import { loadBundledAgentHarnessExtensions, parseAgentHarnessManifest } from '../../src/main/lib/agent-runtime/extensions/loader.ts'
import { buildLocalAcpPath, executeLocalAcpSettingsAction, getLocalAcpAuthStatus, resolveLocalExecutable } from '../../src/main/lib/acp/local-acp-runtime.ts'
import { parseAgentHarnessSettingsConfigSources } from '../../src/shared/agent-runtime/harness-settings-catalog.ts'
import { runtimeModelIconName } from '../../src/shared/chat/runtime-model-icon.ts'

async function makeExecutable(filePath: string): Promise<void> {
  await mkdir(join(filePath, '..'), { recursive: true })
  await writeFile(filePath, '#!/bin/sh\nexit 0\n', 'utf8')
  await chmod(filePath, 0o755)
}

test('bundled Kimi and Pi ACP manifests and settings configs parse cleanly and honor Plan opt-in', () => {
  const settingsCatalog = parseAgentHarnessSettingsConfigSources(BUNDLED_AGENT_HARNESS_SETTINGS_CONFIGS)
  assert.ok(settingsCatalog.some(entry => entry.id === 'kimi'))
  assert.ok(settingsCatalog.some(entry => entry.id === 'pi-acp'))

  const kimiDef = BUNDLED_AGENT_HARNESS_EXTENSIONS.find(entry => entry.sourceLabel.includes('/kimi/'))
  const piAcpDef = BUNDLED_AGENT_HARNESS_EXTENSIONS.find(entry => entry.sourceLabel.includes('/pi-acp/'))
  assert.ok(kimiDef, 'expected kimi bundled harness definition')
  assert.ok(piAcpDef, 'expected pi-acp bundled harness definition')

  const kimiManifest = parseAgentHarnessManifest(kimiDef.manifestYaml, kimiDef.sourceLabel)
  const piAcpManifest = parseAgentHarnessManifest(piAcpDef.manifestYaml, piAcpDef.sourceLabel)

  assert.deepEqual(kimiManifest.runtimeCatalog?.chatModes, ['agent', 'plan'])
  assert.ok(kimiManifest.capabilities.includes('chat.plan.respond'))
  assert.deepEqual(piAcpManifest.runtimeCatalog?.chatModes, ['agent'])
  assert.equal(piAcpManifest.capabilities.includes('chat.plan.respond'), false)

  const loaded = loadBundledAgentHarnessExtensions([kimiDef, piAcpDef])
  const kimiActivated = loaded.find(entry => entry.id === 'kimi')
  const piAcpActivated = loaded.find(entry => entry.id === 'pi-acp')
  assert.ok(kimiActivated)
  assert.ok(piAcpActivated)
  assert.equal(typeof kimiActivated.plan?.respond, 'function')
  const planReply = kimiActivated.plan?.respond({
    conversationId: 'c1',
    proposalId: 'p1',
    actionId: 'implement',
  })
  assert.deepEqual(planReply, {
    ok: true,
    resolution: 'accepted',
    continuation: {
      kind: 'next-turn',
      chatMode: 'agent',
      message: 'Implement the approved plan.',
    },
  })
  assert.equal(piAcpActivated.plan, undefined)
})

test('getLocalAcpAuthStatus passively detects Kimi and Pi ACP binaries and credentials', async () => {
  const root = await mkdtemp(join(tmpdir(), 'radius-local-acp-'))
  try {
    const emptyBin = join(root, 'empty-bin')
    await mkdir(emptyBin, { recursive: true })

    const missingKimi = await getLocalAcpAuthStatus('kimi', { homeDir: root, pathEnv: emptyBin, env: {} })
    assert.equal(missingKimi.connected, false)
    assert.equal(missingKimi.credentialSource, 'none')

    const kimiBin = join(root, '.kimi-code', 'bin', 'kimi')
    await makeExecutable(kimiBin)
    const resolvedKimi = await resolveLocalExecutable(['kimi'], { homeDir: root, pathEnv: emptyBin })
    assert.equal(resolvedKimi, kimiBin)
    assert.ok(buildLocalAcpPath(emptyBin, root).includes(join(root, '.kimi-code', 'bin')))

    const unauthKimi = await getLocalAcpAuthStatus('kimi', { homeDir: root, pathEnv: emptyBin, env: {} })
    assert.equal(unauthKimi.connected, false)

    await mkdir(join(root, '.kimi-code', 'credentials'), { recursive: true })
    await writeFile(join(root, '.kimi-code', 'credentials', 'oauth.json'), '{"access_token":"ok"}\n', 'utf8')
    const connectedKimi = await getLocalAcpAuthStatus('kimi', { homeDir: root, pathEnv: emptyBin, env: {} })
    assert.equal(connectedKimi.connected, true)
    assert.equal(connectedKimi.credentialSource, 'ambient')

    const missingPi = await getLocalAcpAuthStatus('pi-acp', { homeDir: root, pathEnv: emptyBin, env: {} })
    assert.equal(missingPi.connected, false)

    await makeExecutable(join(root, '.local', 'bin', 'pi'))
    await makeExecutable(join(root, '.local', 'bin', 'pi-acp'))
    await mkdir(join(root, '.pi', 'agent'), { recursive: true })
    await writeFile(join(root, '.pi', 'agent', 'auth.json'), '{"anthropic":{"key":"x"}}\n', 'utf8')
    const connectedPi = await getLocalAcpAuthStatus('pi-acp', { homeDir: root, pathEnv: emptyBin, env: {} })
    assert.equal(connectedPi.connected, true)
    assert.equal(connectedPi.credentialSource, 'ambient')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('runtimeModelIconName resolves Pi ACP subprovider brand icons cleanly', () => {
  assert.equal(runtimeModelIconName({ provider: 'pi-acp', model: 'pi-acp:anthropic/claude-sonnet-4-6' }), 'claude')
  assert.equal(runtimeModelIconName({ provider: 'pi-acp', model: 'pi-acp:openai/gpt-5.4' }), 'openai')
  assert.equal(runtimeModelIconName({ provider: 'pi-acp', model: 'pi-acp:google/gemini-3-pro' }), 'gemini')
  assert.equal(runtimeModelIconName({ provider: 'pi-acp', model: 'pi-acp-default' }), undefined)
})

test('executeLocalAcpSettingsAction creates missing config files and returns openFilePath for Radius tabs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'radius-local-acp-open-'))
  try {
    const emptyCatalog = {
      provider: 'kimi',
      label: 'Kimi Code CLI',
      shortLabel: 'Kimi',
      defaultModel: 'kimi-default',
      models: [],
    }
    const kimiRes = await executeLocalAcpSettingsAction('kimi', 'kimi.openConfig', emptyCatalog, undefined, { homeDir: root, env: {} })
    assert.equal(kimiRes?.openFilePath, join(root, '.kimi-code', 'config.toml'))
    assert.equal((await stat(join(root, '.kimi-code', 'config.toml'))).isFile(), true)

    const piAuthRes = await executeLocalAcpSettingsAction('pi-acp', 'pi-acp.openAuthFile', emptyCatalog, undefined, { homeDir: root, env: {} })
    assert.equal(piAuthRes?.openFilePath, join(root, '.pi', 'agent', 'auth.json'))
    assert.equal((await stat(join(root, '.pi', 'agent', 'auth.json'))).mode & 0o777, 0o600)

    const piModelsRes = await executeLocalAcpSettingsAction('pi-acp', 'pi-acp.openModelsFile', emptyCatalog, undefined, { homeDir: root, env: {} })
    assert.equal(piModelsRes?.openFilePath, join(root, '.pi', 'agent', 'models.json'))
    assert.equal((await stat(join(root, '.pi', 'agent', 'models.json'))).isFile(), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
