import type { AgentHarnessExtensionModule } from '@main/lib/agent-runtime/extensions/plugin-types.ts'
import { respondToAcpPlan } from '@main/lib/acp/plan.ts'

export const kimiAgentHarnessExtensionModule: AgentHarnessExtensionModule = {
  activate(host, manifest) {
    host.requireCapability('chat.turn.start')
    host.requireCapability('chat.turn.steer')
    host.requireCapability('chat.turn.abort')
    host.requireCapability('permissions.radius-ui')
    host.requireCapability('chat.plan.respond')
    host.requireCapability('browser.dynamic-tools')
    if (!manifest.runtimeCatalog) throw new Error('Kimi manifest is missing its runtime catalog.')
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
          return await fetchLocalAcpModelCatalog('kimi', catalog)
        },
      },
      settings: {
        async status(input) {
          const { getLocalAcpAuthStatus } = await import('@main/lib/acp/local-acp-runtime.ts')
          return await getLocalAcpAuthStatus('kimi', input?.environment ? { environment: input.environment } : undefined)
        },
        async execute({ actionId, signal }) {
          const { executeLocalAcpSettingsAction } = await import('@main/lib/acp/local-acp-runtime.ts')
          return await executeLocalAcpSettingsAction('kimi', actionId, catalog, signal)
        },
      },
      auth: {
        async status(input) {
          const { getLocalAcpAuthStatus } = await import('@main/lib/acp/local-acp-runtime.ts')
          return await getLocalAcpAuthStatus('kimi', input?.environment ? { environment: input.environment } : undefined)
        },
      },
      permissions: {
        async respond(input) {
          const { replyToAcpPermission } = await import('@main/lib/acp/runner.ts')
          return replyToAcpPermission(input)
        },
      },
      plan: {
        respond(input) {
          host.requireCapability('chat.plan.respond')
          return respondToAcpPlan(input)
        },
      },
      turn: {
        async steer(input) {
          const { steerAcpTurn } = await import('@main/lib/acp/runner.ts')
          await steerAcpTurn(input, 'Kimi Code CLI')
        },
        async start(input) {
          const [{ runAcpTurn }, { spawnLocalAcp }] = await Promise.all([
            import('@main/lib/acp/runner.ts'),
            import('@main/lib/acp/local-acp-runtime.ts'),
          ])
          await runAcpTurn(input, {
            provider: 'kimi',
            label: 'Kimi Code CLI',
            sessionTable: 'acp_sessions',
            needsBrowserMcp: true,
            allowPlanMode: planModeOptIn,
            authRequiredMessage: '[Kimi Code CLI] Sign in with `kimi login` or configure Kimi credentials and try again.',
            spawnAcp: (cwd, environment) => spawnLocalAcp('kimi', cwd, environment),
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

export const activate = kimiAgentHarnessExtensionModule.activate
