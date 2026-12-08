// Test-only, self-contained so the product harness can serialize it into the
// inspected main process. Never infer a pause from a command acknowledgement.
async function withPausedRenderer(webContents, operation, { timeoutMs = 2000 } = {}) {
  const client = webContents.debugger
  if (client.isAttached()) throw Error('Renderer already has a debugger')
  client.attach('1.3')
  let paused = false
  let operationFailed = false
  try {
    await client.sendCommand('Debugger.enable')
    await new Promise((resolve, reject) => {
      let settled = false
      const finish = error => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        client.removeListener('message', onMessage)
        client.removeListener('detach', onDetach)
        if (error) reject(error)
        else resolve()
      }
      const onMessage = (_event, method) => {
        if (method !== 'Debugger.paused') return
        paused = true
        finish()
      }
      const onDetach = (_event, reason) => finish(Error('Renderer debugger detached before pause: ' + reason))
      const timer = setTimeout(() => finish(Error('Renderer did not confirm pause')), timeoutMs)
      client.on('message', onMessage)
      client.on('detach', onDetach)
      Promise.resolve().then(() => client.sendCommand('Debugger.pause')).then(() => {
        if (settled) return
        // An idle document may have no next statement to pause at. Supply one,
        // but do not await its completion: it must remain blocked until resume.
        return client.sendCommand('Runtime.evaluate', { expression: 'void 0' })
      }).catch(finish)
    })
    return await operation()
  } catch (error) {
    operationFailed = true
    throw error
  } finally {
    try {
      if (paused && client.isAttached()) await client.sendCommand('Debugger.resume')
    } catch (error) {
      if (!operationFailed) throw error
    } finally {
      if (client.isAttached()) client.detach()
    }
  }
}

module.exports = { withPausedRenderer }
