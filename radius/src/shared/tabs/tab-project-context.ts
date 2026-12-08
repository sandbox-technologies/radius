import type { ProjectRecord } from '@shared/workspaces/project-record'
import { projectIdForRootPath, projectLabelForRootPath } from '@shared/workspaces/project-record'
import { isProjectFolderTabGroup, type TabGroup } from '@shared/tabs/tab-group-observation'
import type { BrowserShellTabExtras } from '@shared/tabs/tab-extras'

export type TabProject = Pick<BrowserShellTabExtras,
  'profileId' | 'projectLabel' | 'persistenceRootPath' | 'workspaceKind' | 'workspaceId' | 'sourceProjectPath'> & {
  projectPath: string
}

export function tabProjectFromExtras(extras: BrowserShellTabExtras | undefined): TabProject | undefined {
  const projectPath = extras?.projectPath?.trim()
  return projectPath ? {
    projectPath,
    projectLabel: extras?.projectLabel,
    profileId: extras?.profileId,
    persistenceRootPath: extras?.persistenceRootPath ?? projectPath,
    workspaceKind: extras?.workspaceKind,
    workspaceId: extras?.workspaceId,
    sourceProjectPath: extras?.sourceProjectPath,
  } : undefined
}

function projectRootFromGroupIdentity(projectId: string | undefined): string | undefined {
  if (!projectId?.startsWith('project:')) return undefined
  try {
    const path = decodeURIComponent(projectId.slice('project:'.length))
    // Only accept a canonical absolute folder identity, not an opaque id,
    // malformed URI, relative path, or a user-facing group name.
    if (path.includes('\0') || !(/^(?:\/|[a-z]:\/)/i.test(path)) ||
        projectIdForRootPath(path) !== projectId) return undefined
    return path
  } catch {
    return undefined
  }
}

/** Native membership identifies the group; the project folder owns its cwd.
 * A web tab moved into the group may have no metadata, or a different project. */
export function tabGroupProjectContext(
  group: TabGroup | undefined,
  extras: BrowserShellTabExtras | undefined,
  readProject?: (projectId: string) => ProjectRecord | undefined,
): { groupProjectId?: string; groupProject?: TabProject } {
  if (!group) return {}
  const project = tabProjectFromExtras(extras)
  const groupProjectId = isProjectFolderTabGroup(group) ? group.projectId : undefined
  const folder = groupProjectId ? readProject?.(groupProjectId) : undefined
  const folderPath = folder?.rootPath.trim()
  const matchingProject = project && projectIdForRootPath(project.projectPath) === groupProjectId
    ? project : undefined
  // Group metadata survives session/space restore independently of the chat
  // project cache. Its durable project id already contains the group's cwd.
  // Never substitute another project's extras or Home when that cache is cold.
  const restoredPath = projectRootFromGroupIdentity(groupProjectId)
  const restoredProject: TabProject | undefined = restoredPath ? {
    projectPath: restoredPath,
    projectLabel: projectLabelForRootPath(restoredPath, group.name),
    profileId: extras?.profileId,
    persistenceRootPath: restoredPath,
    workspaceKind: group.workspaceKind,
  } : undefined
  const groupProject = groupProjectId ? (folder && folderPath ? {
    projectPath: folderPath,
    projectLabel: folder.label,
    profileId: extras?.profileId,
    persistenceRootPath: folderPath,
    workspaceKind: folder.kind ?? group.workspaceKind ?? matchingProject?.workspaceKind,
    workspaceId: folder.workspaceId ?? matchingProject?.workspaceId,
    sourceProjectPath: folder.sourceProjectPath ?? matchingProject?.sourceProjectPath,
  } : matchingProject ?? restoredProject) : project
  return {
    ...(groupProject ? { groupProject } : {}),
    // Preserve unresolved folder identity so callers can fail closed, not use Home.
    ...(groupProjectId ? { groupProjectId } : {}),
  }
}
