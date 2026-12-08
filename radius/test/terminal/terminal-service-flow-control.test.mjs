import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { Buffer } from 'node:buffer'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')
const root = resolve(import.meta.dirname, '../..')

test('main enforces shared resize ownership and releases backpressure on view closure', async () => {
  // The production service and lease registry execute. Only OS/process and
  // unrelated workspace services are replaced, keeping this test deterministic.
  const session = `
    export const DEFAULT_TERMINAL_INSTANCE_ID='default'; export const sessions=[];
    export class BrowserShellTerminalSession {
      constructor(request,path){this.snapshot={id:'pty-'+sessions.length,state:'running',projectPath:path,cols:80,rows:24};this.pauses=[];this.resizes=[];sessions.push(this)}
      start(){return this.getSnapshot()} getSnapshot(){return {...this.snapshot}} getReplayData(){return ''} getReplayCursor(){return 0}
      resize(request){this.resizes.push(request);Object.assign(this.snapshot,{cols:request.cols,rows:request.rows});return this.getSnapshot()}
      setOutputPaused(value){this.pauses.push(value)} stop(){this.snapshot.state='exited';return this.getSnapshot()}
    }`
  const stubs = {
    'terminal-session.ts': session,
    'project-settings-service': 'export const getProjectSettingsSnapshot=()=>({effective:{scripts:{runScripts:[]}}});',
    'worktree-service': 'export const resolveSourceProjectPathForWorkspace=path=>path;',
    'workspace-activity-guard': 'export const assertWorkspaceActivityAllowed=()=>{}; export const isPathWithinWorkspace=(a,b)=>a===b;',
  }
  const bundled = await build({absWorkingDir:root,bundle:true,write:false,platform:'node',format:'esm',tsconfig:'tsconfig.test.json',
    stdin:{resolveDir:root,contents:`export {BrowserShellTerminalService} from './src/main/lib/terminal/terminal-service.ts';export {sessions} from './src/main/lib/terminal/terminal-session.ts';`},
    plugins:[{name:'isolated-terminal-service',setup(build){
      build.onResolve({filter:/(terminal-session\.ts|project-settings-service|worktree-service|workspace-activity-guard)$/},args=>({path:args.path.split('/').at(-1),namespace:'fixture'}))
      build.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:stubs[args.path],loader:'js'}))
    }}],
  })
  const {BrowserShellTerminalService,sessions}=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)
  const service=new BrowserShellTerminalService()
  const request={projectPath:root,scopeId:'test',conversationId:'test'}
  const start=service.start({...request,ownerId:'dock'}); assert.equal(start.success,true)
  const terminalId=start.snapshot.id
  assert.equal(service.start({...request,ownerId:'popout'}).snapshot.id,terminalId)
  assert.equal(service.resize({terminalId,ownerId:'popout',cols:100,rows:30}).snapshot.cols,80)
  assert.equal(sessions[0].resizes.length,0,'passive non-controlling view cannot resize the shared PTY')
  service.resize({terminalId,ownerId:'popout',cols:100,rows:30,claimControl:true})
  assert.equal(sessions[0].resizes.length,1)
  service.resize({terminalId,ownerId:'dock',cols:40,rows:10})
  assert.equal(sessions[0].resizes.length,1)
  assert.equal(service.resize({terminalId,ownerId:'forged',cols:40,rows:10,claimControl:true}).success,false)
  assert.equal(service.setOutputPaused({terminalId,ownerId:'forged',paused:true}).success,false)
  service.setOutputPaused({terminalId,ownerId:'dock',paused:true})
  service.setOutputPaused({terminalId,ownerId:'popout',paused:true})
  service.setOutputPaused({terminalId,ownerId:'dock',paused:false})
  assert.equal(sessions[0].pauses.at(-1),true)
  service.stop(terminalId,'popout')
  assert.equal(sessions[0].pauses.at(-1),false,'closing the stalled consumer resumes the surviving view')
  assert.equal(service.getSnapshot(terminalId).state,'running')
  assert.equal(sessions[0].resizes.length,2,'handoff restores the surviving pane grid without another renderer event')
  assert.equal(service.getSnapshot(terminalId).cols,40)
  service.resize({terminalId,ownerId:'dock',cols:40,rows:10})
  assert.equal(sessions[0].resizes.length,3,'surviving lease becomes controller')
  service.stop(terminalId,'dock')
  assert.equal(service.getSnapshot(terminalId).state,'exited')
  assert.equal(service.setOutputPaused({terminalId,ownerId:'dock',paused:true}).success,false)
})

