import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { resolveElectronExecPath } from '../../scripts/resolve-electron-exec-path.cjs'

const radiusRoot = path.resolve(import.meta.dirname, '../..')
const requireVite = createRequire(createRequire(import.meta.url).resolve('vite/package.json'))
const directory = mkdtempSync(path.join(tmpdir(), 'radius-worktree-native-runner-'))
try {
  const executable = realpathSync(resolveElectronExecPath())
  const entry = path.join(directory, 'main.cjs')
  requireVite('esbuild').buildSync({
    absWorkingDir: radiusRoot,
    entryPoints: ['test/worktrees/worktree-tabs.native-e2e.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    tsconfig: 'tsconfig.node.json',
    outfile: entry,
  })
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  console.log(`Testing worktree deletion with ${executable}`)
  const result = spawnSync(executable, [entry], { env, stdio: 'inherit', timeout: 60_000 })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} finally {
  rmSync(directory, { recursive: true, force: true })
}
