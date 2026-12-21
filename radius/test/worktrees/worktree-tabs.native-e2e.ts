import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { app, BrowserWindow, ipcMain, webContents } from 'electron'

import { createRadiusWorktree, startDeletingRadiusWorktree } from '../../src/main/features/worktrees/worktree-service'
import { setWorkspaceActivityOwners } from '../../src/main/features/worktrees/workspace-activity-owners'
import { browserShellWorktreeTabService, registerWorktreeTabGuards } from '../../src/main/features/worktrees/worktree-tab-service'
import { closeWorktreeTabs } from '../../src/renderer/features/tabs/lib/close-worktree-tabs'
import { WORKTREE_CLOSE_TABS_EVENT, WORKTREE_CLOSE_TABS_RESULT_CHANNEL } from '../../src/shared/worktrees/contracts'

const root = mkdtempSync(path.join(tmpdir(), 'radius-worktree-native-'))
process.env.RADIUS_HOME = path.join(root, 'radius-home')
app.setPath('userData', path.join(root, 'user-data'))
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
const originalWindowCount = 2

async function createWindow(): Promise<BrowserWindow> {
  const window = new BrowserWindow({
    show: false,
    x: Number(process.env.CODEX_VIRTUAL_DISPLAY_BOUNDS_X ?? 0),
    y: Number(process.env.CODEX_VIRTUAL_DISPLAY_BOUNDS_Y ?? 0),
    width: 900,
    height: 700,
    webPreferences: {
      contentviewTag: true,
      nodeIntegration: true,
      contextIsolation: false,
      backgroundThrottling: false,
    },
  })
  window.webContents.on('console-message', (event) => {
    if (event.level === 'error') console.error(event.message)
  })
  await window.loadURL('data:text/html,<html><body><contentview webcontents-only></contentview></body></html>')
  await window.webContents.executeJavaScript(`
    globalThis.closeWorktreeTabs = ${closeWorktreeTabs.toString()};
    globalThis.closeRequests = [];
    globalThis.closeResults = [];
    require('electron').ipcRenderer.on(${JSON.stringify(WORKTREE_CLOSE_TABS_EVENT)}, async (_event, request) => {
      globalThis.closeRequests.push(request);
      if (globalThis.ignoreCloseRequests) return;
      try {
        await globalThis.closeWorktreeTabs(request, {
          snapshot: () => window.webContents.getCurrentWindowSnapshot(),
          close: async (tabIds) => {
            const result = await window.webContents.closeTabs(tabIds, {
              waitForBeforeUnload: false,
              chromePhase: 'fast-if-no-beforeunload',
            });
            globalThis.closeResults.push({ closed: result.closedTabIds, blocked: result.blockedTabIds });
            return result;
          },
          commit: (snapshot) => {
            if (!snapshot.validation.valid) throw new Error(JSON.stringify(snapshot.validation));
          },
        });
        require('electron').ipcRenderer.send(${JSON.stringify(WORKTREE_CLOSE_TABS_RESULT_CHANNEL)}, {
          operationId: request.operationId, nativeClosedAt: Date.now(),
        });
      } catch (error) {
        require('electron').ipcRenderer.send(${JSON.stringify(WORKTREE_CLOSE_TABS_RESULT_CHANNEL)}, {
          operationId: request.operationId, error: String(error),
        });
      }
    });
    window.webContents.createTab({ url: 'data:text/html,survivor', active: true });
    undefined;
  `)
  return window
}

