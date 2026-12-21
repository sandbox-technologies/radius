import test from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {verifyChatTab, inspectVerificationTranscript, firstAxisActivity, packagedChatAxisConfig, verifyPackagedJournal} from './fixtures/packaged-heavy-chat-probe.mjs'

test('a slow complete journal receipt passes integrity independently of the performance target', async () => {
  for (const duration of [9999, 10000, 36870]) {
    const result = {}
    const replay = { turns: [{ conversationId: 'one', events: 54848, sha256: 'actual' }] }
    let clock = 0, calls = 0
    const evaluate = async (expression: string, timeoutMs: number) => {
      assert.equal(timeoutMs, 120000)
      return runInNewContext(expression, {
        performance: { now: () => clock },
        __heavyRuntime: { verify() { calls++; clock += duration; return replay } },
      })
    }
    assert.equal(await verifyPackagedJournal(evaluate, result, () => clock), replay)
    assert.equal(calls, 1)
    assert.deepEqual(result, { journalVerification: {
      timeoutMs: 120000, targetMs: 10000, verifyMs: duration, roundTripMs: duration, underTarget: duration < 10000,
    } })
  }
})

test('journal deadline and integrity errors propagate without retry or a successful measurement', async () => {
  for (const message of ['Inspector timeout', 'Sequence loss', 'Persisted output differs']) {
    const result = {}
    let calls = 0
    const failure = new Error(message)
    await assert.rejects(verifyPackagedJournal(async () => {
      calls++
      throw failure
    }, result, () => calls * 120000), (error: unknown) => error === failure)
    assert.equal(calls, 1)
    assert.deepEqual(result, { journalVerification: {
      timeoutMs: 120000, targetMs: 10000, verifyMs: null, roundTripMs: 120000, underTarget: null,
    } })
  }
})

test('5 Hz waits through tick zero without changing producer or interaction limits', async () => {
  const config=packagedChatAxisConfig('rate-5')
  const until=async(label: string,read: () => Promise<unknown>,limit: number)=>{
    assert.equal(limit,5000)
    for(let i=0;i<5;i++){const result=await read();if(result)return result}
    throw Error(label)
  }
  let reads=0
  const sample=await firstAxisActivity(config,async()=>({active:4,tick:reads++<4?0:1}),until)
  assert.equal(sample.tick,1)
  assert.equal(reads,5)
  assert.equal(config.durationSeconds,60)
  assert.equal(config.interactionCount,16)
  for(const state of [{active:3,tick:0},{active:4,tick:1,finishedAt:60}])
    await assert.rejects(firstAxisActivity(config,async()=>state,until),/every configured stream/)
  await assert.rejects(firstAxisActivity(config,async()=>({active:4,tick:0}),until),/first axis stream update/)
})

for(const expected of ['History 124:', 'H4Tick1199End']) {
  test('verify the correct target, preserving failure context for ' + expected, async () => {
    const tab = {tabId: 45, pageId: 307, conversationId:'heavy-fixture-4', draft:'local draft'}
    const result: {restoredDrafts: unknown[]; pendingVerification?: unknown} = {restoredDrafts:[]}
    let body = 'History 123: H3Tick1199End'
    const scroller={scrollTop:0,scrollHeight:1234}
    const page=async (id: number,code: string)=>{
      assert.equal(id,307)
      return runInNewContext(code,{document:{body:{textContent:body},querySelector:(selector: string)=>selector.includes('contenteditable')?{textContent:tab.draft}:scroller}})
    }
    const host=async (code: string)=>assert.equal(code,'window.__browserShellBenchmark.focusTab(45,{settleMs:0})')
    const until=async(label: string,predicate: () => Promise<boolean>)=>{if(!await predicate())throw Error(label)}
    const verify=()=>verifyChatTab({tab,expected,host,page,until,result})
    await assert.rejects(verify(),expected.startsWith('History')?/inactive conversation/:/final assistant/)
    assert.equal(scroller.scrollTop,1234)
    assert.deepEqual(result.pendingVerification,{tabId:45,pageId:307,conversationId:tab.conversationId,expected,phase:'output'})
    assert.equal(result.restoredDrafts.length,0)
    body=expected
    await verify()
    assert.equal(result.pendingVerification,undefined)
    assert.deepEqual(result.restoredDrafts,[{conversationId:tab.conversationId,chars:11}])
  })
}
test('diagnostic reports bounded numeric markers without copying the transcript',()=>{
  const s={scrollTop:52,scrollHeight:100,clientHeight:40,querySelectorAll:()=>[{},{}],
    textContent:'private text Question 42 Loading earlier response…'+Array.from({length:23},(_,i)=>'History '+i+':').join(' ')}
  const read=(node: unknown)=>structuredClone(runInNewContext('('+inspectVerificationTranscript.toString()+')()',{
    document:{visibilityState:'visible',querySelector:()=>node}}))
  assert.deepEqual(read(null),{visibility:'visible',scroll:null})
  const result=read(s)
  assert.equal(result.scroll.bottomGap,8)
  assert.deepEqual(result.questions,[42])
  assert.deepEqual(result.responses,Array.from({length:12},(_,i)=>11+i))
  assert.equal(result.mountedRows,2)
  assert.equal(result.pendingReplies,1)
  assert(!JSON.stringify(result).includes('private'))
})
