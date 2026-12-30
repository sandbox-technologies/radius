import { CODEX_BRIDGE_PROVIDER_ID } from '@shared/codex/codex-bridge-runtime'
import { CLAUDE_CODE_PROVIDER_ID } from '@shared/claude-code/claude-code-runtime'
import { CURSOR_AGENT_PROVIDER_ID } from '@shared/cursor/cursor-agent-runtime'
import type { BrandIconName } from '@inspector/brand-icons/glyphs'
import { acpNativeModelId } from '@shared/agent-runtime/acp-model-id'
import { type BrowserShellRuntimeSelection } from '@shared/chat/contracts'
import {
  getInferenceProviderDefinition,
  isInferenceProviderId,
  type InferenceProviderLogo,
} from '@shared/agent-auth/inference-providers'

export function runtimeProviderIconName(provider: string): BrandIconName | undefined {
  if (provider === CODEX_BRIDGE_PROVIDER_ID) return 'openai'
  if (provider === CLAUDE_CODE_PROVIDER_ID) return 'claude'
  if (provider === CURSOR_AGENT_PROVIDER_ID) return 'cursor'
  if (provider === 'gemini-cli' || provider === 'antigravity') return 'gemini'
  return undefined
}

export function inferenceProviderIconName(logo: InferenceProviderLogo): BrandIconName | undefined {
  if (logo === 'claude' || logo === 'anthropic') return 'claude'
  if (logo === 'codex' || logo === 'openai' || logo === 'azureai') return 'openai'
  if (logo === 'zai') return 'zai'
  return undefined
}

export function runtimeModelIconName(selection: Partial<BrowserShellRuntimeSelection>): BrandIconName | undefined {
  if (!selection.provider) return undefined
  if (selection.provider === 'pi-acp') {
    const nativeId = acpNativeModelId('pi-acp', selection.model)
    const slash = nativeId?.indexOf('/') ?? -1
    const piProvider = slash > 0 ? nativeId?.slice(0, slash) : undefined
    if (!piProvider) return undefined
    if (piProvider === 'google' || piProvider.startsWith('google-')) return 'gemini'
    if (isInferenceProviderId(piProvider)) {
      return inferenceProviderIconName(getInferenceProviderDefinition(piProvider).logo)
    }
    return undefined
  }
  return runtimeProviderIconName(selection.provider)
}
