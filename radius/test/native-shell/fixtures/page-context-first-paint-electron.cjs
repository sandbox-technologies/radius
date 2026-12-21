/* global require, process, Response, setTimeout, clearTimeout */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron fixture. */
const { app, BrowserWindow, protocol, session } = require('electron')
const assert = require('node:assert/strict')
const { readFileSync, writeFileSync } = require('node:fs')
const { join, basename } = require('node:path')
const { URL, URLSearchParams } = require('node:url')
const runDir = process.env.RADIUS_PAGE_CONTEXT_PAINT_RUN
const { applyRuntimeProviderModelsFromSettingsPreferences, createClaudeCodeModelCatalog, withWorkspaceTabPresentation, withChatCreationSeed, chatCreationScopeKey, buildNewtabPresentationSeed, newtabPresentationSeedWithRuntimePatch, withNewtabPresentationSeed } = require(join(runDir, 'workspace-presentation.cjs'))
const buildDir = process.env.RADIUS_CHAT_BUILD
app.setPath('userData', join(runDir, 'profile'))
app.on('window-all-closed', () => {})
const report = { cases: [], errors: [], hiddenWindowsOnly: true, hostSnapshotsDelivered: 0, regressions: [] }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(check, label) {
  for (let i = 0; i < 500; i++) { if (await check()) return; await pause(10) }
  throw new Error(`Timed out: ${label}`)
}
async function capturePainted(window) {
  // A hidden diagnostic window's first copy request can precede its first
  // compositor frame. Wait for real ink, not merely a nonempty image buffer.
  for (let attempt = 0; attempt < 40; attempt++) {
    const image = await window.webContents.capturePage()
    const pixels = image.toBitmap()
    let ink = 0
    for (let i = 0; i < pixels.length; i += 16) {
      if (pixels[i] < 200 || pixels[i + 1] < 200 || pixels[i + 2] < 200) ink += 1
    }
    if (ink > 20) return image.toPNG()
    await pause(20)
  }
  throw new Error('No painted frame from the production page')
}
const html = readFileSync(join(buildDir, 'index.html'), 'utf8')
const bootFile = html.match(/<script[^>]+src="\.\/assets\/([^"]+)"/)[1]
const boot = readFileSync(join(buildDir, 'assets', bootFile), 'utf8')
const appFile = basename(boot.match(/import\("([^"]+)"\)/)[1])
let releaseApp
let appGate
let appRequested = false
let sharedDefaultSeed
const rect = `(() => {
  const surface = document.querySelector('#app [data-browser-shell-chat-presentation]');
  const card = surface?.querySelector('[data-attachment-card]');
  const input = surface?.querySelector('[data-chat-input-shell]');
  const r = element => {const x=element?.getBoundingClientRect();return x?{x:x.x,y:x.y,width:x.width,height:x.height}:null};
  const icon = selector => {const svg=surface?.querySelector(selector+' svg'); return svg ? {glyph:svg.innerHTML.replace(/ data-[^=]+=["'][^"']*["']/g,''),transform:getComputedStyle(svg).transform}:null};
  return {card:r(card),input:r(input),title:card?.querySelector('[data-attachment-card-title]')?.textContent,
    model:surface?.querySelector('.t3-model-trigger .t3-control-label')?.textContent,
    effort:surface?.querySelector('.t3-effort-trigger .t3-control-label')?.textContent,
    fast:surface?.querySelector('.t3-speed-trigger')?.getAttribute('aria-pressed'),
    projectLabel:surface?.querySelector('.newtab-project-control')?.textContent,
    branch:surface?.querySelector('.newtab-branch-control')?.textContent,
    projectIcon:icon('.newtab-project-control'),branchIcon:icon('.newtab-branch-control'),modelIcon:icon('.t3-model-trigger .t3-control-icon'),
    banner:surface?.querySelector('.newtab-default-browser-prompt')?.textContent,
    start:surface?.classList.contains('internal-chat-surface--start'),url:location.href,
    editor:Boolean(document.querySelector('#app .ProseMirror'))};
})()`
app.whenReady().then(async () => {
  app.setActivationPolicy('accessory')
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }))
  protocol.handle('radius', async request => {
    const url = new URL(request.url)
    if (url.pathname.startsWith('/assets/')) {
      const file = basename(url.pathname)
      if (file === appFile) { appRequested = true; await appGate }
      const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'image/svg+xml'
      return new Response(readFileSync(join(buildDir, 'assets', file)), { headers: { 'Content-Type': type } })
    }
    // Supply only the transport boundary; withhold snapshots until hydration.
    // The production page still runs its real boot, shim, React and composer.
    const bridge = `<script>(() => {
      localStorage.setItem('radius:newtab-presentation-seed:v1',${JSON.stringify(JSON.stringify(sharedDefaultSeed))});
      localStorage.setItem('radius:newtab-staged-presentation-seed:v1',JSON.stringify({stagedAtMs:Date.now(),seed:${JSON.stringify(sharedDefaultSeed)}}));
      const listeners=new Map(); window.__commands=[];
      window.__emit=(channel,payload)=>{for(const fn of listeners.get(channel)||[])fn(payload)};
      window.contentViewPage={info:null,onMessage:(channel,fn)=>{if(!listeners.has(channel))listeners.set(channel,new Set());listeners.get(channel).add(fn);return()=>listeners.get(channel).delete(fn)},
        postMessage:(channel,payload)=>window.__commands.push({channel,payload})};
    })()</script>`
    return new Response(html.replace('<head>', '<head>' + bridge), { headers: { 'Content-Type': 'text/html' } })
  })
  for (const scenario of [
    {workspaceKind:'project',pageContext:true,dismissBeforeHydration:false},
    {workspaceKind:'project',pageContext:true,dismissBeforeHydration:true},
    {workspaceKind:'worktree',pageContext:true,dismissBeforeHydration:false},
    {workspaceKind:'project',pageContext:false,dismissBeforeHydration:false},
    {workspaceKind:'worktree',pageContext:false,dismissBeforeHydration:false},
    {workspaceKind:'worktree',pageContext:true,dismissBeforeHydration:false,noBranch:true},
    {workspaceKind:'worktree',pageContext:false,dismissBeforeHydration:false,noBranch:true},
    {workspaceKind:'worktree',pageContext:true,dismissBeforeHydration:false,noBranch:true,claudeAlias:true},
    {workspaceKind:'worktree',pageContext:false,dismissBeforeHydration:false,noBranch:true,claudeAlias:true},
  ]) {
    const {workspaceKind,pageContext,dismissBeforeHydration,noBranch,claudeAlias}=scenario
    const initialBranch = noBranch ? null : 'feature/seed'
    const initialBranchLabel = noBranch ? 'Choose a branch' : 'feature/seed'
    const caseId = `${workspaceKind}-${pageContext}-${dismissBeforeHydration}${noBranch ? '-no-branch' : ''}${claudeAlias ? '-claude-alias' : ''}`
    appRequested = false
    appGate = new Promise(resolve => { releaseApp = resolve })
    const window = new BrowserWindow({ show: false, width: 600, height: 720,
      webPreferences: { backgroundThrottling: false, contextIsolation: true, sandbox: true } })
    window.webContents.on('console-message', event => {
      if (event.level === 'error') report.errors.push(event.message)
    })
    try {
      const seed = { chatId: `fresh-${caseId}`, page: { kind: 'browser-tab', path: 'browser-tab',
        id: 'tab:7', tabId: 'tab:7', url: 'https://example.test/article', label: 'Article <with & context>' } }
      const fragment = new URLSearchParams({ radiusPageContext: JSON.stringify(seed) })
      const workspace = { projectPath: '/repo/worktree', projectLabel: 'Worktree <with & context>', workspaceKind }
      const runtime = {provider:'codex-bridge',model:'codex-bridge/gpt-5.4',credentialSource:'codex-config',intelligenceLevel:'xhigh',speed:'fast',agentExecutionMode:'project',permissionMode:'ask',chatMode:'agent'}
      const catalogs = {}
      if (claudeAlias) {
        const catalog = createClaudeCodeModelCatalog()
        const model = catalog.models.find(model => model.id === 'claude-code/fable-5-1')
        catalogs['claude-code'] = { ...catalog, models: [...catalog.models, { ...model, id: 'claude-code/fable', alias: true }] }
        Object.assign(runtime, { provider: 'claude-code', model: 'claude-code/fable', credentialSource: 'claude-native-config', intelligenceLevel: 'high', speed: 'standard' })
      }
      applyRuntimeProviderModelsFromSettingsPreferences({ agentHarnessRuntimeCatalogs: catalogs })
      const presentation = newtabPresentationSeedWithRuntimePatch(buildNewtabPresentationSeed({id:'default',colorId:'blue',offTheRecord:false}, {declaredChatDefaults:null}), runtime)
      sharedDefaultSeed = newtabPresentationSeedWithRuntimePatch(presentation, {...runtime,provider:'codex-bridge',credentialSource:'codex-config',model:'codex-bridge/gpt-5.5',intelligenceLevel:'medium',speed:'standard'})
      const creation = {version:1,runtimeInherited:true,generation:`birth-${caseId}`,project:{label:workspace.projectLabel,scopeKey:chatCreationScopeKey(workspace.projectPath),workspaceKind},branch:initialBranch,branchResolved:true,defaultBrowserPrompt:'visible'}
      const route = pageContext ? `radius://chat/?id=${seed.chatId}#${fragment}` : 'radius://chat/?newtab=1'
      void window.loadURL(withNewtabPresentationSeed(withChatCreationSeed(withWorkspaceTabPresentation(route, workspace),creation), presentation)).catch(error => report.errors.push(String(error)))
      await waitFor(() => appRequested, 'production UI chunk requested')
      releaseApp()
      await waitFor(() => window.webContents.executeJavaScript('Boolean(document.querySelector("#app .ProseMirror"))').catch(() => false), 'editor ready before host data')
      const initial = await window.webContents.executeJavaScript(rect)
      assert.equal(initial.title, pageContext ? seed.page.label : undefined)
      assert.ok(initial.projectLabel?.includes(workspace.projectLabel), 'project label must be seeded before host snapshots')
      assert.equal(initial.start, true)
      assert.equal(initial.model, claudeAlias ? 'Fable 5.1' : '5.4')
      assert.equal(initial.effort, claudeAlias ? 'High' : 'Extra High')
      assert.equal(initial.fast, claudeAlias ? undefined : 'true')
      const cachedModel = await window.webContents.executeJavaScript(`JSON.parse(localStorage.getItem('radius:newtab-presentation-seed:v1')).runtime.selection.model`)
      assert.equal(cachedModel,'codex-bridge/gpt-5.5','split selection must not overwrite shared defaults')
      assert.equal(initial.branch,initialBranchLabel)
      assert.ok(initial.modelIcon, 'model provider icon must paint before host data')
      assert.ok(initial.banner?.includes('Radius works best'))
      if (pageContext) assert.ok(initial.card.width > 0 && initial.card.height > 0)
      assert.equal(initial.editor, true)
      assert.equal(initial.url.includes('radiusPageContext'), false)
      writeFileSync(join(runDir, `boot-${caseId}.png`), await capturePainted(window))
      // Sample every animation frame, including intermediate React renders.
      await window.webContents.executeJavaScript(`window.__controlFrames=[];window.__controlProbe=true;
        (function sample(){if(!window.__controlProbe)return;window.__controlFrames.push(${rect});requestAnimationFrame(sample)})()`);
      if (dismissBeforeHydration) {
        await window.webContents.executeJavaScript('document.querySelector("[data-attachment-card] button").click()')
        await waitFor(() => window.webContents.executeJavaScript('!document.querySelector("[data-attachment-card]")'), 'remove page context')
      }
      try {
        await waitFor(() => window.webContents.executeJavaScript('Boolean(document.querySelector("#app .ProseMirror")) && !document.getElementById("radius-chat-boot-shell")'), 'production hydration')
      } catch (error) {
        report.dom = await window.webContents.executeJavaScript('document.body.innerHTML.slice(-8000)')
        throw error
      }
      const hydrated = await window.webContents.executeJavaScript(rect)
      assert.ok(hydrated.projectLabel?.includes(workspace.projectLabel), 'hydration must retain the workspace seed before the first host snapshot')
      for (const control of ['projectIcon','branchIcon','modelIcon']) {
        assert.deepEqual(hydrated[control],initial[control],`${caseId}: page updates must preserve the ${control}`)
      }
      assert.equal(hydrated.branch, initial.branch)
      assert.equal(hydrated.banner, initial.banner)
      assert.equal(hydrated.start, true, 'fresh chat must not move from bottom to center after a host snapshot')
      if (dismissBeforeHydration) {
        assert.equal(hydrated.card, null, 'removal survives delayed metadata')
      } else if (pageContext) {
        assert.equal(hydrated.title, initial.title)
        for (const dimension of ['x', 'y', 'width', 'height']) {
          assert.ok(Math.abs(initial.card[dimension] - hydrated.card[dimension]) <= 1,
            `card ${dimension} moved: ${JSON.stringify({ initial, hydrated })}`)
        }
      }
      const hydrationFrames = await window.webContents.executeJavaScript('window.__controlFrames.splice(0)')
      for (const frame of hydrationFrames) {
        for (const field of ['projectLabel','branch','projectIcon','branchIcon','modelIcon','model','effort','fast']) assert.deepEqual(frame[field],initial[field],`${caseId}: intermediate hydration ${field}`)
      }
      writeFileSync(join(runDir, `hydrated-${caseId}.png`), await capturePainted(window))
      assert.equal(window.isVisible(), false)
      // The real bridge publishes this empty successful reset before its tab
      // attachment resolves. It is not a detached-HEAD result for our project.
      for (const response of [
        {success:true,projectPath:'',currentBranch:null,branches:[]},
        {success:true,projectPath:'/repo/other',currentBranch:'other',branches:[]},
      ]) {
        await window.webContents.executeJavaScript(`window.__emit('project-branches:updated',${JSON.stringify(response)})`)
        await pause(80)
        const view = await window.webContents.executeJavaScript(rect)
        assert.equal(view.branch,initial.branch,`${caseId}: unresolved attachment must ignore unscoped workflow status`)
      }
      // A global default snapshot arriving before the tab's selected runtime
      // must never replace the inherited controls.
      await window.webContents.executeJavaScript(`window.__emit('newtab:global-snapshot',${JSON.stringify({
        skills:[],recentProjects:[],archivedProjects:[],defaultRuntimeSelection:sharedDefaultSeed.runtime.selection,
        piRuntimeModelOverrides:{},agentHarnessRuntimeCatalogs:catalogs,agentHarnessModelCatalogs:{}
      })})`)
      await pause(80)
      const afterGlobal = await window.webContents.executeJavaScript(rect)
      for (const field of ['model','effort','fast']) assert.equal(afterGlobal[field],initial[field],`global defaults replaced inherited ${field}`)
      if (!pageContext && !claudeAlias) {
        await window.webContents.executeJavaScript(`document.querySelector('#app .t3-speed-trigger').click()`)
        await pause(80)
        const selectionCommand = await window.webContents.executeJavaScript(`window.__commands.filter(x=>x.payload?.type==='select-start-runtime').at(-1)`)
        assert.ok(selectionCommand, 'unsubmitted draft choices must reach the host before a split shortcut')
        assert.equal(selectionCommand.payload.runtime.model,runtime.model)
        assert.equal(selectionCommand.payload.runtime.intelligenceLevel,runtime.intelligenceLevel)
        assert.equal(selectionCommand.payload.runtime.speed,'standard')
        await window.webContents.executeJavaScript(`document.querySelector('#app .t3-speed-trigger').click()`)
        await pause(80)
      }
      const stages = []
      let priorBranch = hydrated.branch
      const stage = async (name, git, expectedBranch, project = workspace) => {
        await window.webContents.executeJavaScript('window.__controlFrames=[]')
        const snapshot = { route: { chatId: seed.chatId, exists:true,label:'New Chat' },
          runtime: {...runtime,revision:2},
          composer:{draft:'',queuedMessages:[]},session:{isStreaming:false,messages:[],messageCount:0},
          surface:{project,git} }
        await window.webContents.executeJavaScript(`window.__emit('chat:snapshot',${JSON.stringify(snapshot)})`)
        report.hostSnapshotsDelivered++
        await pause(80)
        const view=await window.webContents.executeJavaScript(rect)
        const presentedFrames = await window.webContents.executeJavaScript('window.__controlFrames.splice(0)')
        for (const frame of presentedFrames) {
          for (const field of ['model','effort','fast','modelIcon']) assert.deepEqual(frame[field],initial[field],`${caseId}/${name}: runtime ${field} regressed`)
          assert.ok([priorBranch,expectedBranch].includes(frame.branch),`${caseId}/${name}: transient branch ${frame.branch}`)
          if (project?.projectPath !== '/repo/other') {
            assert.deepEqual(frame.projectIcon,initial.projectIcon,`${caseId}/${name}: transient project icon`)
            assert.deepEqual(frame.branchIcon,initial.branchIcon,`${caseId}/${name}: transient branch icon`)
          }
        }
        priorBranch = expectedBranch
        stages.push({name,presentedFrames:presentedFrames.length,...view})
        if (project?.projectPath !== '/repo/other') {
          assert.deepEqual(view.projectIcon,initial.projectIcon,`${caseId}/${name}: project glyph must survive host snapshots`)
          assert.deepEqual(view.branchIcon,initial.branchIcon,`${caseId}/${name}: branch glyph must survive host snapshots`)
        }
        if (view.branch !== expectedBranch) report.regressions.push(`${name}: expected ${expectedBranch}, got ${view.branch}`)
      }
      const ready = {projectPath:workspace.projectPath,currentBranch:initialBranch,defaultBranch:'main',dirtyFileCount:0,branches:[],status:'ready'}
      const placeholder = {projectPath:'__attached__',projectLabel:workspace.projectLabel}
      await stage('empty-first-snapshot',null,initialBranchLabel,null)
      // Real ordering: the git snapshot can be ahead of the tab attachment.
      await stage('git-ready-before-path',ready,initialBranchLabel,placeholder)
      await stage('other-project-ready',{...ready,projectPath:'/repo/other',currentBranch:'other'},initialBranchLabel)
      await stage('current-project-loading',{...ready,status:'loading',currentBranch:null},initialBranchLabel)
      await stage('current-project-ready',ready,initialBranchLabel)
      await stage('confirmed-branch-change',{...ready,currentBranch:'feature/next'},'feature/next')
      await stage('confirmed-detached-head',{...ready,currentBranch:null},'Choose a branch')
      for (const currentBranch of ['feature/workflow', null]) {
        await window.webContents.executeJavaScript(`window.__emit('project-branches:updated',${JSON.stringify({success:true,projectPath:workspace.projectPath,currentBranch,branches:[]})})`)
        await pause(80)
        const view = await window.webContents.executeJavaScript(rect)
        assert.equal(view.branch,currentBranch ?? 'Choose a branch','a scoped workflow response must replace the seed, including detached HEAD')
      }
      await stage('different-project',{...ready,projectPath:'/repo/other',currentBranch:'other'},'other',{projectPath:'/repo/other',projectLabel:'Other',workspaceKind:'project'})
      await window.webContents.executeJavaScript('window.__controlProbe=false')
      report.cases.push({ ...scenario, initial, hydrated, hydrationFrames:hydrationFrames.length, stages })
    } finally { releaseApp(); window.destroy() }
  }
  assert.deepEqual(report.regressions, [], 'creation controls must remain consistent across hydration and staged snapshots')
  report.passed = true
  finish(0)
}).catch(error => { report.error = error.stack; finish(1) })
const timer = setTimeout(() => { report.error = 'timeout'; finish(1) }, 45_000)
function finish(code) { clearTimeout(timer); writeFileSync(join(runDir, 'result.json'), JSON.stringify(report, null, 2)); app.exit(code) }
