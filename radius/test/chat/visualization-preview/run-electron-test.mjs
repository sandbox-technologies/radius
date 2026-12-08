import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
const radius = resolve(here, '../../..')
const require = createRequire(resolve(radius, 'package.json'))
const viteRequire = createRequire(require.resolve('vite/package.json'))
const { build } = viteRequire('esbuild')
const output = mkdtempSync(resolve(tmpdir(), 'radius-visualization-electron-'))
for (const [entry, name] of [['electron-runtime.ts', 'runtime.cjs'], ['electron-preload.ts', 'preload.cjs']]) {
  const outfile = resolve(output, name)
  await build({ entryPoints: [resolve(here, entry)], outfile, bundle: true, platform: 'node', format: 'cjs',
    external: ['electron', 'better-sqlite3'], tsconfig: resolve(radius, 'tsconfig.node.json'),
    define: { 'import.meta.url': JSON.stringify(pathToFileURL(outfile).href) } })
}
console.log(`VISUALIZATION_TEST_OUTPUT=${output}`)
const electron = process.env.RADIUS_ELECTRON_EXEC_PATH || require('electron')
const env = { ...process.env, VISUALIZATION_TEST_OUTPUT: output }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_EARLY_REGISTER_SCHEMES
if (process.argv.includes('--extension')) {
  const { build: buildVite } = await import(pathToFileURL(require.resolve('vite')).href)
  const extensionDir = resolve(output, 'extension')
  await buildVite({ configFile: resolve(here, 'vite.config.ts'), base: './', logLevel: 'warn', build: { outDir: extensionDir, emptyOutDir: true } })
  writeFileSync(resolve(extensionDir, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Isolated visualization test', version: '1.0.0' }))
  writeFileSync(resolve(extensionDir, 'reference.json'), JSON.stringify({ marker: '\uE200visualize\uE202' + JSON.stringify({ path: resolve(here, 'fragment.html'), mode: 'wide', title: 'Interactive preview' }) + '\uE201' }))
  env.VISUALIZATION_TEST_EXTENSION = extensionDir
}
const result = spawnSync(electron, [resolve(here, 'electron-test.cjs')], {
  env, stdio: 'inherit', timeout: 60000,
})
process.exit(result.status ?? 1)
