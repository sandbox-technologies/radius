// Cooperative parsing across all terminals in a renderer. Hidden views ingest
// every byte without painting or depending on throttled animation frames.
const jobs = new Set<OutputQueue>()
let timer: ReturnType<typeof setTimeout> | undefined
function schedule() {
  if (timer !== undefined || !jobs.size) return
  timer = setTimeout(() => {
    timer = undefined
    const deadline = performance.now() + 4
    do {
      const job = jobs.values().next().value as OutputQueue | undefined
      if (!job) break
      jobs.delete(job)
      if (job.step()) jobs.add(job)
    } while (performance.now() < deadline)
    schedule()
  }, 0)
}

export class OutputQueue {
  private chunks: Array<{data:string | Uint8Array;done?:()=>void;action?:()=>void}> = []
  private head = 0
  private offset = 0
  private size = 0
  private paused = false
  private error: unknown
  private generation = 0
  private waiters: Array<{resolve:()=>void;reject:(error:unknown)=>void}> = []
  constructor(private readonly consume:(data:string | Uint8Array)=>void, private readonly pressure:(paused:boolean)=>void, private readonly onError:(error:unknown)=>void = () => {}) {}
  get pendingCharacters() { return this.size }
  get hasPending() { return this.head < this.chunks.length }
  /** Keep grid changes in the byte stream without synchronously draining a backlog. */
  runAfterOutput(action:()=>void) {
    if (this.error) throw this.error
    if (!this.hasPending) { action(); return }
    this.chunks.push({data:'',action})
    jobs.add(this); schedule()
  }
  enqueue(data:string | Uint8Array, done?:()=>void) {
    if (this.error) throw this.error
    if (!data.length) {
      if (done) this.runAfterOutput(() => queueMicrotask(done))
      return
    }
    this.chunks.push({data,done}); this.size += data.length
    if (this.size >= 512*1024 && !this.paused) { this.paused = true; this.pressure(true) }
    if (this.hasPending) { jobs.add(this); schedule() }
  }
  step():boolean {
    const entry = this.chunks[this.head]
    if (entry === undefined || this.error) return false
    const generation = this.generation
    const chunk = entry.data
    const end = Math.min(chunk.length, this.offset + 16*1024)
    const part = chunk.slice(this.offset,end)
    try { if (entry.action) entry.action(); else this.consume(part) } catch (error) {
      if (generation !== this.generation) { this.onError(error); return this.hasPending }
      // Keep the failed payload for diagnosis, stop its producer, and let
      // sibling queues continue. Never silently discard parser failures.
      this.error = error
      for (const waiter of this.waiters.splice(0)) waiter.reject(error)
      if (!this.paused) {this.paused=true;this.pressure(true)}
      this.onError(error)
      return generation !== this.generation && this.hasPending
    }
    // Observers may reset/dispose the terminal (or enqueue a replacement) while
    // parsing or applying a grid barrier. Never advance that new queue's cursor.
    if (generation !== this.generation) return this.hasPending
    this.size -= end-this.offset; this.offset = end
    if (end === chunk.length) { this.head++; this.offset = 0; if(entry.done) queueMicrotask(entry.done) }
    if (this.paused && this.size < 128*1024) { this.paused = false; this.pressure(false) }
    if (generation !== this.generation) return this.hasPending
    if (this.head === this.chunks.length) {
      this.chunks = []; this.head = 0
      for (const waiter of this.waiters.splice(0)) waiter.resolve()
      return false
    }
    if (this.head >= 128) {this.chunks = this.chunks.slice(this.head);this.head = 0}
    return true
  }
  flush():Promise<void> {
    if (this.error) return Promise.reject(this.error)
    return this.hasPending ? new Promise((resolve,reject)=>this.waiters.push({resolve,reject})) : Promise.resolve()
  }
  clear() {
    this.generation++
    jobs.delete(this);this.chunks=[];this.head=0;this.offset=0;this.size=0;this.error=undefined
    const wasPaused = this.paused
    this.paused=false
    for (const waiter of this.waiters.splice(0)) waiter.resolve()
    if (!jobs.size && timer !== undefined) {clearTimeout(timer);timer=undefined}
    if (wasPaused) this.pressure(false)
  }
}
