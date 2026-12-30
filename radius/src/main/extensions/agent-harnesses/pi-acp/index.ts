import type { AgentHarnessExtensionModule } from '@main/lib/agent-runtime/extensions/plugin-types.ts'

export const piAcpAgentHarnessExtensionModule: AgentHarnessExtensionModule = {
  activate(host, manifest) {
    host.requireCapability('chat.turn.start')
    host.requireCapability('chat.turn.steer')
    host.requireCapability('chat.turn.abort')
    host.requireCapability('permissions.radius-ui')
    if (!manifest.runtimeCatalog) throw new Error('Pi ACP manifest is missing its runtime catalog.')
    const catalog = { ...manifest.runtimeCatalog, credentialSource: 'ambient' }
    const planModeOptIn = catalog.chatModes?.includes('plan') === true
    return {
      id: manifest.id,
      provider: manifest.runtime.provider,
      rawAdapter: manifest.runtime.rawAdapter,
      metadata: { label: manifest.runtime.label, harness: manifest.runtime.harness },
      models: {
        list: () => catalog,
        async fetch() {
          const { fetchLocalAcpModelCatalog } = await import('@main/lib/acp/local-acp-runtime.ts')
          return await fetchLocalAcpModelCatalog('pi-acp', catalog)
        },
      },
      settings: {
        async status(input) {
          const { getLocalAcpAuthStatus } = await import('@main/lib/acp/local-acp-runtime.ts')
          return await getLocalAcpAuthStatus('pi-acp', input?.environment ? { environment: input.environment } : undefined)
        },
        async execute({ actionId, signal }) {
          const { executeLocalAcpSettingsAction } = await import('@main/lib/acp/local-acp-runtime.ts')
          return await executeLocalAcpSettingsAction('pi-acp', actionId, catalog, signal)
        },
      },
      auth: {
        async status(input) {
          const { getLocalAcpAuthStatus } = await import('@main/lib/acp/local-acp-runtime.ts')
          return await getLocalAcpAuthStatus('pi-acp', input?.environment ? { environment: input.environment } : undefined)
        },
      },
      permissions: {
        async respond(input) {
          const { replyToAcpPermission } = await import('@main/lib/acp/runner.ts')
          return replyToAcpPermission(input)
        },
      },
      turn: {
        async steer(input) {
          const { steerAcpTurn } = await import('@main/lib/acp/runner.ts')
          await steerAcpTurn(input, 'Pi ACP')
        },
        async start(input) {
          const [{ runAcpTurn }, { spawnLocalAcp }] = await Promise.all([
            import('@main/lib/acp/runner.ts'),
            import('@main/lib/acp/local-acp-runtime.ts'),
          ])
          await runAcpTurn(input, {
            provider: 'pi-acp',
            label: 'Pi ACP',
            sessionTable: 'acp_sessions',
            needsBrowserMcp: false,
            allowPlanMode: planModeOptIn,
            authRequiredMessage: '[Pi ACP] Configure Pi provider credentials in `~/.pi/agent/auth.json` and try again.',
            spawnAcp: (cwd, environment) => spawnLocalAcp('pi-acp', cwd, environment),
          })
        },
        async abort({ requestId }) {
          const { abortAcpTurn } = await import('@main/lib/acp/runner.ts')
          abortAcpTurn(requestId)
        },
      },
    }
  },
}

export const activate = piAcpAgentHarnessExtensionModule.activate
