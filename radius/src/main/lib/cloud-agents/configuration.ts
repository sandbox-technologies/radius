/** Cheap capability discovery; no credentials, transports or device keys. */
export const DEFAULT_CLOUD_AGENTS_URL = 'https://cloud-agents.radiusbrowser.com'

export function cloudAgentsBaseUrl(
  env: NodeJS.ProcessEnv = process.env,
  _options: { isPackaged?: boolean; releaseChannel?: string | null } = {},
): string | null {
  if (env.RADIUS_CLOUD_AGENTS_ENABLED === '0') return null
  const raw = env.RADIUS_CLOUD_AGENTS_URL?.trim()
  if (raw) return raw.replace(/\/$/, '')
  if (env.RADIUS_CLOUD_AGENTS_ENABLED === '1') return DEFAULT_CLOUD_AGENTS_URL
  // Default OFF unless explicitly enabled via RADIUS_CLOUD_AGENTS_URL or RADIUS_CLOUD_AGENTS_ENABLED=1.
  return null
}

