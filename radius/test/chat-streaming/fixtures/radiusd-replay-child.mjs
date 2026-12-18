// Fork only in a fresh, isolated fixture. The production entry point is
// unmodified; the parent IPC pipe is used solely for synthetic provider inputs.
import assert from 'node:assert/strict'
import { readdirSync, existsSync } from 'node:fs'
import { resolve, join, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import process from 'node:process'
import { daemonReplay } from './radiusd-replay.mjs'

const [, , socket, db, main] = process.argv
const home = process.env.RADIUS_HOME
assert.ok(home && basename(home).startsWith('radius-replay-') && process.send)
assert.equal(db, join(home, 'state', 'agent-chat.sqlite'))
assert.equal(socket, join(home, 'd.sock'))
assert.ok(!existsSync(db) && !existsSync(socket))
const chunks = resolve(main, 'chunks')
const files = readdirSync(chunks).filter(file => /^commands-[\w-]+\.js$/.test(file))
assert.equal(files.length, 1)
await import(pathToFileURL(join(main, 'radiusd.js')).href)
let replay
process.on('message', async ({ id, action, arg }) => {
  try {
    let value
    if (action === 'init') {
      assert.ok(!replay)
      assert.ok(arg.conversationIds.every(name => /^heavy-fixture-\d+$/.test(name)))
      const { turns } = await import(pathToFileURL(join(chunks, files[0])).href)
      replay = daemonReplay(arg, turns.journal)
      const running = turns.runningTurns.bind(turns)
      turns.runningTurns = key => arg.conversationIds.includes(key) ? replay.runningTurns(key) : running(key)
      value = { pid: process.pid, runtime: process.versions.node }
    } else if (action === 'metrics') {
      value = { pid: process.pid, cpuMicros: process.cpuUsage(), rssBytes: process.memoryUsage.rss(),
        peakRssKiB: process.resourceUsage().maxRSS }
    } else {
      assert.ok(['seed', 'attach', 'start', 'state', 'verify', 'cleanup'].includes(action))
      value = await replay[action](arg)
    }
    process.send({ id, value })
  } catch (error) { process.send({ id, error: String(error.stack) }) }
})
process.on('disconnect', () => { replay?.cleanup(); process.exit(0) })
