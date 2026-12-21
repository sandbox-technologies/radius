import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

import {
  allCoronaRegistryPaths,
  allCoronaStateDomains,
} from '../../src/shared/radius-core-surfaces/corona-api'

const repoRoot = resolve(import.meta.dirname, '..', '..')
const sourceRoot = resolve(repoRoot, 'src')
const radiusCoreSurfacesRoot = resolve(sourceRoot, 'shared/radius-core-surfaces')
const radiusCoreSurfacesConfigPath = resolve(radiusCoreSurfacesRoot, 'surfaces.json')
const radiusCoreCapabilitiesConfigPath = resolve(radiusCoreSurfacesRoot, 'capabilities.json')

const FORBIDDEN_BROWSER_BARREL_IMPORTS = [
  /from ['"]node:/,
  /from ['"]electron['"]/,
  /from ['"]fs['"]/,
  /from ['"]path['"]/,
  /require\(['"]node:/,
  /require\(['"]electron['"]\)/,
  /require\(['"]fs['"]\)/,
  /require\(['"]path['"]\)/,
]

function readSource(path: string): string {
  return readFileSync(path, 'utf8')
}

function readJson(path: string): unknown {
  return JSON.parse(readSource(path))
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  assert.equal(typeof value, 'object', `${label} must be an object`)
  assert.notEqual(value, null, `${label} must be an object`)
  assert.equal(Array.isArray(value), false, `${label} must be an object`)
  return value as Record<string, unknown>
}

function requireStringArray(value: unknown, label: string): string[] {
  assert.equal(Array.isArray(value), true, `${label} must be an array`)
  const entries = value as unknown[]
  for (const entry of entries) {
    assert.equal(typeof entry, 'string', `${label} entries must be strings`)
    const stringEntry = entry as string
    assert.notEqual(stringEntry.trim(), '', `${label} entries must not be empty`)
  }
  return entries as string[]
}

function requireString(value: unknown, label: string): string {
  assert.equal(typeof value, 'string', `${label} must be a string`)
  const stringValue = value as string
  assert.notEqual(stringValue.trim(), '', `${label} must not be empty`)
  return stringValue
}

function assertNoDuplicateStrings(values: readonly string[], label: string): void {
  assert.deepEqual(
    [...values].sort(),
    [...new Set(values)].sort(),
    `${label} must not contain duplicate entries`,
  )
}

function resolveLocalTsModule(fromPath: string, specifier: string): string | null {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return null
  const basePath = resolve(resolve(fromPath, '..'), specifier)
  for (const candidate of [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    resolve(basePath, 'index.ts'),
  ]) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function collectBrowserBarrelFiles(entryPath: string): string[] {
  const pending = [entryPath]
  const visited = new Set<string>()

  while (pending.length > 0) {
    const path = pending.pop()
    if (!path || visited.has(path)) continue
    visited.add(path)

    const source = readSource(path)
    const moduleSpecifiers = source.matchAll(
      /\b(?:import|export)\s+(?:type\s+)?(?:[^'"]*\s+from\s+)?['"]([^'"]+)['"]/g,
    )
    for (const match of moduleSpecifiers) {
      const dependencyPath = resolveLocalTsModule(path, match[1])
      if (dependencyPath?.startsWith(radiusCoreSurfacesRoot)) {
        pending.push(dependencyPath)
      }
    }
  }

  return [...visited].sort()
}

test('Radius Core shared public barrel stays browser-safe', () => {
  const publicBarrelPath = resolve(radiusCoreSurfacesRoot, 'index.ts')
  const files = collectBrowserBarrelFiles(publicBarrelPath)

  assert.deepEqual(
    files.map((file) => file.slice(radiusCoreSurfacesRoot.length + 1)),
    [
      'capabilities.json',
      'capabilities.ts',
      'corona-api.ts',
      'index.ts',
      'manifest.ts',
      'surface-metadata.ts',
      'surfaces.json',
      'urls.ts',
    ],
  )

  for (const file of files) {
    const source = readSource(file)
    for (const forbiddenImport of FORBIDDEN_BROWSER_BARREL_IMPORTS) {
      assert.doesNotMatch(
        source,
        forbiddenImport,
        `${file.slice(repoRoot.length + 1)} must stay browser-safe`,
      )
    }
  }
})

test('Radius Core surface capabilities stay aligned with declared surfaces', () => {
  const surfacesConfig = requireRecord(readJson(radiusCoreSurfacesConfigPath), 'surfaces.json')
  const capabilitiesConfig = requireRecord(
    readJson(radiusCoreCapabilitiesConfigPath),
    'capabilities.json',
  )
  assert.equal(surfacesConfig.schemaVersion, 1)
  assert.equal(capabilitiesConfig.schemaVersion, 1)

  const declaredPermissions = new Set(
    requireStringArray(surfacesConfig.permissions, 'surfaces.json permissions'),
  )
  const surfaces = Array.isArray(surfacesConfig.surfaces) ? surfacesConfig.surfaces : []
  assert.notEqual(surfaces.length, 0, 'surfaces.json must declare at least one surface')

  const surfaceNames = surfaces.map((rawSurface, index) => {
    const surface = requireRecord(rawSurface, `surfaces[${index}]`)
    const surfaceName = requireString(surface.name, `surfaces[${index}].name`)
    const requiredPermissions = requireStringArray(
      surface.requiredPermissions,
      `surfaces[${index}].requiredPermissions`,
    )
    for (const permission of requiredPermissions) {
      assert.equal(
        declaredPermissions.has(permission),
        true,
        `${surfaceName} requires undeclared permission ${permission}`,
      )
    }
    return surfaceName
  })
  assertNoDuplicateStrings(surfaceNames, 'surface names')

  const surfaceCapabilities = requireRecord(capabilitiesConfig.surfaces, 'capabilities.surfaces')
  assert.deepEqual(
    Object.keys(surfaceCapabilities).sort(),
    [...surfaceNames].sort(),
    'capabilities.surfaces must match surfaces.json exactly',
  )

  const channelGroups = requireRecord(capabilitiesConfig.channelGroups, 'capabilities.channelGroups')
  const apiPathGroups = requireRecord(capabilitiesConfig.apiPathGroups, 'capabilities.apiPathGroups')
  const requestGroups = requireRecord(apiPathGroups.request, 'capabilities.apiPathGroups.request')
  const subscriptionGroups = requireRecord(
    apiPathGroups.subscription,
    'capabilities.apiPathGroups.subscription',
  )

  const usedChannelGroups = new Set<string>()
  const usedRequestGroups = new Set<string>()
  const usedSubscriptionGroups = new Set<string>()
  const terminalSurfaceCapabilities = requireRecord(
    surfaceCapabilities.terminal,
    'capabilities.surfaces.terminal',
  )
  assert.deepEqual(
    requireStringArray(terminalSurfaceCapabilities.pageChannelGroups, 'capabilities.surfaces.terminal.pageChannelGroups'),
    ['terminalPage', 'radiusCoreApiPage'],
    'terminal surface must allow terminal page-to-host shortcut messages',
  )
  assert.deepEqual(
    requireStringArray(terminalSurfaceCapabilities.hostChannelGroups, 'capabilities.surfaces.terminal.hostChannelGroups'),
    ['baseHost', 'terminalHost', 'radiusCoreApiHost'],
    'terminal surface must allow host-to-page shortcut messages',
  )

  for (const [groupName, rawChannels] of Object.entries(channelGroups)) {
    const channels = requireStringArray(rawChannels, `channelGroups.${groupName}`)
    assertNoDuplicateStrings(channels, `channelGroups.${groupName}`)
  }
  for (const [groupName, rawPaths] of Object.entries(requestGroups)) {
    const paths = requireStringArray(rawPaths, `apiPathGroups.request.${groupName}`)
    assertNoDuplicateStrings(paths, `apiPathGroups.request.${groupName}`)
  }
  for (const [groupName, rawPaths] of Object.entries(subscriptionGroups)) {
    const paths = requireStringArray(rawPaths, `apiPathGroups.subscription.${groupName}`)
    assertNoDuplicateStrings(paths, `apiPathGroups.subscription.${groupName}`)
  }

  for (const surfaceName of surfaceNames) {
    const capabilities = requireRecord(
      surfaceCapabilities[surfaceName],
      `capabilities.surfaces.${surfaceName}`,
    )
    const pageChannelGroups = requireStringArray(
      capabilities.pageChannelGroups,
      `capabilities.surfaces.${surfaceName}.pageChannelGroups`,
    )
    const hostChannelGroups = requireStringArray(
      capabilities.hostChannelGroups,
      `capabilities.surfaces.${surfaceName}.hostChannelGroups`,
    )
    const surfaceRequestGroups = requireStringArray(
      capabilities.requestGroups,
      `capabilities.surfaces.${surfaceName}.requestGroups`,
    )
    const surfaceSubscriptionGroups = requireStringArray(
      capabilities.subscriptionGroups,
      `capabilities.surfaces.${surfaceName}.subscriptionGroups`,
    )

    for (const groupName of [...pageChannelGroups, ...hostChannelGroups]) {
      assert.equal(groupName in channelGroups, true, `${surfaceName} references unknown channel group ${groupName}`)
      usedChannelGroups.add(groupName)
    }
    for (const groupName of surfaceRequestGroups) {
      assert.equal(groupName in requestGroups, true, `${surfaceName} references unknown request group ${groupName}`)
      usedRequestGroups.add(groupName)
    }
    for (const groupName of surfaceSubscriptionGroups) {
      assert.equal(
        groupName in subscriptionGroups,
        true,
        `${surfaceName} references unknown subscription group ${groupName}`,
      )
      usedSubscriptionGroups.add(groupName)
    }
  }

  assert.deepEqual(
    [...usedChannelGroups].sort(),
    Object.keys(channelGroups).sort(),
    'channelGroups must not drift into unused orphan groups',
  )
  assert.deepEqual(
    [...usedRequestGroups].sort(),
    Object.keys(requestGroups).sort(),
    'request apiPathGroups must not drift into unused orphan groups',
  )
  assert.deepEqual(
    [...usedSubscriptionGroups].sort(),
    Object.keys(subscriptionGroups).sort(),
    'subscription apiPathGroups must not drift into unused orphan groups',
  )
})

test('Corona public registry stays aligned with configured host paths', () => {
  const capabilitiesConfig = requireRecord(
    readJson(radiusCoreCapabilitiesConfigPath),
    'capabilities.json',
  )
  const apiPathGroups = requireRecord(capabilitiesConfig.apiPathGroups, 'capabilities.apiPathGroups')
  const requestGroups = requireRecord(apiPathGroups.request, 'capabilities.apiPathGroups.request')
  const subscriptionGroups = requireRecord(
    apiPathGroups.subscription,
    'capabilities.apiPathGroups.subscription',
  )
  const configuredRequestPaths = new Set(Object.values(requestGroups).flatMap((rawPaths, index) =>
    requireStringArray(rawPaths, `capabilities.apiPathGroups.request[${index}]`)))
  const configuredSubscriptionPaths = new Set(Object.values(subscriptionGroups).flatMap((rawPaths, index) =>
    requireStringArray(rawPaths, `capabilities.apiPathGroups.subscription[${index}]`)))

  const publicRequestPaths = allCoronaRegistryPaths('actions')
  const publicSubscriptionPaths = allCoronaRegistryPaths('subscriptions')
  for (const path of configuredRequestPaths) {
    if (path.startsWith('chat.')) continue
    assert.equal(
      publicRequestPaths.includes(path),
      true,
      `Configured public host path ${path} must be represented in the Corona registry`,
    )
  }
  for (const path of configuredSubscriptionPaths) {
    if (path.startsWith('chat.')) continue
    assert.equal(
      publicSubscriptionPaths.includes(path),
      true,
      `Configured public host subscription ${path} must be represented in the Corona registry`,
    )
  }
  assert.deepEqual(
    allCoronaStateDomains(),
    ['commands', 'profiles', 'projectSettings', 'runtime', 'settings', 'skills', 'tabs', 'windows', 'workspace'],
    'stateful Corona domains should be explicit and reviewed when they change',
  )
})

test('chat and newtab surfaces can enumerate workspace files for @ mentions', () => {
  const capabilitiesConfig = requireRecord(
    readJson(radiusCoreCapabilitiesConfigPath),
    'capabilities.json',
  )
  const surfaces = requireRecord(capabilitiesConfig.surfaces, 'capabilities.surfaces')
  for (const surfaceName of ['chat', 'newtab']) {
    const surface = requireRecord(surfaces[surfaceName], `capabilities.surfaces.${surfaceName}`)
    const requestGroups = requireStringArray(
      surface.requestGroups,
      `capabilities.surfaces.${surfaceName}.requestGroups`,
    )
    assert.ok(requestGroups.includes('fs'), `${surfaceName} must allow fs.list for file mentions`)
  }

  const browserShellShimSource = readSource(resolve(
    sourceRoot,
    'renderer/features/radius-core-surfaces/browser-shell-shim.ts',
  ))
  assert.match(
    browserShellShimSource,
    /listWorkspaceFiles: existingBrowserShell\.listWorkspaceFiles \?\? \(\(request: unknown\) => requestOne\(client, 'fs\.list', request\)\)/,
    'the Radius Core browser-shell shim must route workspace enumeration through fs.list',
  )

  for (const entryPath of [
    'renderer/internal-pages/chat/boot.ts',
    'renderer/internal-pages/newtab/main.tsx',
  ]) {
    const entrySource = readSource(resolve(sourceRoot, entryPath))
    assert.match(
      entrySource,
      /import \{ installRadiusCoreSurfaceBrowserShellShim \} from '@renderer\/features\/radius-core-surfaces\/browser-shell-shim'/,
      `${entryPath} must import the browser-shell shim`,
    )
    assert.match(
      entrySource,
      /installRadiusCoreSurfaceBrowserShellShim\(\)/,
      `${entryPath} must install the browser-shell shim before mounting its composer`,
    )
    const mount = entryPath.endsWith('boot.ts') ? "import('./main')" : 'createRoot(appElement)'
    assert.ok(entrySource.indexOf('installRadiusCoreSurfaceBrowserShellShim()') < entrySource.indexOf(mount),
      `${entryPath} must install the shim before ${mount}`)
  }
})

test('chat terminal settings grant reads and change subscriptions without mutation access', async () => {
  const { isRadiusCoreHostApiPathAllowedForSurface: allowed } = await import('../../src/shared/radius-core-surfaces/capabilities.ts')
  for (const surface of ['chat', 'newtab', 'terminal'] as const) {
    assert.equal(allowed(surface, 'projectSettings.get', 'request'), true)
    assert.equal(allowed(surface, 'projectSettings.onChanged', 'subscription'), true)
  }
  for (const path of ['projectSettings.updateLocal', 'projectSettings.resetLocal', 'projectSettings.openFile']) {
    assert.equal(allowed('chat', path, 'request'), false)
    assert.equal(allowed('newtab', path, 'request'), true)
  }
})
