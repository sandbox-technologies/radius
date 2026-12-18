/* eslint-disable @typescript-eslint/no-require-imports -- Electron runs this standalone fixture as CommonJS. */
/* global require */
const assert = require('node:assert/strict')
const process = require('node:process')
const console = require('node:console')
const { setTimeout, clearTimeout } = require('node:timers')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { app, BrowserWindow, protocol, session } = require('electron')

const directory = process.env.RADIUS_CHAT_RECEIPTS_RUN_DIR
app.setPath('userData', join(directory, 'profile'))
app.on('window-all-closed', () => {})
protocol.registerSchemesAsPrivileged([{ scheme: 'radius', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true,
} }])
const timeout = setTimeout(() => { console.error('Native receipts fixture timed out'); app.exit(1) }, 80_000)
const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'))
const hostCode = readFileSync(join(directory, 'host.js'), 'utf8')

async function runSurface(bundle) {
  const partition = `receipts-${bundle.name}`
  await session.fromPartition(partition).contentViewPages.registerResourceBundleManifest({
    ...manifest,
  }, { baseDirectory: directory })
  const win = new BrowserWindow({ show: false, webPreferences: {
    nodeIntegration: true, contextIsolation: false, contentviewTag: true,
    webviewTag: true, backgroundThrottling: false,
  } })
  win.webContents.on('console-message', event => console.log(`[${bundle.name}] ${event.message}`))
  try {
    const hostPath = join(directory, `host-${bundle.name}.html`)
    writeFileSync(hostPath, `<contentview id="cv" partition="${partition}" src="radius://${bundle.name}" style="width:640px;height:480px"></contentview>`)
    await win.loadFile(hostPath)
    await win.webContents.executeJavaScript(hostCode)
    await win.webContents.executeJavaScript(`(async () => {
      window.cv = document.getElementById('cv');
      await cv.whenInternalPageReady();
      window.pageMessages = [];
      cv.addEventListener('internal-page-message', e => pageMessages.push({channel:e.channel,payload:e.args}));
      window.target = { id:1, get url(){return cv.url}, isDestroyed:false,
        internalPages:{getInfo:()=>cv.getInternalPageInfo(),postMessage:(channel,payload)=>cv.sendToInternalPage(channel,payload)},
        executeJavaScript:()=>{throw Error('native path must never execute a fallback')} };
      window.send = (channel,payload)=>fixtureHost.send(target,channel,payload);
      window.waitGuest = async expression => {
        const deadline=Date.now()+4000;
        let lastError;
        while(Date.now()<deadline){
          try { const value=await cv.executeJavaScript(expression); if(value)return value; }
          catch(error){ lastError=error; }
          await new Promise(r=>setTimeout(r,5));
        }
        throw Error('Guest condition timed out: '+expression+'; '+(lastError||''));
      };
      await waitGuest('Boolean(window.fixture)');
    })()`)
    const channels = await win.webContents.executeJavaScript(`(async () => {
      await cv.executeJavaScript('fixture.sendAll()');
      const deadline=Date.now()+4000;
      while(!pageMessages.some(m=>m.payload?.barrier)&&Date.now()<deadline) await new Promise(r=>setTimeout(r,5));
      for (const channel of ${JSON.stringify(bundle.bridge.allowedEmbedderChannels)}) send(channel,{sequence:1});
      send('fixture:forbidden',{});
      send('radius-api:ready',{sequence:2});
      await waitGuest("fixture.state.received.some(m=>m.channel==='radius-api:ready'&&m.sequence===2)");
      return {host:await cv.executeJavaScript('fixture.state.received'),page:pageMessages.map(m=>m.channel),events:fixtureHost.events};
    })()`)
    for (const channel of bundle.bridge.allowedEmbedderChannels) {
      assert.equal(channels.host.filter(m => m.channel === channel && m.sequence === 1).length, 1, `${bundle.name}: ${channel}`)
    }
    for (const channel of bundle.bridge.allowedPageChannels) assert(channels.page.includes(channel), `${bundle.name}: ${channel}`)
    assert(!channels.host.some(m => m.channel === 'fixture:forbidden'))
    assert(!channels.page.includes('fixture:forbidden'))
    assert(channels.events.some(event => event.stage === 'bridge.channel_not_allowed'
      && event.context.channel === 'fixture:forbidden'), 'the native manifest must drive rejection diagnostics')

    let snapshotRouting
    let snapshotNavigation
    if (bundle.name !== 'chat-negative') {
      snapshotRouting = await win.webContents.executeJavaScript(`(async () => {
        const eventStart=fixtureHost.events.length;
        const snapshots=fixtureHost.snapshots(target);
        snapshots.flush();
        send('radius-api:ready',{sequence:50});
        await waitGuest("fixture.state.received.some(m=>m.sequence===50)");
        const received=await cv.executeJavaScript("fixture.state.received.filter(m=>m.channel.startsWith('newtab:')&&m.channel.endsWith('-snapshot')&&m.sequence===undefined)");
        snapshots.stop();
        return {posts:snapshots.posts,received,events:fixtureHost.events.slice(eventStart)};
      })()`)
      const expected = bundle.name === 'chat' || bundle.name === 'newtab' ? 8 : 0
      assert.equal(snapshotRouting.posts.length, expected, `${bundle.name}: service snapshot recipient`)
      assert.equal(snapshotRouting.received.length, expected, `${bundle.name}: actual snapshot delivery`)
      assert.equal(snapshotRouting.events.length, 0, `${bundle.name}: no spurious bridge rejection`)
    }

    if (bundle.name === 'chat') {
      snapshotNavigation = await win.webContents.executeJavaScript(`(async () => {
        const eventStart=fixtureHost.events.length;
        const snapshots=fixtureHost.snapshots(target);
        const initial=snapshots.posts.length;
        cv.loadURL('radius://files/');
        await waitGuest("location.hostname==='files'&&Boolean(window.fixture)");
        snapshots.flush();
        snapshots.refresh();
        snapshots.ready();
        const afterFiles=snapshots.posts.length;
        cv.loadURL('radius://newtab/');
        await waitGuest("location.hostname==='newtab'&&Boolean(window.fixture)");
        snapshots.ready();
        snapshots.flush();
        send('radius-api:ready',{sequence:51});
        await waitGuest("fixture.state.received.some(m=>m.sequence===51)");
        const received=await cv.executeJavaScript("fixture.state.received.filter(m=>m.channel==='newtab:global-snapshot'||m.channel==='newtab:tab-snapshot')");
        snapshots.stop();
        const result={initial,afterFiles,posts:snapshots.posts,received,events:fixtureHost.events.slice(eventStart),resumed:received.length===10};
        cv.loadURL('radius://chat/');
        await waitGuest("location.hostname==='chat'&&Boolean(window.fixture)");
        return result;
      })()`)
      assert.equal(snapshotNavigation.initial, 2)
      assert.equal(snapshotNavigation.afterFiles, 2, 'pending chat retries must not reach files')
      // Ready reconciles the new target, then replays both snapshots and
      // schedules three retries for each, preserving the existing lifecycle.
      assert.equal(snapshotNavigation.posts.length, 12, 'returning to newtab resumes snapshot delivery')
      assert.equal(snapshotNavigation.resumed, true)
      assert.equal(snapshotNavigation.events.length, 0, 'navigation must not produce channel rejection diagnostics')
    }

    let lifecycle
    let latency
    if (bundle.name === 'chat' || bundle.name === 'chat-negative') {
      lifecycle = await win.webContents.executeJavaScript(`(async () => {
        await cv.executeJavaScript("fixture.startFirst()");
        send('newtab:start-chat-result',{clientMessageId:'first',ok:true,chatId:'fixture-chat',browserTabId:1});
        send('chat:visibility-state',{active:true});
        send('radius-api:ready',{sequence:3});
        await waitGuest("fixture.state.received.some(m=>m.sequence===3)");
        return {status:await cv.executeJavaScript('fixture.status()'),events:fixtureHost.events};
      })()`)
      if (bundle.name === 'chat') {
        assert.equal(lifecycle.status.first, 'accepted')
        assert.equal(lifecycle.status.starting, false)
        assert.equal(lifecycle.status.pending, null)
        latency = await win.webContents.executeJavaScript(`(async()=>{
          const measurements={native:[],guarded:[]};
          for(let i=0;i<20;i++) for(const mode of (i%2 ? ['guarded','native'] : ['native','guarded'])){
            const sequence=100+i+(mode==='native'?0:100);
            const payload={sequence,text:'x'.repeat(2*1024*1024)};
            const before=performance.now();
            if(mode==='native')cv.sendToInternalPage('chat:snapshot',payload);else send('chat:snapshot',payload);
            await waitGuest('fixture.state.received.some(m=>m.sequence==='+sequence+')');
            measurements[mode].push(performance.now()-before);
          }
          return {measurements,received:await cv.executeJavaScript('fixture.state.received.filter(m=>m.sequence>=100)')};
        })()`)
        assert.equal(latency.received.length, 40, 'large messages must be delivered once')
      } else {
        assert.equal(lifecycle.status.first, 'pending')
        assert.equal(lifecycle.status.starting, true)
        for (const channel of ['newtab:start-chat-result', 'chat:visibility-state']) {
          assert(lifecycle.events.some(event => event.stage === 'bridge.channel_not_allowed' && event.context.channel === channel))
        }
        // Prove a matching durable snapshot recovers the outbox without a
        // receipt, while unrelated activity cannot acknowledge another request.
        await win.webContents.executeJavaScript(`(async()=>{
          send('chat:snapshot',{confirmedIds:['other']});
          send('chat:snapshot',{confirmedIds:['first']});
          await waitGuest("fixture.state.first==='accepted'");
        })()`)
      }
    }
    return { surface: bundle.name, hostChannels: bundle.bridge.allowedEmbedderChannels.length,
      pageChannels: bundle.bridge.allowedPageChannels.length, snapshotRouting, snapshotNavigation, lifecycle, latency }
  } finally { win.destroy() }
}

app.whenReady().then(async () => {
  app.dock?.hide()
  const results = []
  for (const bundle of manifest.bundles) results.push(await runSurface(bundle))
  const report = { passed: true, electron: process.versions.electron, executable: process.execPath, results }
  writeFileSync(join(directory, 'result.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ passed: true, surfaces: results.length, directory }))
  clearTimeout(timeout)
  app.exit(0)
}).catch(error => { console.error(error.stack); clearTimeout(timeout); app.exit(1) })
