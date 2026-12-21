import process from 'node:process'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('managed browser restores both visible native split panes across processes', {
  skip: process.platform !== 'darwin' || !process.env.RADIUS_ELECTRON_EXEC_PATH || !process.env.CODEX_VIRTUAL_DISPLAY_ID,
}, async t => {
  const require = createRequire(import.meta.url)
  const esbuild = createRequire(require.resolve('vite/package.json'))('esbuild')
  const dir = await mkdtemp(join(tmpdir(), 'managed-browser-'))
  t.diagnostic(dir)
  const outfile = join(dir, 'browser.cjs')
  await esbuild.build({ entryPoints: [join(import.meta.dirname, 'fixtures/managed-browser.ts')],
    bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile })
  for (const phase of ['save', 'restore']) {
    const env = { ...process.env, BROWSER_TEST_PHASE: phase }
    delete env.ELECTRON_RUN_AS_NODE
    execFileSync(env.RADIUS_ELECTRON_EXEC_PATH, ['--user-data-dir=' + dir, '--use-mock-keychain', outfile],
      { env, timeout: 30000, stdio: 'inherit' })
  }
})
