import test from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import process from 'node:process'
import { setTimeout, clearTimeout } from 'node:timers'

test(process.env.RAMPART_LOADING_PROBE ? 'document-start streaming and frame probe' : process.env.RAMPART_LIVE_SITES ? 'real Rampart on live websites on a virtual display' : 'real Rampart preview, lifecycle regressions, and model integrity on native tabs', { timeout: 240000 }, async context => {
  const root = resolve(import.meta.dirname, '../..')
  const require = createRequire(join(root, 'package.json'))
  // Native coverage is mandatory when this suite is invoked. The default is
  // the exact Electron package installed for this checkout, never a global lane.
  const executable = process.env.RADIUS_ELECTRON_EXEC_PATH || require('electron')
  const metadata = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const { build } = require(require.resolve('esbuild', { paths: [require.resolve('tsx')] }))
  const dir = await mkdtemp(join(tmpdir(), 'radius-rampart-runtime-'))
  let modelDirectory = join(root, 'resources/rampart')
  let workerPath = process.env.RAMPART_TEST_WORKER_PATH || join(dir, 'model.cjs')
  if (process.env.RAMPART_PACKAGED_RESOURCES) {
    // Move the artifact out of the workspace's module search path. Missing
    // packaged dependencies must fail, not resolve from radius/node_modules.
    const packaged = join(dir, 'packaged')
    await Promise.all(['app.asar', 'app.asar.unpacked', 'rampart'].map(name => cp(
      join(resolve(process.env.RAMPART_PACKAGED_RESOURCES), name), join(packaged, name),
      { recursive: true, mode: constants.COPYFILE_FICLONE },
    )))
    workerPath = join(packaged, 'app.asar/out/main/rampart-model-worker.js')
    modelDirectory = join(packaged, 'rampart')
  } else {
    await symlink(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir')
    await build({ entryPoints: [join(root, 'src/main/features/rampart/model-worker.ts')], bundle: true,
      platform: 'node', format: 'cjs', packages: 'external', outfile: join(dir, 'model.cjs') })
  }
  await build({ stdin: { resolveDir: root, contents: `export { RampartPreviewService } from './src/main/features/rampart/preview-service'; export { RampartModelService } from './src/main/features/rampart/model-service'; export { RADIUS_INVISIBLE_INK_REVEAL_MS } from './src/shared/ui-motion';` },
    bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: join(dir, 'controller.cjs') })
  if (process.env.RAMPART_LOADING_PROBE) await build({ entryPoints: [join(import.meta.dirname, 'fixtures/loading-preload.ts')],
    bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: join(dir, 'loading-preload.cjs') })
  if (process.env.RAMPART_COMPARE_PROVIDERS) await build({ entryPoints: [join(root, 'src/main/features/rampart/model-worker.ts')],
    bundle: true, platform: 'node', format: 'cjs', packages: 'external', define: { 'process.platform': '"darwin"', 'process.arch': '"x64"' }, outfile: join(dir, 'wasm-model.cjs') })
  const env = { ...process.env, RAMPART_TEST_DIR: dir, RAMPART_MODEL_DIR: modelDirectory, RAMPART_TEST_WORKER_PATH: workerPath,
    ELECTRON_EARLY_REGISTER_SCHEMES: JSON.stringify([{ scheme: 'radius', privileges: { standard: true, secure: true } }]) }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_PATH
  const child = spawn(resolve(executable), [join(import.meta.dirname, process.env.RAMPART_LOADING_PROBE ? 'fixtures/loading-electron.cjs' : process.env.RAMPART_LIVE_SITES ? 'fixtures/live-sites-electron.cjs' : 'fixtures/preview-electron.cjs'), '--use-mock-keychain', '--disable-background-networking'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  // Includes repeated cold model starts on ReleaseKit's translated x64 runner.
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 210000)
  let code
  try { code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) }) }
  finally { clearTimeout(timer) }
  await writeFile(join(dir, 'runtime.log'), output)
  context.diagnostic(`Runtime evidence: ${dir}`)
  if (timedOut) {
    const stage = await readFile(join(dir, 'stage.json'), 'utf8').catch(() => 'no stage receipt')
    assert.fail(`Rampart runtime exceeded 210000 ms. Last stage: ${stage}\n${output.slice(-3000)}`)
  }
  const report = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8').catch(() => { throw Error(output.slice(-3000)) }))
  assert.equal(code, 0, JSON.stringify(report))
  assert.equal(report.passed, true, JSON.stringify(report))
  assert.equal(report.electron, metadata.devDependencies.electron.split('@').at(-1))
  if (process.env.RAMPART_EXPECTED_ARCH) assert.equal(report.arch, process.env.RAMPART_EXPECTED_ARCH)
})
