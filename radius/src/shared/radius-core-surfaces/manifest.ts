import surfacesConfig from './surfaces.json'

export const RADIUS_CORE_EXTENSION_NAME = surfacesConfig.extension.name
export const RADIUS_CORE_EXTENSION_ID = surfacesConfig.extension.id
export const RADIUS_CORE_EXTENSION_PUBLIC_KEY = surfacesConfig.extension.publicKey
export const RADIUS_CORE_EXTENSION_KIND = surfacesConfig.extension.kind

export type RadiusSurfacePlacement = 'newtab' | 'tab' | 'split' | 'dock' | 'popout'

export type RadiusSurfaceRestoreBehavior = 'replaceable' | 'restorable'

export interface RadiusCoreSurfaceDefinition {
  name: string
  sourcePage?: string
  path: string
  title: string
  placements: RadiusSurfacePlacement[]
  restore: RadiusSurfaceRestoreBehavior
  requiredPermissions: string[]
  webUiResource?: {
    enabled?: boolean
    patterns?: string[]
    /**
     * Ask Electron to add the native paths of files dropped on this page to
     * the drop's data. Only pages that turn dropped files into paths (a
     * terminal prompt, an attachment) should set it.
     */
    nativeDropPaths?: boolean
  }
}

export interface RadiusExtensionSurfaceDeclaration {
  path: string
  title: string
  placements: RadiusSurfacePlacement[]
  restore: RadiusSurfaceRestoreBehavior
  requiredPermissions?: string[]
}

export interface RadiusExtensionSurfaceManifest {
  schemaVersion: 1
  extension: {
    kind: 'first-party-radius-core'
  }
  surfaces: Record<string, RadiusExtensionSurfaceDeclaration>
  permissions: string[]
}

export const RADIUS_CORE_SURFACES: readonly RadiusCoreSurfaceDefinition[] =
  surfacesConfig.surfaces.map((surface) => ({
    ...surface,
    placements: surface.placements as RadiusSurfacePlacement[],
    restore: surface.restore as RadiusSurfaceRestoreBehavior,
  }))

export const RADIUS_CORE_SURFACE_PATHS = Object.freeze(
  Object.fromEntries(RADIUS_CORE_SURFACES.map((surface) => [surface.name, surface.path])),
) as Readonly<Record<RadiusCoreSurfaceName, string>>

export type RadiusCoreSurfaceName = typeof surfacesConfig.surfaces[number]['name']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((entry) => readString(entry))
    .filter(Boolean)
}

function readPlacements(value: unknown): RadiusSurfacePlacement[] {
  const placements = readStringArray(value)
    .filter((placement): placement is RadiusSurfacePlacement =>
      placement === 'newtab' ||
      placement === 'tab' ||
      placement === 'split' ||
      placement === 'dock' ||
      placement === 'popout',
    )
  return placements.length > 0 ? placements : ['tab']
}

function readRestore(value: unknown): RadiusSurfaceRestoreBehavior {
  return value === 'replaceable' ? 'replaceable' : 'restorable'
}

function normalizeSurfacePath(path: string): string {
  return path.replace(/^\/+/u, '')
}

export function parseRadiusExtensionSurfaceManifest(
  value: unknown,
): RadiusExtensionSurfaceManifest | null {
  if (!isRecord(value)) return null
  if (value.schemaVersion !== 1 && value.schema_version !== 1) return null

  const extension = isRecord(value.extension) ? value.extension : {}
  const kind = readString(extension.kind)
  if (kind !== 'first-party-radius-core') return null

  const rawSurfaces = isRecord(value.surfaces) ? value.surfaces : null
  if (!rawSurfaces) return null

  const surfaces: Record<string, RadiusExtensionSurfaceDeclaration> = {}
  for (const [surfaceName, rawSurface] of Object.entries(rawSurfaces)) {
    if (!isRecord(rawSurface)) continue
    const name = readString(surfaceName)
    const path = normalizeSurfacePath(readString(rawSurface.path))
    const title = readString(rawSurface.title)
    if (!name || !path || !title) continue
    surfaces[name] = {
      path,
      title,
      placements: readPlacements(rawSurface.placements),
      restore: readRestore(rawSurface.restore),
      requiredPermissions: readStringArray(rawSurface.requiredPermissions),
    }
  }

  if (Object.keys(surfaces).length === 0) return null

  return {
    schemaVersion: 1,
    extension: { kind: 'first-party-radius-core' },
    surfaces,
    permissions: readStringArray(value.permissions),
  }
}

export function createRadiusCoreSurfaceManifest(): RadiusExtensionSurfaceManifest {
  return {
    schemaVersion: 1,
    extension: {
      kind: 'first-party-radius-core',
    },
    surfaces: Object.fromEntries(RADIUS_CORE_SURFACES.map((surface) => [
      surface.name,
      {
        path: surface.path,
        title: surface.title,
        placements: surface.placements,
        restore: surface.restore,
        requiredPermissions: surface.requiredPermissions,
      },
    ])),
    permissions: [...surfacesConfig.permissions],
  }
}
