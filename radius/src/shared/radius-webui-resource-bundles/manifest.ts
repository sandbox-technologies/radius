export interface RadiusWebUiResourceBundleBridgeConfig {
  allowedEmbedderChannels: string[]
  allowedPageChannels: string[]
}

export interface RadiusWebUiResourceBundleDeclaration {
  name: string
  sourcePage: string
  title: string
  patterns: string[]
  directory: string
  placements: string[]
  restore: string
  requiredPermissions: string[]
  /**
   * Passed through to `session.contentViewPages`: the page receives the
   * native paths of files dropped on it. Electron gives them to no page that
   * does not ask.
   */
  nativeDropPaths: boolean
  bridge: RadiusWebUiResourceBundleBridgeConfig
}

export interface RadiusWebUiResourceBundleManifest {
  schemaVersion: 1
  scheme: string
  privileges: Record<string, boolean>
  permissions: string[]
  bundles: RadiusWebUiResourceBundleDeclaration[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map(readString).filter(Boolean)
}

function readBooleanRecord(value: unknown): Record<string, boolean> {
  if (!isRecord(value)) return {}
  const out: Record<string, boolean> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'boolean') out[key] = entry
  }
  return out
}

function readBridgeConfig(value: unknown): RadiusWebUiResourceBundleBridgeConfig {
  const record = isRecord(value) ? value : {}
  return {
    allowedEmbedderChannels: readStringArray(record.allowedEmbedderChannels),
    allowedPageChannels: readStringArray(record.allowedPageChannels),
  }
}

function readBundle(value: unknown): RadiusWebUiResourceBundleDeclaration | null {
  if (!isRecord(value)) return null
  const name = readString(value.name)
  const sourcePage = readString(value.sourcePage)
  const title = readString(value.title)
  const patterns = readStringArray(value.patterns)
    .map((pattern) => pattern.startsWith('/') ? pattern : `/${pattern}`)
  const directory = readString(value.directory)
  if (!name || !sourcePage || !title || patterns.length === 0 || !directory) return null
  return {
    name,
    sourcePage,
    title,
    patterns,
    directory,
    placements: readStringArray(value.placements),
    restore: readString(value.restore) || 'restorable',
    requiredPermissions: readStringArray(value.requiredPermissions),
    nativeDropPaths: value.nativeDropPaths === true,
    bridge: readBridgeConfig(value.bridge),
  }
}

export function parseRadiusWebUiResourceBundleManifest(
  value: unknown,
): RadiusWebUiResourceBundleManifest | null {
  if (!isRecord(value)) return null
  if (value.schemaVersion !== 1 && value.schema_version !== 1) return null
  const scheme = readString(value.scheme)
  if (!scheme) return null
  const bundles = Array.isArray(value.bundles)
    ? value.bundles.map(readBundle).filter((bundle): bundle is RadiusWebUiResourceBundleDeclaration => bundle !== null)
    : []
  if (bundles.length === 0) return null
  return {
    schemaVersion: 1,
    scheme,
    privileges: readBooleanRecord(value.privileges),
    permissions: readStringArray(value.permissions),
    bundles,
  }
}
