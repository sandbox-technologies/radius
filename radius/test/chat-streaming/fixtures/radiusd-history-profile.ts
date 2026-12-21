// Host microbenchmark. SQLite in memory; timings exclude socket, renderer and disk.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { ensureAgentChatSchema, openAgentChatDatabase } from '../../../src/main/lib/chat/chat-sqlite.ts'
import { ConversationService, type Subscription } from '../../../src/main/radiusd/conversation-service.ts'
import { decodeConversation } from '../../../src/shared/chat/conversation.ts'

import { conversationCommitted, observeConversationCommits } from '../../../src/main/lib/chat/conversation-changes.ts'

const active = new Set<string>()
const sub = (conversationId: string): Subscription => ({ conversationId, limit: 8, revisions: new Map() })
function median(values: number[]) {
  return +values.sort((a,b)=>a-b)[Math.floor(values.length/2)].toFixed(3)
}

function history(size: number) {
  const db = openAgentChatDatabase({ dbPath: ':memory:' })
  ensureAgentChatSchema(db)
  const turn = db.prepare("INSERT INTO turns(id,conversation_id,request_id,model,status,active_turn_index,created_at) VALUES (?,'chat',?,'model','completed',?,?)")
  const event = db.prepare('INSERT INTO events VALUES (?,?,?,?,?,?)')
  const text = 'x'.repeat(size)
  let inputBytes = 0
  for (let i=0;i<8;i++) {
    const id = 'turn'+i
    turn.run(id,id,i,i)
    let seq=0
    function append(kind:string, payload:object={}) {
      const eventId=id+':'+ ++seq
      const json=JSON.stringify({protocol:'radius.agent.event',version:1,eventId,conversationId:'chat',turnId:id,runId:id,seq,kind,createdAt:seq,source:'pi',payload})
      inputBytes+=Buffer.byteLength(json)
      event.run(id,seq,eventId,kind,seq,json)
    }
    append('turn.started',{userMessage:{id:'u'+i,role:'user',parts:[{type:'text',text:'Question '+i}]}})
    const tool={toolId:'shell',toolName:'Bash'}
    append('tool.started',tool)
    for(let n=0;n<64;n++) append('tool.output.delta',{...tool,text})
    append('tool.completed',{...tool,result:{success:true,output:'done'}})
    append('message.completed',{itemId:'answer',text:'Answer '+i})
    append('turn.completed')
  }
  const cold:number[]=[],warm:number[]=[],attach:number[]=[]
  let digest='',frameBytes=0,warmed=0
  for(let n=0;n<12;n++) {
    const service=new ConversationService(db)
    const page=sub('chat')
    let start=performance.now()
    if(n%2){
      const pending=sub('chat')
      service.prewarm(pending,active)
      warmed=pending.warmed!.size
      if(n>1) warm.push(performance.now()-start)
      start=performance.now()
    }
    const frame=service.read(page,active)!
    if(n>1) (n%2?attach:cold).push(performance.now()-start)
    const encoded=JSON.stringify(frame)
    frameBytes=Buffer.byteLength(encoded)
    const hash=createHash('sha256').update(encoded).digest('hex')
    if(digest) assert.equal(hash,digest)
    digest=hash
    const turns=decodeConversation(frame).changed
    assert.equal(turns.length,8)
    turns.forEach((t,i)=>{
      assert.equal(t.status,'completed')
      assert.ok(JSON.stringify(t.runs).includes('Answer '+i))
    })
  }
  db.close()
  return {size,inputBytes,frameBytes,digest,warmed,coldMs:median(cold),prewarmMs:median(warm),attachMs:median(attach)}
}

async function routing(count:number) {
  const db=openAgentChatDatabase({dbPath:':memory:'})
  ensureAgentChatSchema(db)
  const service=new ConversationService(db)
  const subs=new Map<string,Subscription>()
  for(let n=0;n<count;n++) {
    const cursor=sub('chat'+n)
    for(let i=0;i<8;i++)cursor.revisions.set(n+':'+i,'1')
    subs.set(String(n),cursor)
  }
  const target=subs.get('0')!
  const before=new Map(target.revisions)
  let notifications=0
  const stop=[...subs.values()].map(cursor=>observeConversationCommits(cursor.conversationId,()=>{
    notifications++
    service.retainAfterUpdate(before,cursor,subs.values())
  }))
  const reference=()=>{
    for(const cursor of subs.values())if(cursor.conversationId==='chat0')notifications++
    service.retain(subs.values())
  }
  const samples:number[][]=[[],[]]
  for(let trial=0;trial<10;trial++){
    for(const version of trial%2?[0,1]:[1,0]){
      const start=performance.now()
      for(let i=0;i<2000;i++){
        if(version)conversationCommitted('chat0')
        else queueMicrotask(reference)
        await Promise.resolve()
      }
      if(trial>=2)samples[version].push((performance.now()-start)/2)
    }
  }
  assert.equal(notifications,40000)
  for(const unsubscribe of stop) unsubscribe()
  db.close()
  return {count,scanUs:median(samples[0]),indexedUs:median(samples[1])}
}

async function main() {
  const routingSamples=[]
  for (const count of [1,8,100]) routingSamples.push(await routing(count))
  console.log(JSON.stringify({node:process.version,history:[32,16384].map(history),routing:routingSamples}))
}
void main()
