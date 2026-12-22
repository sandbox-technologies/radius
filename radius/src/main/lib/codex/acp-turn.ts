import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { abortAcpTurn, hasAcpTurn, replyToAcpPermission, runAcpTurn, steerAcpTurn } from '@main/lib/acp/runner.ts'
import type { AcpSessionOption } from '@main/lib/acp/session-config.ts'
import type {
  RuntimeAgentTurnStartInput,
  RuntimeAgentTurnSteerInput,
} from '@main/lib/agent-runtime/extensions/types.ts'
import type { BrowserShellChatStartRequest, BrowserShellPermissionMode } from '@shared/chat/contracts.ts'
import {
  codexCredentialSourceFromRuntimeModel,
  codexModelFromRuntimeModel,
  codexReasoningEffortFromIntelligenceLevel,
  codexServiceTierFromSpeed,
  codexUsesNativeConfigurationDefaults,
} from '@shared/codex/codex-bridge-runtime.ts'
import { createCodexRuntimeConfiguration } from '../../extensions/agent-harnesses/codex/runtime-configuration.ts'
import { ensureCodexAppServerCommand } from './binary.ts'
import { resolveCodexBridgeNativeConfigForRequest } from './native-config.ts'

const PROVIDER = 'codex'
const LABEL = 'Codex'

/**
 * The adapter's `agent` mode has a model approve actions in the person's place,
 * so it is only for chats set to approve automatically.
 */
function codexAcpMode(permissionMode: BrowserShellPermissionMode | undefined): string {
  if (permissionMode === 'bypass') return 'agent-full-access'
  if (permissionMode === 'auto-approve') return 'agent'
  return 'workspace-write'
}

/** The adapter's options for a turn. One left out keeps what `config.toml` says. */
export function codexAcpOptions({ context }: BrowserShellChatStartRequest): AcpSessionOption[] {
  const { runtime } = context
  const model = codexModelFromRuntimeModel(runtime.model, runtime.credentialSource)
  const effort = codexReasoningEffortFromIntelligenceLevel(runtime.intelligenceLevel)
  const options: AcpSessionOption[] = [
    { id: 'mode', value: codexAcpMode(runtime.permissionMode) },
    { id: 'collaboration_mode', value: runtime.chatMode === 'plan' ? 'plan' : 'default' },
  ]
  if (codexUsesNativeConfigurationDefaults(runtime.model)) return options
  if (model) options.push({ id: 'model', value: model })
  if (effort) options.push({ id: 'reasoning_effort', value: effort, optional: true })
  options.push({ id: 'fast-mode', value: codexServiceTierFromSpeed(runtime.speed) ? 'fast' : 'off', optional: true })
  return options
}

/** The adapter is a development dependency for now: a packaged Radius does not have it. */
async function spawnCodexAcp(input: RuntimeAgentTurnStartInput) {
  const { cwd, environment, request, secretValues } = input
  const [native, codexPath] = await Promise.all([
    resolveCodexBridgeNativeConfigForRequest(request, { cwd, environment, secretValues }),
    ensureCodexAppServerCommand(),
  ])
  const { thread } = createCodexRuntimeConfiguration({ request, cwd, nativeConfig: native })
  const adapter = createRequire(import.meta.url).resolve('@agentclientprotocol/codex-acp')
  // Radius's executable needs ELECTRON_RUN_AS_NODE to run a script. Codex and
  // the commands it runs must not inherit it.
  return spawn(process.execPath, [
    '-e', 'delete process.env.ELECTRON_RUN_AS_NODE; import(require("node:url").pathToFileURL(process.argv[1]))', adapter,
  ], {
    cwd,
    env: {
      ...native.env,
      ELECTRON_RUN_AS_NODE: '1',
      CODEX_PATH: codexPath,
      CODEX_CONFIG: JSON.stringify({
        developer_instructions: thread.developerInstructions,
        sandbox_workspace_write: { writable_roots: thread.runtimeWorkspaceRoots, network_access: true },
      }),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
}

export function runCodexAcpTurn(input: RuntimeAgentTurnStartInput): Promise<void> {
  const { model, credentialSource } = input.request.context.runtime
  return runAcpTurn(input, {
    provider: PROVIDER,
    label: LABEL,
    authRequiredMessage: 'Sign in to Codex in Settings → Agents and try again.',
    prefixErrorWithLabel: false,
    allowPlanMode: true,
    answersForms: true,
    steering: 'extension',
    sessionOptions: codexAcpOptions(input.request),
    // Each sign-in has its own Codex home.
    launchKey: codexCredentialSourceFromRuntimeModel(model, credentialSource),
    spawnAcp: () => spawnCodexAcp(input),
  })
}

export function steerCodexAcpTurn(input: RuntimeAgentTurnSteerInput): Promise<void> {
  return steerAcpTurn(input, LABEL)
}

export { hasAcpTurn as hasCodexAcpTurn, abortAcpTurn as abortCodexAcpTurn, replyToAcpPermission as replyToCodexAcpPermission }
