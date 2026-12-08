import assert from 'node:assert/strict'

const metrics = ['firstCapturedFrameMs','nativeInputAcceptedMs','activeContentReadyMs']
const mean = values => values.reduce((sum,value)=>sum+value,0)/values.length
const quantile = (values,p) => {
  const sorted=[...values].sort((a,b)=>a-b), index=(sorted.length-1)*p, low=Math.floor(index)
  return sorted[low]+(sorted[Math.ceil(index)]-sorted[low])*(index-low)
}

export function summarizeHeadlessStartup(samples) {
  const pairs = new Map()
  for(const sample of samples) {
    assert(Number.isInteger(sample.pair) && sample.pair>=0)
    assert(['baseline','candidate'].includes(sample.variant))
    let pair=pairs.get(sample.pair)
    if(!pair){pair={};pairs.set(sample.pair,pair)}
    assert(!pair[sample.variant], 'Duplicate variant in a pair')
    for(const metric of metrics) assert(Number.isFinite(sample[metric])&&sample[metric]>0)
    pair[sample.variant]=sample
  }
  assert(pairs.size>=2, 'At least two complete pairs are required')
  const ordered=[...pairs].sort(([a],[b])=>a-b).map(([,pair])=>{
    assert(pair.baseline&&pair.candidate, 'Incomplete pair')
    return pair
  })
  let seed=42
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)
  return Object.fromEntries(metrics.map(key=>{
    const base=ordered.map(pair=>pair.baseline[key]), next=ordered.map(pair=>pair.candidate[key])
    const differences=base.map((value,index)=>next[index]-value)
    const boot=Array.from({length:10000},()=>mean(Array.from({length:ordered.length},()=>differences[Math.floor(random()*ordered.length)])))
    return [key,{baseline:{mean:mean(base),median:quantile(base,.5),p90:quantile(base,.9)},
      candidate:{mean:mean(next),median:quantile(next,.5),p90:quantile(next,.9)},
      pairedMeanDeltaMs:mean(differences),percentChange:100*(mean(next)/mean(base)-1),
      pairedBootstrap95PercentDeltaMs:[quantile(boot,.025),quantile(boot,.975)]}]
  }))
}
