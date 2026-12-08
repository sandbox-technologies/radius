import type { OmnibarOverlaySuggestion } from '@shared/omnibar-overlay/contracts'
import type { BrowserShellListWorkspaceFilesRequest, BrowserShellListWorkspaceFilesResponse } from '@shared/files/contracts'
import { parseFilePickerQuery, prepareFilePickerQuery, scorePreparedFilePickerPath } from '@shared/files/file-picker'
import { buildRadiusCoreFileViewerPageUrl, parseFileViewerPageUrl } from '@shared/internal-pages/urls'
import type { TabGroup } from '@shared/tabs/tab-group-observation'
import type { BrowserShellTabExtras } from '@shared/tabs/tab-extras'
import type { OmnibarTabCommands } from './default-actions'

import type { OmniboxSubactions as RendererOmniboxSubactions } from '@shared/navigation/omnibox/subactions'
export type { OmniboxSubactions as RendererOmniboxSubactions } from '@shared/navigation/omnibox/subactions'

export interface FilePickerTabs extends Pick<OmnibarTabCommands, 'tabs' | 'addTab' | 'addTabToGroupRight'> {
  setActiveTab(id: number, options: { focus: 'page'; forceFocus: true }): unknown
  loadAddress(url: string, options: { tabId: number }): unknown
}

export interface FilePickerWorkspace {
  rootPath: string
  label: string
  groupId?: string
  extras?: BrowserShellTabExtras
}

const DIRECT_FILES_PREFIX = 'files:'
const fileSearchPlaceholder = (rootPath: string) => `Search files in ${rootPath}…`

export function filePickerAction(promptId: string, workspaces: readonly FilePickerWorkspace[] = []): OmnibarOverlaySuggestion {
  const onlyWorkspace = workspaces.length === 1 ? workspaces[0] : undefined
  return { id: `${promptId}:command:files.picker`, actionId: 'files.picker', type: 'radius-command',
    title: 'Open File Picker', actionKeywords: ['files', 'open', 'quick open', 'project', 'worktree'],
    // One native stack entry skips the chooser entirely, so Back returns to
    // Actions. Bind the root into that entry rather than retargeting on typing.
    subaction: { id: onlyWorkspace ? `${DIRECT_FILES_PREFIX}${encodeURIComponent(onlyWorkspace.rootPath)}` : 'files',
      label: 'Files', placeholder: onlyWorkspace ? fileSearchPlaceholder(onlyWorkspace.rootPath) : 'Choose an open project or worktree…' },
    affordance: '›', url: '', allowedToBeDefaultMatch: true }
}

const normalizeRoot = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
export function openFilePickerWorkspaces(
  tabs: { tabs: readonly { tabId: number }[]; tabGroups: readonly Pick<TabGroup, 'id' | 'projectId' | 'tabIds'>[];
    tabGroupSections: readonly Pick<TabGroup, 'id' | 'projectId' | 'tabIds'>[] },
  projects: Readonly<Record<string, { rootPath: string; label: string; kind?: BrowserShellTabExtras['workspaceKind']; workspaceId?: string; sourceProjectPath?: string }>>,
  readExtras: (id: number) => BrowserShellTabExtras | undefined,
): FilePickerWorkspace[] {
  const roots = new Map<string, FilePickerWorkspace>()
  for (const group of [...tabs.tabGroups, ...tabs.tabGroupSections]) {
    const project = group.projectId ? projects[group.projectId] : undefined
    if (!project?.rootPath) continue
    const rootPath = normalizeRoot(project.rootPath)
    roots.set(rootPath, { rootPath, label: project.label, groupId: group.id,
      extras: { projectPath: rootPath, persistenceRootPath: rootPath, projectLabel: project.label,
        workspaceKind: project.kind, workspaceId: project.workspaceId, sourceProjectPath: project.sourceProjectPath } })
  }
  for (const tab of tabs.tabs) {
    const extras = readExtras(tab.tabId)
    if (!extras?.projectPath) continue
    const rootPath = normalizeRoot(extras.projectPath)
    if (roots.has(rootPath)) continue
    const group = tabs.tabGroups.find(group => group.tabIds.includes(tab.tabId))
    roots.set(rootPath, { rootPath, label: extras.projectLabel ?? rootPath.split('/').at(-1) ?? rootPath,
      groupId: group?.id, extras: { projectPath: rootPath, projectLabel: extras.projectLabel,
        persistenceRootPath: extras.persistenceRootPath ?? rootPath, profileId: extras.profileId,
        workspaceId: extras.workspaceId, workspaceKind: extras.workspaceKind, sourceProjectPath: extras.sourceProjectPath } })
  }
  return [...roots.values()]
}

