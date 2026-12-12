import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'

const read = (file) => readFileSync(file, 'utf8')
const { packageManager } = JSON.parse(read('package.json'))
const pnpmPath = process.env.npm_execpath
assert.ok(pnpmPath, 'Run this check with pnpm check:dependencies')
const version = execFileSync(process.execPath, [pnpmPath, '--version'], { encoding: 'utf8' }).trim()
assert.equal(`pnpm@${version}`, packageManager, 'Run the pnpm version pinned in package.json')
const release = parse(read('radius/.release-kit/config.yml'))
assert.equal(JSON.parse(read('radius/package.json')).packageManager, packageManager, 'App pnpm pin differs from root')
assert.equal(`pnpm@${release.runtime.pnpm}`, packageManager, 'ReleaseKit pnpm pin differs from root')

const original = read('pnpm-lock.yaml')
const lock = parse(original)
const builderPackages = new Set([
  'electron-builder', 'electron-builder-squirrel-windows', 'dmg-builder',
  'app-builder-lib', 'builder-util', 'electron-publish',
])
for (const key of Object.keys(lock.packages)) {
  const separator = key.lastIndexOf('@')
  const name = key.slice(0, separator)
  const version = key.slice(separator + 1)
  if (name.startsWith('@tiptap/')) {
    assert.equal(version, lock.catalogs.default['@tiptap/core'].version, `Mismatched Tiptap release: ${key}`)
  } else if (builderPackages.has(name)) {
    assert.equal(version, lock.catalogs.default['electron-builder'].version, `Mismatched Electron Builder release: ${key}`)
  } else if (name === 'react' || name === 'react-dom') {
    assert.equal(version, lock.importers.radius.devDependencies.react.version, `Mismatched React release: ${key}`)
  }
}

// Re-run the updater against the already locked ws version. A frozen install
// alone skips peer resolution. Keep this probe away from the user's checkout.
const scratch = mkdtempSync(join(tmpdir(), 'radius-dependencies-'))
try {
  for (const path of globSync([
    '.npmrc', 'package.json', 'radius/package.json', 'packages/*/package.json',
    'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'patches',
  ])) {
    cpSync(path, join(scratch, path), { recursive: true })
  }
  const pnpm = (...args) => execFileSync(process.execPath, [
    pnpmPath, ...args, '--lockfile-only', '--ignore-scripts', '--prefer-offline',
  ], {
    cwd: scratch,
    stdio: 'inherit',
  })
  pnpm('update', `ws@${lock.importers.radius.dependencies.ws.version}`, '--no-save', '-r')
  // update only warns about peers. Force install to resolve them again and fail.
  pnpm('install', '--no-frozen-lockfile', '--resolution-only', '--strict-peer-dependencies')
  if (read(join(scratch, 'pnpm-lock.yaml')) !== original) {
    spawnSync('git', ['diff', '--no-index', '--', 'pnpm-lock.yaml', join(scratch, 'pnpm-lock.yaml')], { stdio: 'inherit' })
    throw new Error('A same-version update changed pnpm-lock.yaml')
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
