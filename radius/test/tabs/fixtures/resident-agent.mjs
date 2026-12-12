// A bounded synthetic workload, not a model/harness correctness benchmark.
export function residentAgentFixture({ mebibytes = 64, busyMilliseconds = 2, intervalMilliseconds = 250 } = {}) {
  if (!Number.isInteger(mebibytes) || mebibytes < 1 || mebibytes > 256) throw Error('Fixture memory must be 1–256 MiB')
  if (!Number.isFinite(busyMilliseconds) || busyMilliseconds < 0 || busyMilliseconds > 10) throw Error('Fixture work must be 0–10 ms')
  if (!Number.isInteger(intervalMilliseconds) || intervalMilliseconds < 100 || intervalMilliseconds > 2000) throw Error('Fixture interval must be 100–2000 ms')
  return `(() => {
    const workerSource = ${JSON.stringify(`
      const bytes = new Uint8Array(${mebibytes} * 1024 * 1024);
      // Fill all bytes, not just reserve virtual address space or compressible zeros.
      for (let i=0;i<bytes.length;i+=65536) crypto.getRandomValues(bytes.subarray(i,Math.min(i+65536,bytes.length)));
      let ticks=0,checksum=0,cpuMs=0;
      const pulse=()=>{
        const start=performance.now();
        const offset=(ticks*65536)%bytes.length;
        for(let j=offset;j<Math.min(offset+65536,bytes.length);j+=64){bytes[j]^=(ticks&255);checksum=(checksum+bytes[j])>>>0}
        while(performance.now()-start<${busyMilliseconds}) checksum=(Math.imul(checksum+1,1664525)+1013904223)>>>0;
        cpuMs+=performance.now()-start;ticks++;
        postMessage({bytes:bytes.byteLength,ticks,checksum,cpuMs,at:performance.now(),chunk:JSON.stringify({type:'tool-output',sequence:ticks,text:'agent token output '.repeat(256)})});
      };
      pulse();setInterval(pulse,${intervalMilliseconds});
    `)};
    const workerUrl=URL.createObjectURL(new Blob([workerSource],{type:'text/javascript'}));
    const worker=new Worker(workerUrl);URL.revokeObjectURL(workerUrl);
    const transcript=document.createElement('pre');transcript.style.cssText='max-height:120px;overflow:hidden;font-size:10px';document.body.append(transcript);
    const retained=[];window.agentSimulation={ready:false,bytes:0,ticks:0,updates:0,cpuMs:0};
    worker.onmessage=({data})=>{
      const item=JSON.parse(data.chunk);retained.push(item);if(retained.length>256)retained.shift();
      transcript.textContent=retained.slice(-3).map(x=>x.sequence+': '+x.text).join('\\n');
      Object.assign(window.agentSimulation,{ready:true,bytes:data.bytes,ticks:data.ticks,cpuMs:data.cpuMs,checksum:data.checksum,updates:window.agentSimulation.updates+1,retainedRecords:retained.length});
    };
    worker.onerror=event=>{window.agentSimulation.error=event.message};
    window.agentSimulation.stop=()=>worker.terminate();
  })();`
}
