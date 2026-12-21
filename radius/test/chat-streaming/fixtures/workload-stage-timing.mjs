import assert from 'node:assert/strict'
import {performance} from 'node:perf_hooks'

/** Bounded diagnostic-only timing. Never retain evaluated source or payloads. */
export function classifyWorkloadEvaluation(expression) {
  if (expression.includes('postSwitchDraftRead')) return 'post-switch-draft-read'
  if (expression.includes('__browserShellBenchmark.focusTab(')) return 'tab-focus-command'
  if (expression.includes('tabStripStore.getSnapshot().activeTabId===')) return 'tab-selection-confirmation'
  if (expression.includes("browser-shell:spaces:switch")) return 'space-switch-command'
  if (expression.includes('sendInputEvent(')) return 'typing-input-dispatch'
  if (expression.includes('Input.dispatchMouseEvent')) return 'scroll-wheel-dispatch'
  if (expression.includes('debugger') && expression.includes("attach('1.3')")) return 'scroll-debugger-attach'
  if (expression.includes('debugger.detach()')) return 'scroll-debugger-detach'
  if (expression.includes('installTranscriptWheelProbe')) return 'scroll-observer-install'
  if (expression.includes('__heavyStopScrollProbe')) return 'scroll-observer-export'
  if (expression.includes('transcriptWheelResponse')) return 'scroll-response-poll'
  if (expression.includes('readCombinedLifecycleHosts') || expression.includes('getBrowserResourceBudget')) return 'native-lifecycle-observation'
  if (expression.includes('__heavyRuntime.state()')) return 'replay-state-read'
  if (expression.includes('contenteditable') && expression.includes('textContent')) return 'draft-dom-read'
  if (expression.includes('range.selectNodeContents')) return 'selection-setup'
  if (expression.includes('readLoopbackMedia')) return 'media-observation'
  if (expression.includes('document.querySelector') && expression.includes('#document')) return 'document-read'
  return 'other-evaluation'
}

// A single inspector request and the same DOM check as the uninstrumented
// path. Local monotonic intervals are nested, never additive. Wall stamps
// from the two guest processes are hints, not one-way latency measurements.
export async function readPostSwitchDraft(main, pageId, iteration, samples) {
  assert(Number.isSafeInteger(pageId) && pageId > 0)
  assert(Number.isSafeInteger(iteration) && iteration >= 0 && iteration < 421)
  const script = `(function postSwitchDraftRead(){
    const entered=Date.now(),start=performance.now()
    const text=document.querySelector('[contenteditable="true"]')?.textContent
    return {text,domMs:performance.now()-start,entered,leaving:Date.now(),visibility:document.visibilityState}
  })()`
  const start = performance.now()
  const response = await main(`const target=e.webContents.fromId(${pageId});
    const sent=Date.now(),start=performance.now();
    const reading=await target.executeJavaScript(${JSON.stringify(script)});
    return {reading,mainMs:performance.now()-start,sent,received:Date.now()};`)
  const totalMs = performance.now() - start
  const { reading, mainMs, sent, received } = response
  const { text, domMs, entered, leaving, visibility } = reading
  assert([mainMs,domMs].every(n => Number.isFinite(n) && n >= 0))
  assert([sent,entered,leaving,received].every(Number.isSafeInteger))
  const ordered = sent <= entered && entered <= leaving && leaving <= received
  samples.push({iteration, totalMs, mainMs, domMs, ordered,
    visible: visibility === 'visible',
    wallToEntryMs: ordered ? entered - sent : null,
    wallAfterReadMs: ordered ? received - leaving : null})
  return text
}

export function workloadTimingPhase(steps = []) {
  const names = new Set(steps.map(step => step.name))
  if (names.has('journal-output-ui-and-drafts-verified')) return 'cleanup'
  if (names.has('typing-switching-and-scroll-completed-during-streams')) return 'verification'
  if ([...names].some(name => /^\d+-streams-running$/.test(name) || name === 'eight-streams-running')) return 'streaming'
  return 'setup'
}

export function createWorkloadStageTiming({now=()=>performance.now(),limitPerBucket=8192,phase}={}) {
  assert(Number.isSafeInteger(limitPerBucket)&&limitPerBucket>0)
  const buckets=new Map()
  const record=(name,elapsedMs,failed=false)=>{
    assert(Number.isFinite(elapsedMs)&&elapsedMs>=0)
    let bucket=buckets.get(name)
    if(!bucket){bucket={count:0,failed:0,sumMs:0,maxMs:0,samplesMs:[],omitted:0};buckets.set(name,bucket)}
    bucket.count++;bucket.failed+=Number(failed);bucket.sumMs+=elapsedMs;bucket.maxMs=Math.max(bucket.maxMs,elapsedMs)
    if(bucket.samplesMs.length<limitPerBucket)bucket.samplesMs.push(elapsedMs);else bucket.omitted++
  }
  const label=name=>{
    if(!phase)return name
    const value=phase();assert(['setup','streaming','verification','cleanup'].includes(value),'Unknown workload phase')
    return value+'.'+name
  }
  const sync=(name,action)=>{name=label(name);const start=now();let failed=true;try{const value=action();failed=false;return value}finally{record(name,now()-start,failed)}}
  const async=(name,action)=>{name=label(name);const start=now();return Promise.resolve().then(action).then(
    value=>{record(name,now()-start);return value},error=>{record(name,now()-start,true);throw error})}
  const evaluate=original=>(expression,...args)=>async(classifyWorkloadEvaluation(expression),()=>original(expression,...args))
  const snapshot=()=>({scope:'Diagnostic-only guest wall-clock stage durations. No source/payload retention, renderer execution policy changes or performance acceptance. Inspector times include dispatch, scheduling and reply. Samples are prefix-bounded; aggregates include omitted samples.',
    limitPerBucket,buckets:Object.fromEntries([...buckets].map(([name,b])=>[name,{...b,samplesMs:[...b.samplesMs]}]))})
  return {sync,async,evaluate,snapshot}
}
