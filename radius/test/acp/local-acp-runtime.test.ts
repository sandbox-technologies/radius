import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { BUNDLED_AGENT_HARNESS_EXTENSIONS, BUNDLED_AGENT_HARNESS_SETTINGS_CONFIGS } from '../../src/main/extensions/agent-harnesses/bundled.ts'
import { getProjectSettingsEnvironment, shutdownProjectSettingsWatchers } from '../../src/main/features/project-settings/project-settings-service.ts'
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
    const kimiConfigStat = await stat(join(root, '.kimi-code', 'config.toml'))
    assert.equal(kimiConfigStat.isFile(), true)
    assert.equal(kimiConfigStat.mode & 0o777, 0o600)
    assert.equal((await stat(join(root, '.kimi-code'))).mode & 0o777, 0o700)

    const piAuthRes = await executeLocalAcpSettingsAction('pi-acp', 'pi-acp.openAuthFile', emptyCatalog, undefined, { homeDir: root, env: {} })
    assert.equal(piAuthRes?.openFilePath, join(root, '.pi', 'agent', 'auth.json'))
    assert.equal((await stat(join(root, '.pi', 'agent', 'auth.json'))).mode & 0o777, 0o600)

    const piModelsRes = await executeLocalAcpSettingsAction('pi-acp', 'pi-acp.openModelsFile', emptyCatalog, undefined, { homeDir: root, env: {} })
    assert.equal(piModelsRes?.openFilePath, join(root, '.pi', 'agent', 'models.json'))
    const piModelsStat = await stat(join(root, '.pi', 'agent', 'models.json'))
    assert.equal(piModelsStat.isFile(), true)
    assert.equal(piModelsStat.mode & 0o777, 0o600)
    assert.equal((await stat(join(root, '.pi', 'agent'))).mode & 0o777, 0o700)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('getLocalAcpAuthStatus resolves nvm/Volta binaries from the login shell environment under bare GUI PATH', async () => {
  const root = await mkdtemp(join(tmpdir(), 'radius-local-acp-shell-path-'))
  try {
    const barePath = join(root, 'bare-bin')
    const nvmBin = join(root, '.nvm', 'versions', 'node', 'v22.19.0', 'bin')
    const voltaBin = join(root, '.volta', 'bin')
    await mkdir(barePath, { recursive: true })
    await makeExecutable(join(nvmBin, 'pi'))
    await makeExecutable(join(voltaBin, 'pi-acp'))
    await makeExecutable(join(voltaBin, 'kimi'))

    const barePi = await getLocalAcpAuthStatus('pi-acp', { homeDir: root, pathEnv: barePath, env: {} })
    assert.equal(barePi.connected, false)

    const shellPi = await getLocalAcpAuthStatus('pi-acp', {
      homeDir: root,
      pathEnv: barePath,
      resolveShellEnv: async () => ({
        PATH: `${nvmBin}:${voltaBin}:${barePath}`,
        AWS_PROFILE: 'bedrock-dev',
      }),
    })
    assert.equal(shellPi.connected, true)
    assert.equal(shellPi.credentialSource, 'environment')

    const shellKimi = await getLocalAcpAuthStatus('kimi', {
      homeDir: root,
      pathEnv: barePath,
      resolveShellEnv: async () => ({
        PATH: `${voltaBin}:${barePath}`,
        KIMI_API_KEY: 'test-key',
      }),
    })
    assert.equal(shellKimi.connected, true)
    assert.equal(shellKimi.credentialSource, 'environment')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('getLocalAcpAuthStatus recognizes cloud-provider companion and ambient credentials for Pi ACP', async () => {
  const root = await mkdtemp(join(tmpdir(), 'radius-local-acp-cloud-'))
  try {
    const binDir = join(root, 'bin')
    await makeExecutable(join(binDir, 'pi'))
    await makeExecutable(join(binDir, 'pi-acp'))

    const azureKeyOnly = await getLocalAcpAuthStatus('pi-acp', {
      homeDir: root,
      pathEnv: binDir,
      env: { AZURE_OPENAI_API_KEY: 'azure-key' },
    })
    assert.equal(azureKeyOnly.connected, false)

    const azureComplete = await getLocalAcpAuthStatus('pi-acp', {
      homeDir: root,
      pathEnv: binDir,
      env: { AZURE_OPENAI_API_KEY: 'azure-key', AZURE_OPENAI_RESOURCE_NAME: 'my-foundry' },
    })
    assert.equal(azureComplete.connected, true)
    assert.equal(azureComplete.credentialSource, 'environment')

    const bedrockIncomplete = await getLocalAcpAuthStatus('pi-acp', {
      homeDir: root,
      pathEnv: binDir,
      env: { AWS_ACCESS_KEY_ID: 'AKIAEXAMPLE' },
    })
    assert.equal(bedrockIncomplete.connected, false)

    const bedrockPair = await getLocalAcpAuthStatus('pi-acp', {
      homeDir: root,
      pathEnv: binDir,
      env: { AWS_ACCESS_KEY_ID: 'AKIAEXAMPLE', AWS_SECRET_ACCESS_KEY: 'secret' },
    })
    assert.equal(bedrockPair.connected, true)
    assert.equal(bedrockPair.credentialSource, 'environment')

    const bedrockProfile = await getLocalAcpAuthStatus('pi-acp', {
      homeDir: root,
      pathEnv: binDir,
      env: { AWS_PROFILE: 'work' },
    })
    assert.equal(bedrockProfile.connected, true)
    assert.equal(bedrockProfile.credentialSource, 'environment')

    const vertexMissingCreds = await getLocalAcpAuthStatus('pi-acp', {
      homeDir: root,
      pathEnv: binDir,
      env: { GOOGLE_CLOUD_PROJECT: 'demo-proj', GOOGLE_CLOUD_LOCATION: 'us-central1' },
    })
    assert.equal(vertexMissingCreds.connected, false)

    const adcPath = join(root, '.config', 'gcloud', 'application_default_credentials.json')
    await mkdir(join(root, '.config', 'gcloud'), { recursive: true })
    await writeFile(adcPath, '{"type":"authorized_user"}\n', 'utf8')
    const vertexAmbient = await getLocalAcpAuthStatus('pi-acp', {
      homeDir: root,
      pathEnv: binDir,
      env: { GOOGLE_CLOUD_PROJECT: 'demo-proj', GOOGLE_CLOUD_LOCATION: 'us-central1' },
    })
    assert.equal(vertexAmbient.connected, true)
    assert.equal(vertexAmbient.credentialSource, 'ambient')

    const cloudflareIncomplete = await getLocalAcpAuthStatus('pi-acp', {
      homeDir: root,
      pathEnv: binDir,
      env: { CLOUDFLARE_API_KEY: 'cf-key' },
    })
    assert.equal(cloudflareIncomplete.connected, false)

    const cloudflareComplete = await getLocalAcpAuthStatus('pi-acp', {
      homeDir: root,
      pathEnv: binDir,
      env: { CLOUDFLARE_API_KEY: 'cf-key', CLOUDFLARE_ACCOUNT_ID: 'acct-123' },
    })
    assert.equal(cloudflareComplete.connected, true)
    assert.equal(cloudflareComplete.credentialSource, 'environment')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('getLocalAcpAuthStatus merges project settings.local.toml environment secrets and PATH overrides', async () => {
  const root = await mkdtemp(join(tmpdir(), 'radius-local-acp-project-env-'))
  try {
    const homeDir = join(root, 'home')
    const bareBin = join(root, 'bare-bin')
    const shellBin = join(root, 'shell-bin')
    const projectDir = join(root, 'project')
    const projectBin = join(projectDir, 'node_modules', '.bin')
    await mkdir(homeDir, { recursive: true })
    await mkdir(bareBin, { recursive: true })
    await makeExecutable(join(shellBin, 'pi'))
    await makeExecutable(join(shellBin, 'pi-acp'))
    await makeExecutable(join(projectBin, 'kimi'))

    await mkdir(join(projectDir, '.radius'), { recursive: true })
    await writeFile(
      join(projectDir, '.radius', 'settings.local.toml'),
      [
        'version = 1',
        '',
        '[environment.variables]',
        `PATH = ${JSON.stringify(projectBin)}`,
        '',
        '[environment.secrets]',
        'ANTHROPIC_API_KEY = "sk-ant-project-only"',
        'KIMI_API_KEY = "sk-kimi-project-only"',
        '',
      ].join('\n'),
      'utf8',
    )

    const projectEnv = getProjectSettingsEnvironment(projectDir)
    assert.equal(projectEnv.ANTHROPIC_API_KEY, 'sk-ant-project-only')
    assert.equal(projectEnv.KIMI_API_KEY, 'sk-kimi-project-only')

    // Without project environment, global-only check reports disconnected.
    const globalOnlyPi = await getLocalAcpAuthStatus('pi-acp', {
      homeDir,
      pathEnv: bareBin,
      resolveShellEnv: async () => ({ PATH: shellBin }),
    })
    assert.equal(globalOnlyPi.connected, false)

    // Merging project settings.local.toml secrets unblocks Pi ACP while preserving shell PATH.
    const projectPi = await getLocalAcpAuthStatus('pi-acp', {
      homeDir,
      pathEnv: bareBin,
      resolveShellEnv: async () => ({ PATH: shellBin }),
      environment: projectEnv,
    })
    assert.equal(projectPi.connected, true)
    assert.equal(projectPi.credentialSource, 'environment')

    // Project PATH override + KIMI_API_KEY secret also resolves project-local Kimi CLI.
    const globalOnlyKimi = await getLocalAcpAuthStatus('kimi', {
      homeDir,
      pathEnv: bareBin,
      env: {},
    })
    assert.equal(globalOnlyKimi.connected, false)

    const projectKimi = await getLocalAcpAuthStatus('kimi', {
      homeDir,
      pathEnv: bareBin,
      env: {},
      environment: projectEnv,
    })
    assert.equal(projectKimi.connected, true)
    assert.equal(projectKimi.credentialSource, 'environment')
  } finally {
    shutdownProjectSettingsWatchers()
    await rm(root, { recursive: true, force: true })
  }
})
