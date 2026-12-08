/* global process, setTimeout */
// Fault injection is scoped to an owned guest, never the machine's network.
export async function exerciseHeadlessContentRecovery({ origin }) {
  const { w } = globalThis.__headlessProduct
  const assert = process.mainModule.require('node:assert/strict')
  const before = w.getBrowserTabModelSnapshot()
  const tabs = ['survivor', 'victim'].map(name => w.createBrowserTab({
    url: origin + '/page/recovery-' + name, active: true, partition: 'persist:profile-default',
  }))
  assert(tabs.every(Boolean))
  const wait = async (check, label) => {
    for (let i = 0; i < 250; i++) {
      if (await check()) return
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw Error('Recovery timeout: ' + label)
  }
  for (const tab of tabs) await wait(() => tab.webContents && !tab.webContents.isLoading(), 'guest loaded')
  const [survivor, victim] = tabs.map(tab => tab.webContents)
  await survivor.executeJavaScript('window.retainedRecoveryMarker="alive";document.getElementById("probe").value="unsaved survivor"')
  const readSurvivor = () => survivor.executeJavaScript('({marker:window.retainedRecoveryMarker,value:document.getElementById("probe").value})')
  const saved = await readSurvivor()
  const report = { rendererCrash: false, offlineRejected: false, onlineRecovered: false, survivorPreserved: false }
  try {
    const gone = new Promise(resolve => victim.once('render-process-gone', resolve))
    victim.forcefullyCrashRenderer()
    await gone
    assert.deepEqual(await readSurvivor(), saved)
    const loaded = new Promise(resolve => victim.once('did-finish-load', resolve))
    victim.reload()
    await loaded
    assert.equal(await victim.executeJavaScript('document.getElementById("probe").tagName'), 'INPUT')
    report.rendererCrash = true
    victim.debugger.attach('1.3')
    await victim.debugger.sendCommand('Network.enable')
    await victim.debugger.sendCommand('Network.setCacheDisabled', { cacheDisabled: true })
    await victim.debugger.sendCommand('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    assert.equal(await victim.executeJavaScript('fetch("/page/offline-probe",{cache:"no-store",signal:AbortSignal.timeout(3000)}).then(()=>"loaded",error=>error.name)'), 'TypeError')
    report.offlineRejected = true
    await victim.debugger.sendCommand('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    assert.equal(await victim.executeJavaScript('fetch("/page/online-probe",{cache:"no-store",signal:AbortSignal.timeout(3000)}).then(response=>response.ok)'), true)
    report.onlineRecovered = true
    assert.deepEqual(await readSurvivor(), saved)
    report.survivorPreserved = true
    return report
  } finally {
    if (victim.debugger.isAttached()) {
      await victim.debugger.sendCommand('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
      victim.debugger.detach()
    }
    await w.requestCloseBrowserTabsSession(tabs.map(tab => tab.id), { captureTabIds: [] }, (_id, _reload, reply) => reply(true), () => true)
    await wait(() => survivor.isDestroyed() && victim.isDestroyed(), 'guest destruction')
    assert.deepEqual(w.getBrowserTabModelSnapshot().ids, before.ids)
  }
}
