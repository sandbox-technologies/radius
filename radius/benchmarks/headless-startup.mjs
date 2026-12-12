#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { cpus, platform, arch } from 'node:os'
import { summarizeHeadlessStartup } from './headless-startup-summary.mjs'

if (process.argv[2] === '--summarize') {
  const path = resolve(process.argv[3])
  const report = JSON.parse(await readFile(path, 'utf8'))
  assert(report.passed && report.samples.length === report.pairs * 2, 'Comparison must have completed successfully')
  report.summary = summarizeHeadlessStartup(report.samples)
  await writeFile(path, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report.summary, null, 2))
  process.exit(0)
}

// Local diagnostic only: fresh profiles, warm OS caches, Inspector attached.
// Recorder startup is included in first-captured-frame, not inferred first paint.
const [baselineArg, candidateArg, outputArg, countArg = '10'] = process.argv.slice(2)
assert(baselineArg && candidateArg && outputArg, 'Usage: node benchmarks/headless-startup.mjs baseline-app candidate-app output-directory [pairs=10]')
const roots = { baseline: resolve(baselineArg), candidate: resolve(candidateArg) }
const output = resolve(outputArg), pairs = Number(countArg)
assert(Number.isInteger(pairs) && pairs >= 2 && pairs <= 30, 'Pair count must be 2..30')
for (const key of ['CODEX_VIRTUAL_DISPLAY_ID', 'RADIUS_ELECTRON_EXEC_PATH', 'RADIUS_NODE_HEADERS', 'RADIUS_DISPLAY_RUNNER', 'RADIUS_ELECTRON_BUILD_RECEIPT']) {
  assert(process.env[key], `${key} is required`)
}
const receiptText = await readFile(process.env.RADIUS_ELECTRON_BUILD_RECEIPT, 'utf8')
const receipt = JSON.parse(receiptText)
assert.equal(await realpath(receipt.binary.path), await realpath(process.env.RADIUS_ELECTRON_EXEC_PATH))
const source = join(receipt.worktreeRoot, 'src/electron')
assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding:'utf8' }).trim(), receipt.source.fullCommit)
assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: source, encoding:'utf8' }).trim(), '')
await mkdir(output, { recursive:true })
const sha = async file => createHash('sha256').update(await readFile(file)).digest('hex')
const hashes = Object.fromEntries(await Promise.all(Object.entries(roots).map(async ([name, root]) => [name, await sha(join(root,'out/main/main.js'))])))
assert.notEqual(hashes.baseline, hashes.candidate)
const report = { kind:'local-headless-startup-diagnostic', roots, hashes, receipt, pairs,
  conditions:{platform:platform(),arch:arch(),cpu:cpus()[0].model,display:process.env.CODEX_VIRTUAL_DISPLAY_ID,
    refreshHz:Number(process.env.CODEX_VIRTUAL_DISPLAY_REFRESH_HZ), freshProfilePerLaunch:true,
    osCache:'warm, not purged',hostDocument:'held indefinitely',inspector:true,
    contentMetric:'later of the first captured green page frame and accepted native page input; load event alone is insufficient',
    frameMetric:'first ScreenCaptureKit complete-frame callback after recorder attachment; includes recorder setup, not true first paint'},
  warmups:[], samples:[], summary:null, passed:false }
const save = () => writeFile(join(output,'result.json'), JSON.stringify(report,null,2))
await save()
async function sample(variant, label) {
  const child = spawn(process.execPath, ['--test', resolve(import.meta.dirname,'../test/native-shell/headless-radius-electron.test.mjs')], {
    env:{...process.env,RADIUS_HEADLESS_STARTUP_BENCHMARK:'1',RADIUS_HEADLESS_APP_ROOT:roots[variant]}, stdio:['ignore','pipe','pipe'],
  })
  let log = ''
  child.stdout.on('data', chunk => {log+=chunk})
  child.stderr.on('data', chunk => {log+=chunk})
  const timer = setTimeout(() => child.kill('SIGKILL'), 100000)
  let code
  try {code=await new Promise((done,fail)=>{child.once('exit',done);child.once('error',fail)})}
  finally {clearTimeout(timer);await writeFile(join(output,`${label}-${variant}.log`),log)}
  assert.equal(code,0,log)
  const evidence = log.match(/Evidence: ([^\n\r]+)/)?.[1]
  assert(evidence, 'Sample did not publish evidence')
  const result = JSON.parse(await readFile(join(evidence,'result.json'),'utf8'))
  assert(result.passed && result.benchmarkOnly && result.hostHeld)
  assert.equal(result.mainSha256,hashes[variant])
  for(const key of ['firstCapturedFrameMs','nativeInputAcceptedMs','activeContentReadyMs'])assert(Number.isFinite(result.startup[key])&&result.startup[key]>0)
  console.log(JSON.stringify({label,variant,...result.startup}))
  return {variant,evidence,...result.startup}
}
// Predetermined warmups, retained but excluded. Alternating AB/BA controls order.
for(const variant of ['baseline','candidate']) {report.warmups.push(await sample(variant,'warmup'));await save()}
for(let pair=0;pair<pairs;pair++) {
  for(const variant of pair%2 ? ['candidate','baseline'] : ['baseline','candidate']) {
    report.samples.push({pair,...await sample(variant,`pair-${pair}`)});await save()
  }
}
report.summary=summarizeHeadlessStartup(report.samples)
assert.equal(await readFile(process.env.RADIUS_ELECTRON_BUILD_RECEIPT,'utf8'),receiptText,'Native receipt changed during comparison')
for(const [name,root] of Object.entries(roots))assert.equal(await sha(join(root,'out/main/main.js')),hashes[name])
report.passed=true
await save()
console.log(JSON.stringify({output,summary:report.summary},null,2))
