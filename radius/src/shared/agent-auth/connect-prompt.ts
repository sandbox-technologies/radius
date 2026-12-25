/**
 * What the composer shows instead of sending when the selected provider is
 * not connected. `sign-in` runs the provider's own login from the banner;
 * `settings` is for providers that only take an API key.
 */
export type AgentConnectPrompt = {
  provider: string
  title: string
  description: string
  actionLabel: string
  action: 'sign-in' | 'settings'
}

type AgentConnectPromptCopy = Omit<AgentConnectPrompt, 'provider'>

const CONNECT_PROMPT_COPY: Record<string, AgentConnectPromptCopy> = {
  antigravity: {
    title: 'Connect your Google account',
    description: 'Use Antigravity in Radius with your personal Google account.',
    actionLabel: 'Sign in with Google',
    action: 'sign-in',
  },
  'codex-bridge': {
    title: 'Connect your ChatGPT plan',
    description: 'Use your ChatGPT plan in Radius.',
    actionLabel: 'Continue with ChatGPT',
    action: 'sign-in',
  },
  'claude-code': {
    title: 'Connect your Claude plan',
    description: 'Use your Claude plan in Radius.',
    actionLabel: 'Continue with Claude',
    action: 'sign-in',
  },
  cursor: {
    title: 'Add your Cursor API key',
    description: 'Use your Cursor account in Radius.',
    actionLabel: 'Open settings',
    action: 'settings',
  },
  kimi: {
    title: 'Connect Kimi Code CLI',
    description: 'Sign in with `kimi login` or configure Kimi Code CLI credentials in Settings.',
    actionLabel: 'Open settings',
    action: 'settings',
  },
  'pi-acp': {
    title: 'Configure Pi providers',
    description: 'Configure your Pi CLI credentials in ~/.pi/agent/auth.json or Settings.',
    actionLabel: 'Open settings',
    action: 'settings',
  },
}

const FALLBACK_CONNECT_PROMPT_COPY: AgentConnectPromptCopy = {
  title: 'Connect an agent',
  description: 'Connect an account in Settings to send this message.',
  actionLabel: 'Open settings',
  action: 'settings',
}

/** Provider id → connected, as the model picker already reads it. */
export type AgentConnectionStatusMap = Readonly<Record<string, boolean | null | undefined>>

/**
 * Auth status is optimistic until the first payload arrives, the same rule the
 * model picker and runtime selection follow: only an explicit `false` counts
 * as disconnected. Unknown must never hold a message.
 */
export function isAgentProviderDisconnected(
  provider: string | null | undefined,
  connectionStatus: AgentConnectionStatusMap | null | undefined,
): boolean {
  if (!provider || !connectionStatus) return false
  return connectionStatus[provider] === false
}

/** The connect prompt for a provider, whatever its status. */
export function agentConnectPromptFor(provider: string): AgentConnectPrompt {
  return { provider, ...(CONNECT_PROMPT_COPY[provider] ?? FALLBACK_CONNECT_PROMPT_COPY) }
}

/** The connect prompt for a provider that is disconnected; null when it is not. */
export function agentConnectPromptForProvider(
  provider: string | null | undefined,
  connectionStatus: AgentConnectionStatusMap | null | undefined,
): AgentConnectPrompt | null {
  if (!provider || !isAgentProviderDisconnected(provider, connectionStatus)) return null
  return agentConnectPromptFor(provider)
}
