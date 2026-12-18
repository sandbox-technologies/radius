// Fork only in a fresh, isolated fixture. The production entry point is
// unmodified; the parent IPC pipe is used solely for synthetic provider inputs.
import { Buffer } from 'node:buffer'
import assert from 'node:assert/strict'
import { readdirSync, existsSync } from 'node:fs'
import { resolve, join, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import process from 'node:process'
import { daemonReplay, verifyPersistedTurns } from './radiusd-replay.mjs'
import { packagedChatCycleConfig } from './packaged-heavy-chat-probe.mjs'
import { createConnection } from 'node:net'
import { once } from 'node:events'
import { serialize, deserialize } from 'node:v8'

async function activate(config) {
    const client=createConnection(socket)
    client.setTimeout(30000,()=>client.destroy(Error('radiusd command timeout')))
    try {
      await once(client,'connect')
      const input = client[Symbol.asyncIterator]()
      let bytes = Buffer.alloc(0)
      const exchange = async request => {
        const body = serialize(request)
        const size = Buffer.alloc(4)
        size.writeUInt32BE(body.length)
        client.write(Buffer.concat([size, body]))
        while (bytes.length < 4 || bytes.length < 4 + bytes.readUInt32BE(0)) {
          const part = await input.next()
          if (part.done) throw Error('radiusd closed before reply')
          bytes = Buffer.concat([bytes, part.value])
        }
        const end = 4 + bytes.readUInt32BE(0)
        const result = deserialize(bytes.subarray(4, end))
        bytes = bytes.subarray(end)
        return result
      }
      const greeting = await exchange(config.hello)
      assert.equal(greeting.hello, 'accepted')
      assert.equal(greeting.build, config.hello.build)
      const response=await exchange({op:'command',method:'readConversationJournal',args:[config.conversationIds[0],null,1],id:1})
      assert.equal(response.id,1)
      assert.ok(!response.error,response.error)
    } finally { client.destroy() }
}

const [, , socket, db, main] = process.argv
const home = process.env.RADIUS_HOME
assert.ok(home && basename(home).startsWith('radius-replay-') && process.send)
assert.equal(db, join(home, 'state', 'agent-chat.sqlite'))
assert.equal(socket, process.versions.electron ? join(home, 'state', 'radiusd-v2.sock') : join(home, 'd.sock'))
assert.ok(!existsSync(db) && !existsSync(socket))
const chunks = resolve(main, 'chunks')
const files = readdirSync(chunks).filter(file => /^commands-[\w-]+\.js$/.test(file))
assert.equal(files.length, 1)
// Mirror the desktop launch contract without inheriting a real profile.
process.argv[4] = JSON.stringify({
  root: resolve(main, '../..'),
  packaged: Boolean(process.versions.electron),
  resources: process.resourcesPath,
  userDataPath: process.env.RADIUS_USER_DATA_PATH || home,
  nodeExecutable: process.execPath,
})
await import(pathToFileURL(join(main, 'radiusd.js')).href)
let replay
let nextCycle = 0
let restoreRunningTurns
const verifiedCycles = []
process.on('message', async ({ id, action, arg }) => {
  try {
    let value
    if (action === 'init') {
      assert.ok(!replay)
      if (arg.cycle !== undefined) {
        const config = { ...arg }
        delete config.hello
        assert.deepEqual(config, packagedChatCycleConfig(nextCycle))
      } else {
        assert.equal(nextCycle, 0)
        assert.ok(arg.conversationIds.every(name => /^heavy-fixture-\d+$/.test(name)))
      }
      const { turns } = await import(pathToFileURL(join(chunks, files[0])).href)
      replay = daemonReplay(arg, turns.journal, db)
      const running = turns.runningTurns
      turns.runningTurns = key => arg.conversationIds.includes(key) ? replay.runningTurns(key) : running.call(turns, key)
      if (arg.cycle !== undefined) restoreRunningTurns = () => { turns.runningTurns = running }
      if (process.versions.electron) await activate(arg)
      value = { pid: process.pid, runtime: process.versions.node, electron: process.versions.electron }
    } else if (action === 'releaseCycle') {
      // Release the test producer, never the desktop, daemon or journal.
      assert.equal(arg, nextCycle)
      assert.ok(restoreRunningTurns && verifiedCycles[nextCycle] && replay.state().finishedAt && !replay.state().active)
      replay.cleanup()
      restoreRunningTurns()
      restoreRunningTurns = undefined
      replay = undefined
      value = { pid: process.pid, cycle: nextCycle++ }
    } else if (action === 'verifyClosedCycles') {
      assert.equal(nextCycle, 3)
      assert.ok(!replay && !restoreRunningTurns)
      const archived = verifyPersistedTurns(db, verifiedCycles.flat())
      assert.equal(archived.length, 24)
      value = { pid: process.pid, turns: archived }
    } else if (action === 'queueFixture') {
      const { turns } = await import(pathToFileURL(join(chunks, files[0])).href)
      const conversationId = 'heavy-fixture-0'
      if (arg === 'clear') {
        await turns.queue.update({ conversationId, action: 'clear' })
      } else {
        assert.equal(arg, 'add')
        // Queue only behind the synthetic turn. Never submit to a provider.
        assert.equal(replay.runningTurns(conversationId).length, 1)
        assert.equal(turns.runningTurns(conversationId).length, 1)
        const queue = { id: 'follow', text: 'Next', inputText: 'Next', html: '<p>Next</p>',
          imageAttachments: [], quoteAttachments: [] }
        turns.queue.add({ conversationId, requestId: queue.id, queue }, {})
      }
      value = turns.queue.snapshot(conversationId)?.length ?? 0
    } else if (action === 'metrics') {
      value = { pid: process.pid, cpuMicros: process.cpuUsage(), rssBytes: process.memoryUsage.rss(),
        peakRssKiB: process.resourceUsage().maxRSS }
    } else {
      assert.ok(['seed', 'attach', 'start', 'state', 'verify', 'verifyHistory', 'cleanup'].includes(action))
      value = await replay[action](arg)
      if (action === 'verify' && restoreRunningTurns) {
        const config = packagedChatCycleConfig(nextCycle)
        assert.deepEqual(value.turns.map(turn => turn.conversationId), config.conversationIds)
        const ticks = config.hz * config.durationSeconds
        assert.ok(value.turns.every(turn => turn.events === ticks + Math.ceil(ticks / 64) + 4))
        verifiedCycles[nextCycle] = value.turns
      }
    }
    process.send({ id, value })
  } catch (error) { process.send({ id, error: String(error.stack) }) }
})
process.on('disconnect', () => { replay?.cleanup(); process.exit(0) })
