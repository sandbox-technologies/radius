import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { abortAcpTurn, hasAcpTurn, replyToAcpPermission, runAcpTurn, steerAcpTurn } from '@main/lib/acp/runner.ts'
import type { RuntimeAgentTurnStartInput, RuntimeAgentTurnSteerInput } from '@main/lib/agent-runtime/extensions/types.ts'
import { attachmentScratchRoot } from '@main/lib/chat/file-attachment-processing.ts'
import { harnessWorkspaceForChat } from '@main/lib/chat/harness-workspace.ts'
import { selectedSkillDirectories } from '@main/lib/skills/selected-skill-context.ts'
import { claudeCodeSdkModelFromRuntimeModel } from '@shared/claude-code/claude-code-runtime.ts'
import type { BrowserShellChatStartRequest } from '@shared/chat/contracts.ts'
import { createClaudeCodeRuntimeConfiguration } from '../../extensions/agent-harnesses/claude-code/index.ts'
import { ensureClaudeCodeExecutable } from './binary.ts'
import { resolveClaudeCodeNativeConfigForRequest } from './native-config.ts'

const LABEL = 'Claude Code'

/** Claude's own mode for a turn. "Approve automatically" is Radius answering for the person, not a Claude mode. */
export function claudeAcpMode({ context: { runtime } }: BrowserShellChatStartRequest): string {
  if (runtime.chatMode === 'plan') return 'plan'
  return runtime.permissionMode === 'bypass' ? 'bypassPermissions' : 'default'
}

/** The Claude SDK options of a session. The adapter takes them as they are. */
export function claudeAcpSessionOptions(input: RuntimeAgentTurnStartInput) {
  const { request, cwd } = input
  const { identity, runtime } = request.context
  // A chat without a folder works in a scratch one, and may reach the rest of the home folder.
  const isStandalone = ![identity.projectPath, identity.workspaceRootPath, identity.cwdPath].some(path => path?.trim())
    && !harnessWorkspaceForChat(request.conversationId)
    && !harnessWorkspaceForChat(request.sessionId)
  const { options } = createClaudeCodeRuntimeConfiguration({
    request,
    cwd,
    extraWorkspaceRoots: [
      ...(isStandalone ? [homedir()] : []),
      attachmentScratchRoot(),
      ...selectedSkillDirectories(request.request.mentionContexts),
    ],
    skillPluginPaths: input.radiusProductSkillPluginPaths,
  })
  const model = claudeCodeSdkModelFromRuntimeModel(runtime.model)
  return {
    ...options,
    // The adapter lets a session bypass permissions unless told not to.
    allowDangerouslySkipPermissions: runtime.permissionMode === 'bypass',
    ...(model ? { model } : {}),
  }
}

/** The adapter is a development dependency for now: a packaged Radius does not have it. */
async function spawnClaudeAcp({ cwd, environment, request, secretValues }: RuntimeAgentTurnStartInput) {
  const [native, executable] = await Promise.all([
    resolveClaudeCodeNativeConfigForRequest(request, { cwd, environment, secretValues }),
    ensureClaudeCodeExecutable(),
  ])
  if (!native.connected) throw new Error('Claude Code is not authenticated.')
  const manifest = createRequire(import.meta.url).resolve('@agentclientprotocol/claude-agent-acp/package.json')
  const adapter = join(dirname(manifest), 'dist/index.js')
  // Radius's executable needs ELECTRON_RUN_AS_NODE to run a script. Claude and
  // the commands it runs must not inherit it.
  return spawn(process.execPath, [
    '-e', 'delete process.env.ELECTRON_RUN_AS_NODE; import(require("node:url").pathToFileURL(process.argv[1]))', adapter,
  ], {
    cwd,
    env: { ...native.env, ELECTRON_RUN_AS_NODE: '1', CLAUDE_CODE_EXECUTABLE: executable },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
}

export function runClaudeAcpTurn(input: RuntimeAgentTurnStartInput): Promise<void> {
  const options = claudeAcpSessionOptions(input)
  return runAcpTurn(input, {
    provider: 'claude-code',
    label: LABEL,
    authRequiredMessage: 'Claude Code is not connected. Run claude login or add an Anthropic API key in Settings > Agents.',
    prefixErrorWithLabel: false,
    allowPlanMode: true,
    answersForms: true,
    approvesAutomatically: true,
    planTools: 'browser',
    steering: 'extension',
    sessionOptions: [{ id: 'mode', value: claudeAcpMode(input.request) }],
    sessionMeta: { claudeCode: { options } },
    // Claude reads these when it starts, so another model or effort starts it again on the same session.
    launchKey: JSON.stringify([input.request.context.runtime.credentialSource, options]),
    spawnAcp: () => spawnClaudeAcp(input),
  })
}

export function steerClaudeAcpTurn(input: RuntimeAgentTurnSteerInput): Promise<void> {
  return steerAcpTurn(input, LABEL)
}

export { hasAcpTurn as hasClaudeAcpTurn, abortAcpTurn as abortClaudeAcpTurn, replyToAcpPermission as replyToClaudeAcpPermission }