export function createFilePickerSubactions(promptId: string, host: {
  readWorkspaces: () => readonly FilePickerWorkspace[]
  listFiles: (request: BrowserShellListWorkspaceFilesRequest) => Promise<BrowserShellListWorkspaceFilesResponse>
  readTabs: () => FilePickerTabs
  profileKey: () => string
}): RendererOmniboxSubactions {
  const profile = host.profileKey()
  const owned = new Map<string, { workspace: FilePickerWorkspace; file: string; line?: number; column?: number }>()
  let generation = 0
  let disposed = false
  const status = (title: string, detail?: string): OmnibarOverlaySuggestion => ({
    id: `${promptId}:files:status`, title, subtitle: detail, url: '', type: 'radius-subaction-status',
    allowedToBeDefaultMatch: false, actionDisabledReason: title,
  })
  const validProfile = () => {
    if (disposed) throw new Error('The file picker is disposed.')
    if (host.profileKey() !== profile) throw new Error('The profile changed. Reopen File Picker.')
  }
  return {
    dispose() { disposed = true; generation++; owned.clear() },
    async read(request) {
      const current = ++generation
      owned.clear()
      validProfile()
      const entryId = request.path[0]
      const direct = request.path.length === 1 && entryId?.startsWith(DIRECT_FILES_PREFIX)
      if (!direct && (entryId !== 'files' || request.path.length > 2)) return [status('Unknown subaction')]
      const workspaces = host.readWorkspaces()
      if (!direct && request.path.length === 1) {
        const query = prepareFilePickerQuery(request.query)
        const rows = workspaces.filter(workspace => scorePreparedFilePickerPath(workspace.rootPath, query) !== null)
          .map((workspace): OmnibarOverlaySuggestion => ({
            id: `${promptId}:files:workspace:${encodeURIComponent(workspace.rootPath)}`,
            actionId: 'files.workspace', type: 'radius-command', title: `Open ${workspace.rootPath}`,
            subtitle: workspace.extras?.workspaceKind === 'worktree' ? 'Worktree' : 'Project',
            subaction: { id: workspace.rootPath, label: 'Files', placeholder: fileSearchPlaceholder(workspace.rootPath) },
            url: '', affordance: '›', allowedToBeDefaultMatch: true,
          }))
        return rows.length ? rows : [status(workspaces.length ? 'No matching open projects' : 'No open projects or worktrees', 'Open a project from the sidebar to find its files.')]
      }
      const workspace = workspaces.find(workspace => direct
        ? `${DIRECT_FILES_PREFIX}${encodeURIComponent(workspace.rootPath)}` === entryId
        : workspace.rootPath === request.path[1])
      if (!workspace) return [status('This workspace is no longer open', 'Press Escape to choose another project.')]
      const { query, line, column } = parseFilePickerQuery(request.query)
      const result = await host.listFiles({ rootPath: workspace.rootPath, query, maxFiles: 50 })
      if (current !== generation) return []
      validProfile()
      if (!result.success) return [status('Could not search this workspace', result.error)]
      const rows: OmnibarOverlaySuggestion[] = []
      for (const file of result.files) {
        // Returned paths are data, never executable commands or navigation URLs.
        const prefix = workspace.rootPath === '/' ? '/' : `${workspace.rootPath}/`
        if (!file.absolutePath.startsWith(prefix) || file.path.split(/[\\/]/).includes('..')) continue
        const id = `${promptId}:files:${request.revision}:${encodeURIComponent(file.absolutePath)}`
        owned.set(id, { workspace, file: file.absolutePath, line, column })
        rows.push({ id, actionId: `files.open:${file.path}`, type: 'radius-command',
          title: file.path.split('/').at(-1) ?? file.path, subtitle: file.path,
          url: '', affordance: line ? `:${line}${column ? `:${column}` : ''}` : undefined,
          allowedToBeDefaultMatch: true })
      }
      if (!rows.length) rows.push(status(query ? 'No matching files' : 'No files in this workspace', 'Search by filename or path. Use :line or :line:column to jump.'))
      if (result.truncated) rows.push(status('Workspace index limit reached', 'Some files could not be indexed. Open a smaller project folder.'))
      return rows
    },
    async perform(row) {
      validProfile()
      const selected = owned.get(row.id)
      if (!selected || row.subaction) throw new Error('This file result is no longer available.')
      generation++
      owned.clear()
      const workspace = host.readWorkspaces().find(root => root.rootPath === selected.workspace.rootPath && root.groupId === selected.workspace.groupId)
      if (!workspace) throw new Error('This workspace is no longer open.')
      const tabs = host.readTabs()
      const url = buildRadiusCoreFileViewerPageUrl({ filePath: selected.file, workspacePath: workspace.rootPath,
        line: selected.line, column: selected.column })
      const existing = tabs.tabs.find(tab => {
        const file = parseFileViewerPageUrl(tab.url)
        return file?.filePath === selected.file && file.workspacePath === workspace.rootPath
      })
      if (existing) {
        if (selected.line) await tabs.loadAddress(url, { tabId: existing.tabId })
        await tabs.setActiveTab(existing.tabId, { focus: 'page', forceFocus: true })
      } else {
        const tabId = workspace.groupId
          ? await tabs.addTabToGroupRight(workspace.groupId, url, { tabExtras: workspace.extras })
          : await tabs.addTab(url)
        if (tabId === null) throw new Error('Could not open the file tab.')
        // Creation/grouping can publish selection before the picker releases
        // its native field editor. Explicitly hand off keyboard ownership via
        // the normal ready/overlay-gated tab focus path, not a delayed DOM call.
        await tabs.setActiveTab(tabId, { focus: 'page', forceFocus: true })
      }
    },
  }
}