async function run(): Promise<void> {
  await app.whenReady()
  registerWorktreeTabGuards()
  const idle = { stoppedCount: 0, remainingCount: 0 }
  setWorkspaceActivityOwners({
    tabs: browserShellWorktreeTabService,
    setup: { hasActive: () => false, stop: async () => undefined },
    terminal: { hasActiveProject: () => false, stopProject: async () => idle },
    chat: { hasActiveProject: () => false, stopProject: async () => idle },
    projectGit: { hasActiveProjectGitChangeWatch: () => false, closeProjectGitChangeWatches: async () => 0 },
  })
  const first = await createWindow()
  const second = await createWindow()
  const baselineContents = webContents.getAllWebContents().length
  const baselineListeners = ipcMain.listenerCount(WORKTREE_CLOSE_TABS_RESULT_CHANNEL)
  const repository = path.join(root, 'repository')
  execFileSync('git', ['init', repository])
  execFileSync('git', ['-C', repository, 'config', 'user.name', 'Radius Test'])
  execFileSync('git', ['-C', repository, 'config', 'user.email', 'radius-test@example.com'])
  writeFileSync(path.join(repository, 'tracked.txt'), 'initial\n')
  execFileSync('git', ['-C', repository, 'add', '.'])
  execFileSync('git', ['-C', repository, 'commit', '-m', 'initial', '--no-gpg-sign'])
  const timings: { tabs: number; nativeCloseAckMs: number | null; totalDeletionMs: number }[] = []
  for (let iteration = 0; iteration < 5; iteration += 1) {
    const created = await createRadiusWorktree({ sourceProjectPath: repository, label: `Native ${iteration}` })
    assert.equal(created.success, true)
    if (!created.success) throw new Error(created.error)
    const workspace = created.workspace
    const scope = { workspaceId: workspace.id, rootPath: workspace.rootPath }
    const metadata = { radius: { tabExtras: { ...scope, projectPath: scope.rootPath, workspaceKind: 'worktree' } } }
    const group = { radius: { group: {
      id: `worktree-${iteration}`, name: 'Worktree', kind: 'project-chat', workspaceKind: 'worktree',
      projectId: `project:${encodeURIComponent(scope.rootPath)}`,
    } } }
    const windows = [first, second]
    if (iteration === 3) windows.push(await createWindow())
    for (const window of windows) {
      console.log(`Cycle ${iteration}: creating workspace tabs in window ${window.id}`)
      await window.webContents.executeJavaScript(`
        (() => {
          const namespace = window.webContents;
          const owned = Array.from({ length: 8 }, () => namespace.createTab({
            url: 'data:text/html,workspace', metadata: ${JSON.stringify(metadata)}, active: false,
          }));
          const grouped = namespace.groupTabs(owned.slice(0, 6), { title: 'Worktree' });
          namespace.updateTabGroup(grouped, { metadata: ${JSON.stringify(group)} });
          namespace.splitTabs(owned[0], owned[1], { direction: 'right' });
          const survivor = namespace.getCurrentWindowSnapshot().ids.find((tabId) => !owned.some((tab) => tab.id === tabId));
          namespace.splitTabs(survivor, owned[6], { direction: 'right' });
          namespace.activateTab(owned[0]);
          globalThis.lastOwned = owned.map((handle) => handle.id);
          globalThis.closeRequests = [];
          globalThis.closeResults = [];
          undefined;
        })();
      `)
    }
    if (iteration === 3) {
      await windows[2].webContents.executeJavaScript(`
        window.webContents.closeTabs(window.webContents.getCurrentWindowSnapshot().ids.filter(
          (tabId) => !globalThis.lastOwned.includes(tabId)
        ), { chromePhase: 'fast-if-no-beforeunload' }).then(() => undefined);
      `)
    }
    if (iteration === 2) {
      const target = first.getBrowserTabs().find((tab) => tab.url.includes('workspace'))
      assert.ok(target)
      const guest = first.getBrowserTab(target.id)?.webContents
      assert.ok(guest)
      await guest.executeJavaScript(`window.onbeforeunload = (event) => { event.preventDefault(); event.returnValue = ''; }; undefined`)
    }
    if (iteration === 4) await second.webContents.executeJavaScript('globalThis.ignoreCloseRequests = true')
    const nativeClosedAt = new Map<number, number>()
    const onAck = (event: Electron.IpcMainEvent, result: { nativeClosedAt?: number }) => {
      if (typeof result.nativeClosedAt === 'number') nativeClosedAt.set(event.sender.id, result.nativeClosedAt)
    }
    ipcMain.on(WORKTREE_CLOSE_TABS_RESULT_CHANNEL, onAck)
    const started = performance.now()
    const startedWallTime = Date.now()
    const deletion = startDeletingRadiusWorktree(scope)
    assert.equal(deletion.response.success, true)
    const result = await deletion.completion
    ipcMain.removeListener(WORKTREE_CLOSE_TABS_RESULT_CHANNEL, onAck)
    assert.equal(result?.success, true, JSON.stringify(result))
    timings.push({
      tabs: windows.length * 8,
      nativeCloseAckMs: nativeClosedAt.size === windows.length ? Math.max(...nativeClosedAt.values()) - startedWallTime : null,
      totalDeletionMs: performance.now() - started,
    })
    assert.equal(existsSync(workspace.rootPath), false)
    assert.equal(browserShellWorktreeTabService.hasActive(scope), false)
    assert.equal(ipcMain.listenerCount(WORKTREE_CLOSE_TABS_RESULT_CHANNEL), baselineListeners)
    assert.equal(BrowserWindow.getAllWindows().length, originalWindowCount)
    for (const window of [first, second]) {
      const snapshot = await window.webContents.executeJavaScript(`
        (() => {
          const snapshot = window.webContents.getCurrentWindowSnapshot();
          return {
            ids: snapshot.ids, groups: snapshot.groups, layout: snapshot.layout,
            activeTabId: snapshot.activeTabId, validation: snapshot.validation,
            requests: globalThis.closeRequests.map((request) => request.tabIds),
          };
        })()
      `)
      assert.equal(snapshot.ids.length, 1)
      assert.equal(snapshot.activeTabId, snapshot.ids[0])
      assert.equal(snapshot.validation.valid, true, JSON.stringify(snapshot.validation))
      assert.equal(snapshot.groups.length, 0)
      assert.equal(snapshot.requests.filter((ids: number[]) => ids.length > 0).length, 1)
    }
    assert.equal(webContents.getAllWebContents().length, baselineContents)
    if (iteration === 2) {
      const results = await first.webContents.executeJavaScript('globalThis.closeResults')
      assert.ok(results.some((result: { blocked: number[] }) => result.blocked.length > 0))
    }
    console.log(`Cycle ${iteration}: creating a late grouped tab`)
    const requestCountBeforeLateTab = await first.webContents.executeJavaScript('globalThis.closeRequests.length')
    await first.webContents.executeJavaScript(`
      (() => {
        const namespace = window.webContents;
        namespace.createTab({
          url: 'data:text/html,late', metadata: ${JSON.stringify(metadata)}, active: false,
          group: { title: 'Late worktree', metadata: ${JSON.stringify(group)} },
        });
      })();
    `)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal((first.getBrowserTabs()).length, 1)
    assert.equal(first.getBrowserTabGroups().length, 0)
    assert.equal(webContents.getAllWebContents().length, baselineContents)
    assert.ok(await first.webContents.executeJavaScript('globalThis.closeRequests.length') > requestCountBeforeLateTab)
    assert.equal(ipcMain.listenerCount(WORKTREE_CLOSE_TABS_RESULT_CHANNEL), baselineListeners)
  }
  console.log(JSON.stringify({ ok: true, cycles: timings.length, timings, baselineContents }))
}

const timeout = setTimeout(() => { console.error('Native deletion test timed out'); app.exit(1) }, 45_000)
void run().then(() => {
  clearTimeout(timeout)
  for (const window of BrowserWindow.getAllWindows()) window.destroy()
  rmSync(root, { recursive: true, force: true })
  app.exit(0)
}, (error) => {
  clearTimeout(timeout)
  console.error(error)
  for (const window of BrowserWindow.getAllWindows()) window.destroy()
  rmSync(root, { recursive: true, force: true })
  app.exit(1)
})
