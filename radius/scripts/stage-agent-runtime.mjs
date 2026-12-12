#!/usr/bin/env node
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { parseArgs } from 'node:util'
import YAML from 'yaml'

const radiusRoot = path.resolve(import.meta.dirname, '..')

function required(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(label + ' must be a non-empty string')
  return value
}

function resolvePackage(parent, specifier) {
  try {
    return createRequire(parent).resolve(specifier)
  } catch (cause) {
    throw new Error('could not resolve ' + specifier + ' from ' + parent, { cause })
  }
}

// Both explicit staging and predev use the same target, package validation and cache inputs.
export function agentRuntimeTask(agentId, {
  manifest = path.join(radiusRoot, 'resources/agent-binaries.yaml'),
  'project-root': root = radiusRoot,
  platform = process.env.npm_config_platform || process.platform,
  arch = process.env.RELEASE_KIT_ARCH || process.env.npm_config_arch || process.arch,
} = {}) {
  if (!['codex', 'claude-code'].includes(agentId)) throw new Error('Expected codex or claude-code')
  const target = platform + '-' + (arch === 'amd64' ? 'x64' : arch === 'aarch64' ? 'arm64' : arch)
  const config = YAML.parse(readFileSync(manifest, 'utf8'))
  if (config?.schemaVersion !== 1) throw new Error('agent binary manifest schemaVersion must be 1')
  const agent = config.agents?.[agentId]
  if (agent?.source !== 'npm') throw new Error('Expected npm source for ' + agentId)
  const layout = agent.platforms?.[target]
  if (!layout || typeof layout !== 'object' || Array.isArray(layout)) {
    throw new Error(agentId + '.platforms.' + target + ' must be an object')
  }
  const codex = agentId === 'codex'
  const packageName = required(agent.package, 'agent.package')
  const version = required(agent.version, 'agent.version')
  const nativePackage = required(layout.package, 'platform.package')
  const project = path.resolve(root, 'package.json')
  // Claude's SDK exports only its entry point. Its platform package carries the pinned version.
  const entry = resolvePackage(project, codex ? packageName + '/package.json' : packageName)
  const nativeManifest = resolvePackage(entry, nativePackage + '/package.json')
  const installed = JSON.parse(readFileSync(codex ? entry : nativeManifest, 'utf8')).version
  if (installed !== version) throw new Error('Manifest pins ' + packageName + '@' + version + ', installed ' + installed)

  // Codex needs its whole vendor tree (including rg). Claude ships a single executable.
  const vendor = codex ? path.join('vendor', required(layout.vendorTriple, 'vendorTriple')) : ''
  const binary = required(layout.binaryPath, 'binaryPath')
  const sourceRoot = path.join(path.dirname(nativeManifest), vendor)
  const source = path.join(sourceRoot, binary)
  const info = statSync(source, { throwIfNoEntry: false })
  if (!info?.isFile() || info.size < 1024) throw new Error('Missing or invalid agent binary at ' + source)
  const slug = codex ? target : required(layout.slug, 'slug')
  if (agent.outputResource !== agentId || !/^[a-z0-9]+-[a-z0-9]+$/.test(slug)) {
    throw new Error('Invalid agent output directory for ' + agentId)
  }
  const output = path.resolve(root, 'resources', agentId, slug)
  const destination = path.join(output, vendor)
  const executablePaths = (layout.chmod ?? []).map(item => path.join(destination, required(item, 'chmod')))
  const staged = path.join(destination, binary)

  return {
    name: agentId + '-runtime',
    inputs: [import.meta.filename, manifest, project, nativeManifest, ...(codex ? [entry] : [])],
    metadataInputs: [codex ? sourceRoot : source],
    outputs: [staged, ...executablePaths],
    run() {
      rmSync(output, { recursive: true, force: true })
      mkdirSync(destination, { recursive: true })
      if (codex) cpSync(sourceRoot, destination, { recursive: true })
      else cpSync(source, staged)
      if (platform !== 'win32') {
        for (const file of executablePaths) if (existsSync(file)) chmodSync(file, 0o755)
      }
      console.log('Staged ' + packageName + ' ' + version + ' for ' + target + ': ' + staged)
    },
  }
}

if (import.meta.main ?? (process.argv[1] === import.meta.filename)) {
  const { values } = parseArgs({
    options: {
      agent: { type: 'string' },
      manifest: { type: 'string' },
      'project-root': { type: 'string' },
      platform: { type: 'string' },
      arch: { type: 'string' },
    },
  })
  agentRuntimeTask(values.agent, values).run()
}
