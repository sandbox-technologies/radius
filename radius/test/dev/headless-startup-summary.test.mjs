import assert from 'node:assert/strict'
import test from 'node:test'
import { summarizeHeadlessStartup } from '../../scripts/lib/headless-startup-summary.mjs'

const sample=(pair,variant,value)=>({pair,variant,firstCapturedFrameMs:value,nativeInputAcceptedMs:value,activeContentReadyMs:value})
const values=[sample(0,'baseline',100),sample(1,'candidate',180),sample(1,'baseline',200),sample(0,'candidate',80)]
test('startup summary pairs by identity and uses interpolated even-sample quantiles',()=>{
  const summary=summarizeHeadlessStartup(values).firstCapturedFrameMs
  assert.deepEqual(summary.baseline,{mean:150,median:150,p90:190})
  assert.deepEqual(summary.candidate,{mean:130,median:130,p90:170})
  assert.equal(summary.pairedMeanDeltaMs,-20)
  assert.deepEqual(summary.pairedBootstrap95PercentDeltaMs,[-20,-20])
  assert.deepEqual(summarizeHeadlessStartup(values),summarizeHeadlessStartup([...values].reverse()))
})
test('startup summary rejects incomplete, duplicate, and invalid samples instead of discarding them',()=>{
  assert.throws(()=>summarizeHeadlessStartup(values.slice(0,-1)),/Incomplete pair/)
  assert.throws(()=>summarizeHeadlessStartup([...values,values[0]]),/Duplicate/)
  assert.throws(()=>summarizeHeadlessStartup([...values,sample(2,'baseline',NaN)]))
})