test('project-group terminal commands carry the folder through the page URL to PTY spawn cwd', async () => {
  // Execute the real action, URL codec, main service and terminal session.
  // Replace only the PTY boundary and unrelated project-settings side effects.
  const stubs = {
    'node-pty': `export const spawns=[]; export function spawn(command,args,options) {
      spawns.push({cwd:options.cwd,pwd:options.env.PWD,workspace:options.env.RADIUS_WORKSPACE_PATH});
      return {pid:1,onData:()=>({dispose(){}}),onExit:()=>({dispose(){}}),write(){},kill(){}};
    }`,
    'project-settings-service': `export const getProjectSettingsSnapshot=()=>({effective:{git:{baseRef:'main'}}});
      export const getProjectSettingsEnvironment=()=>({});`,
    'worktree-service': 'export const resolveSourceProjectPathForWorkspace=path=>path;',
    'workspace-activity-guard': 'export const assertWorkspaceActivityAllowed=()=>{}; export const isPathWithinWorkspace=(a,b)=>a===b;',
  }
  const bundled = await build({
    absWorkingDir: root, bundle: true, write: false, platform: 'node', format: 'esm', tsconfig: 'tsconfig.test.json',
    stdin: { resolveDir: root, contents: `
      export {omnibarDefaultActionContext,performOmnibarDefaultAction} from './src/renderer/features/navigation/services/renderer-omnibox-default-actions.ts';
      export {createProjectRecord} from './src/renderer/features/chat/lib/chat-project-domain.ts';
      export {parseTerminalPopoutPageUrl} from './src/shared/internal-pages/urls.ts';
      export {BrowserShellTerminalService} from './src/main/lib/terminal/terminal-service.ts';
      export {spawns} from 'node-pty';
    ` },
    plugins: [{ name: 'isolated-terminal-cwd', setup(build) {
      build.onResolve({ filter: /^(node-pty)$|\/(project-settings-service|worktree-service|workspace-activity-guard)$/ },
        args => ({ path: args.path.split('/').at(-1), namespace: 'fixture' }))
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: stubs[args.path], loader: 'js' }))
    } }],
  })
  const { omnibarDefaultActionContext, performOmnibarDefaultAction, createProjectRecord,
    parseTerminalPopoutPageUrl, BrowserShellTerminalService, spawns } = await import(
    `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`,
  )
  const dir = mkdtempSync(join(tmpdir(), 'radius-group-terminal-'))
  try {
    for (const kind of ['project', 'worktree']) for (const mode of ['group', 'group-split', 'split-terminal', 'blank-split']) {
      const folder = join(dir, `${kind} folder`)
      mkdirSync(folder, { recursive: true })
      const project = createProjectRecord(folder, 'Group folder', 1, undefined, {
        kind, workspaceId: kind, ...(kind === 'worktree' ? { sourceProjectPath: dir } : {}),
      })
      const projectActions = {
        readProject: id => id === project.id ? project : undefined,
        readTabExtras: () => undefined,
        attachProject: () => {},
        startChatInCurrentTab: () => assert.fail('must create a terminal'),
      }
      const service = new BrowserShellTerminalService()
      const createTerminal = async url => {
        const payload = parseTerminalPopoutPageUrl(url)
        assert.equal(payload.allowHomeDirectory, false)
        if (mode === 'blank-split') assert.equal(payload.ownerBrowserTabId, 7)
        const started = service.start(payload)
        assert.equal(started.success, true, started.error)
        assert.equal(started.snapshot.cwd, realpathSync(folder))
        assert.deepEqual(spawns.at(-1), {
          cwd: realpathSync(folder), pwd: realpathSync(folder), workspace: realpathSync(folder),
        })
        service.stop(started.snapshot.id)
        return 9
      }
      const tabs = {
        tabs: [{ tabId: 7, url: mode === 'blank-split' ? 'about:blank' : 'https://example.test/' }],
        tabGroups: [{ id: 'group', kind: 'project-chat', projectId: project.id, tabIds: [7] }],
        addTab: () => assert.fail('must stay in the group'),
        addTabToGroupRight: (groupId, url) => { assert.equal(groupId, 'group'); return createTerminal(url) },
        splitTabWithUrl: (url, direction, options) => {
          assert.equal(direction, 'right')
          assert.equal(options.anchorTabId, 7)
          return createTerminal(url)
        },
      }
      const context = omnibarDefaultActionContext(tabs, 7, projectActions.readTabExtras, projectActions.readProject)
      const result = await performOmnibarDefaultAction(mode.startsWith('group') ? 'new-terminal-in-group' : 'new-terminal',
        { ...context, replaceBlankTab: mode === 'blank-split' }, mode === 'group-split' || mode === 'split-terminal', tabs,
        () => `${kind}-${mode}`, async (tabId, url) => {
          assert.equal(mode, 'blank-split')
          assert.equal(tabId, 7)
          await createTerminal(url)
        }, projectActions)
      assert.equal(result, mode === 'blank-split' ? 7 : 9)
    }
    assert.equal(spawns.length, 8)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
