import { CODEX_BRIDGE_PROVIDER_ID } from '@shared/codex/codex-bridge-runtime'
import { CLAUDE_CODE_PROVIDER_ID } from '@shared/claude-code/claude-code-runtime'
import { CURSOR_AGENT_PROVIDER_ID } from '@shared/cursor/cursor-agent-runtime'
import type { BrandIconName } from '@inspector/brand-icons/glyphs'
import { PI_RUNTIME_PROVIDER_ID, type BrowserShellRuntimeSelection } from '@shared/chat/contracts'
import { getPiInferenceProviderDefinition, parsePiInferenceProviderId, type PiInferenceProviderLogo } from '@shared/pi/inference-providers'

export function runtimeProviderIconName(provider: string): BrandIconName | undefined {
  if (provider === CODEX_BRIDGE_PROVIDER_ID) return 'openai'
  if (provider === CLAUDE_CODE_PROVIDER_ID) return 'claude'
  if (provider === CURSOR_AGENT_PROVIDER_ID) return 'cursor'
  if (provider === 'gemini-cli' || provider === 'antigravity') return 'gemini'
  return undefined
}

export function piInferenceProviderIconName(logo: PiInferenceProviderLogo): BrandIconName | undefined {
  if (logo === 'claude' || logo === 'anthropic') return 'claude'
  if (logo === 'codex' || logo === 'openai' || logo === 'azureai') return 'openai'
  if (logo === 'zai') return 'zai'
  return undefined
}

export function runtimeModelIconName(selection: Partial<BrowserShellRuntimeSelection>): BrandIconName | undefined {
  if (!selection.provider) return undefined
  if (selection.provider !== PI_RUNTIME_PROVIDER_ID) return runtimeProviderIconName(selection.provider)
  if (!selection.model) return undefined
  // A tab can name a custom model before its catalog is available.
  const model = selection.model.trim()
  const provider = parsePiInferenceProviderId(model.includes('/') ? model.split('/', 1)[0] : undefined)
  return piInferenceProviderIconName(getPiInferenceProviderDefinition(provider).logo)
}
