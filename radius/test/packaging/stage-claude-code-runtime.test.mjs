import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const radiusRoot = path.resolve(testDir, '../..')
const scriptPath = path.join(radiusRoot, 'scripts', 'stage-agent-runtime.mjs')
const manifestPath = path.join(radiusRoot, 'resources', 'agent-binaries.yaml')
const claudeCodeVersion = '0.3.330'

// Source-only CI can check the manifest without the native SDK installed.
function claudeAgentSdkInstalled() {
  try {
    // Bare specifier, matching the staging script: the SDK restricts
    // `exports`, so subpaths like package.json do not resolve.
    createRequire(path.join(radiusRoot, 'package.json')).resolve('@anthropic-ai/claude-agent-sdk')
    return true
  } catch {
    return false
  }
}

test('agent binary manifest pins Claude Code consistently with package.json', () => {
  const manifest = YAML.parse(readFileSync(manifestPath, 'utf8'))
  const claudeCode = manifest.agents['claude-code']
  const packageJson = JSON.parse(readFileSync(path.join(radiusRoot, 'package.json'), 'utf8'))

  assert.equal(claudeCode.package, '@anthropic-ai/claude-agent-sdk')
  assert.equal(claudeCode.version, claudeCodeVersion)
  assert.equal(claudeCode.outputResource, 'claude-code')
  assert.equal(
    packageJson.dependencies[claudeCode.package] ?? packageJson.devDependencies[claudeCode.package],
    claudeCodeVersion,
  )
  assert.match(packageJson.scripts.predev, /prepare-dev-runtime\.mjs/)
  assert.ok(packageJson.scripts['stage:claude-code-runtime'].endsWith('stage-agent-runtime.mjs --agent claude-code'))
  assert.doesNotMatch(packageJson.scripts.build, /pnpm stage:claude-code-runtime/)

  for (const [target, platform] of Object.entries(claudeCode.platforms)) {
    assert.equal(platform.package, `@anthropic-ai/claude-agent-sdk-${target}`)
    assert.equal(platform.slug, target)
    assert.match(platform.binaryPath, /^claude(\.exe)?$/)
  }
})

test('electron-builder ships the signed on-demand runtime manifest instead of Claude Code', () => {
  const builder = readFileSync(path.join(radiusRoot, 'electron-builder.yml'), 'utf8')
  assert.match(builder, /from:\s*resources\/agent-binaries\.yaml/)
  assert.match(builder, /to:\s*agent-runtimes\/manifest\.yaml/)
  assert.doesNotMatch(builder, /from:\s*resources\/claude-code/)
})

test('stages the pinned native Claude Code binary for the host architecture', {
  skip: claudeAgentSdkInstalled() ? false : 'requires an installed radius workspace (zero-install CI runs source contracts only)',
}, () => {
  const output = execFileSync(process.execPath, [scriptPath, '--agent', 'claude-code'], { encoding: 'utf8' })
  assert.ok(output.includes(`Staged @anthropic-ai/claude-agent-sdk ${claudeCodeVersion} for`))

  const target = `${process.platform}-${process.arch}`
  const binaryName = process.platform === 'win32' ? 'claude.exe' : 'claude'
  const stagedBinary = path.join(radiusRoot, 'resources', 'claude-code', target, binaryName)
  const stat = statSync(stagedBinary)
  assert.ok(stat.isFile())
  assert.ok(stat.size > 1024)
  if (process.platform !== 'win32') {
    assert.notEqual(stat.mode & 0o111, 0)
  }

  const versionOutput = execFileSync(stagedBinary, ['--version'], { encoding: 'utf8' })
  assert.match(versionOutput, /2\.1\.330/)
})
