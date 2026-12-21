// Radius vendors the Swift SDK so a public checkout works without access to
// the fork. Run after an SDK update: node verify-electron-sdk.mjs <fork-root>
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.argv[2]
assert(root, 'Expected the path to a local Electron checkout')
for (const [sdk, local] of [['ElectronBrowser', 'RadiusBrowserBridge'], ['CElectronNativeBrowser', 'CElectronNativeBrowser']]) {
  const source = join(root, 'npm/electron-browser/Sources', sdk)
  const copy = join(import.meta.dirname, 'Sources', local)
  const files = dir => readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(swift|c|h)$/.test(entry.name))
    .map(entry => join(entry.parentPath, entry.name).slice(dir.length + 1)).sort()
  assert.deepEqual(files(source), files(copy), 'SDK file list: ' + sdk)
  for (const file of files(source)) {
    assert(readFileSync(join(source, file)).equals(readFileSync(join(copy, file))), 'SDK drift: ' + file)
  }
}
