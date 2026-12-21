import type { AgentHarnessExtensionModule } from '@main/lib/agent-runtime/extensions/plugin-types.ts'
import { respondToAcpPlan } from '@main/lib/acp/plan.ts'

export const antigravityAgentHarnessExtensionModule: AgentHarnessExtensionModule = {
  activate(host, manifest) {
    host.requireCapability('chat.turn.start')
    host.requireCapability('chat.turn.steer')
    host.requireCapability('chat.turn.abort')
    host.requireCapability('permissions.radius-ui')
    host.requireCapability('chat.plan.respond')
    host.requireCapability('browser.dynamic-tools')
    if (!manifest.runtimeCatalog) throw new Error('Antigravity manifest is missing its runtime catalog.')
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
          const { fetchAntigravityModelCatalog } = await import('@main/lib/antigravity/runtime.ts')
          return await fetchAntigravityModelCatalog(catalog)
        },
      },
      settings: {
        async status() {
          const { getAntigravityAuthStatus } = await import('@main/lib/antigravity/runtime.ts')
          return await getAntigravityAuthStatus()
        },
        async execute({ actionId, signal }) {
          if (actionId !== 'antigravity.login') throw new Error('Unknown Antigravity settings action.')
          const [{ runAntigravityLogin }, { antigravityCatalogFromModels }] = await Promise.all([
            import('@main/lib/antigravity/runtime.ts'),
            import('@main/lib/antigravity/model-catalog.ts'),
          ])
          const session = await runAntigravityLogin(signal)
          return { modelCatalog: antigravityCatalogFromModels(catalog, session) ?? catalog }
        },
      },
      permissions: {
        async respond(input) {
          const { replyToAntigravityPermission } = await import('@main/lib/antigravity/runner.ts')
          return replyToAntigravityPermission(input)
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
          const { steerAntigravityTurn } = await import('@main/lib/antigravity/runner.ts')
          await steerAntigravityTurn(input)
        },
        async start(input) {
          const { runAntigravityTurn } = await import('@main/lib/antigravity/runner.ts')
          const { spawnAntigravityAcp, invalidateAntigravityAuthStatus } = await import('@main/lib/antigravity/runtime.ts')
          await runAntigravityTurn(input, {
            spawnAcp: spawnAntigravityAcp,
            onAuthRequired: invalidateAntigravityAuthStatus,
            allowPlanMode: planModeOptIn,
          })
        },
        async abort({ requestId }) {
          const { abortAntigravityTurn } = await import('@main/lib/antigravity/runner.ts')
          abortAntigravityTurn(requestId)
        },
      },
    }
  },
}
