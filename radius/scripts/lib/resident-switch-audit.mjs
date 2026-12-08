// Attach only to a disposable resident-fixture process. The lab owns launch,
// profile, virtual display and cleanup; this entrypoint never launches an app.
import { readFileSync, writeFileSync } from 'node:fs'
import WebSocket from 'ws'

const pid = Number(process.env.RADIUS_RESIDENT_AUDIT_PID)
const port = Number(process.env.RADIUS_RESIDENT_AUDIT_PORT || 9230)
const resultPath = process.env.RADIUS_RESIDENT_AUDIT_RESULT
if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(port)
  || port < 1 || port > 65535 || !resultPath) throw Error('Owned resident PID, inspector port and result path required')
const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: globalThis.AbortSignal.timeout(10000) })
if (!response.ok) throw Error('Resident inspector discovery failed')
const targets = await response.json()
if (!Array.isArray(targets) || targets.length !== 1 || !targets[0]?.webSocketDebuggerUrl) throw Error('Expected one owned inspector target')
const source = readFileSync(new URL('./resident-spaces-probe.cjs', import.meta.url), 'utf8')
const expression = `(() => {
  if (process.pid !== ${pid} || !process.env.CODEX_VIRTUAL_DISPLAY_ID || !process.env.RADIUS_LAB_RUN_DIR
    || process.env.RADIUS_LAB_SWITCH_ONLY !== '1' || process.env.RADIUS_LAB_SPACE_RESIDENT !== '1'
    || ![1,3,6].includes(Number(process.env.RADIUS_LAB_SPACE_COUNT))
    || ![3,10,30,70].includes(Number(process.env.RADIUS_LAB_SPACE_TABS))
    || !(Number(process.env.RADIUS_LAB_AGENT_MIB) > 0)) throw Error('Not the requested isolated resident-switch fixture');
  return (
    ${source.trim()}
  );
})()`
const ws = new WebSocket(targets[0].webSocketDebuggerUrl, { handshakeTimeout: 10000 })
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
const timer = setTimeout(() => { ws.terminate(); process.exitCode = 1 }, 600000)
try {
  const reply = await new Promise((resolve, reject) => {
    ws.on('error', reject)
    ws.on('close', () => reject(Error('Resident audit connection closed before completion')))
    ws.on('message', data => {
      const message = JSON.parse(String(data))
      if (message.id === 1) resolve(message)
    })
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
  })
  writeFileSync(resultPath, JSON.stringify(reply, null, 2))
  if (reply.error || reply.result?.exceptionDetails || reply.result?.result?.value?.passed !== true) {
    throw Error(JSON.stringify(reply.error ?? reply.result?.exceptionDetails ?? 'Incomplete resident switch audit'))
  }
  console.log(JSON.stringify(reply.result.result.value))
} finally { clearTimeout(timer); ws.close() }
