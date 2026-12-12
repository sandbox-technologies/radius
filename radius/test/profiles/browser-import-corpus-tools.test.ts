import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { fixturePath, hashTree, scratch, verifyCorpus } from './fixtures/import-corpus'
import { makeYabArc, makeYabChromium, makeYabDia, makeYabFirefox, makeYabSafari } from './fixtures/yab-import-generator'

test('fixture paths cannot escape the explicit synthetic root', t => {
  const root = scratch(t)
  assert.equal(fixturePath(root, 'Default/Bookmarks'), join(root, 'Default/Bookmarks'))
  for (const path of ['..', '../elsewhere', '/outside', '.']) assert.throws(() => fixturePath(root, path), /escaped synthetic root/)
})

test('Yab generation is deterministic across fresh directories', t => {
  const roots = [scratch(t), scratch(t)]
  for (const root of roots) {
    makeYabArc(root); makeYabChromium(root, 'Chrome'); makeYabChromium(root, 'Brave')
    makeYabFirefox(root); makeYabSafari(root); makeYabDia(root)
  }
  assert.deepEqual(hashTree(roots[0]), hashTree(roots[1]))
})

test('fixture materializer creates inspectable inputs and refuses an existing destination without writes', t => {
  const root = scratch(t), output = join(root, 'output')
  const radius = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
  const run = () => spawnSync(process.execPath, ['--import', 'tsx', join(radius, 'test/profiles/fixtures/materialize-browser-import-fixtures.ts'), '--out', output], {
    cwd: radius, encoding: 'utf8', timeout: 30_000,
    env: { ...process.env, TSX_TSCONFIG_PATH: join(radius, 'tsconfig.test.json') },
  })
  const first = run()
  assert.equal(first.status, 0, first.stderr)
  const report = JSON.parse(first.stdout)
  assert.equal(report.syntheticOnly, true)
  assert.equal(report.paths.yabArcCustomProfile, join(output, 'yab/arc-custom/Arc/User Data/Profile 1'))
  assert.equal(JSON.parse(readFileSync(join(output, 'fixture-inputs.json'), 'utf8')).syntheticOnly, true)
  assert.equal(readFileSync(join(report.paths.ardiaHome, 'Library/Application Support/Google/Chrome/Default/Sessions/Session_13432694400000000')).subarray(0, 4).toString(), 'SNSS')
  const before = hashTree(output)
  assert.notEqual(run().status, 0)
  assert.deepEqual(hashTree(output), before)
  verifyCorpus()
})

test('fixture materializer never overwrites an existing non-fixture directory', t => {
  const root = scratch(t), output = join(root, 'existing')
  mkdirSync(output); writeFileSync(join(output, 'keep.txt'), 'user-owned sentinel')
  const radius = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
  const result = spawnSync(process.execPath, ['--import', 'tsx', join(radius, 'test/profiles/fixtures/materialize-browser-import-fixtures.ts'), '--out', output], {
    cwd: radius, encoding: 'utf8', timeout: 30_000,
  })
  assert.notEqual(result.status, 0)
  assert.equal(readFileSync(join(output, 'keep.txt'), 'utf8'), 'user-owned sentinel')
  assert.equal(Object.keys(hashTree(output)).length, 1)
})
