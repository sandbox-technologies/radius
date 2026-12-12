import type { ProjectGitDiffTurnFile } from './project-git-diff-panel-types'

export function turnFilesFromValue(value: ProjectGitDiffTurnFile[] | null | undefined): ProjectGitDiffTurnFile[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((file) => {
    const path = typeof file?.path === 'string' ? file.path.trim() : ''
    if (!path) return []
    const projectPath = typeof file.projectPath === 'string' ? file.projectPath.trim() : ''
    return [{
      path,
      ...(projectPath ? { projectPath } : {}),
      additions: Number.isFinite(file.additions) ? file.additions : 0,
      deletions: Number.isFinite(file.deletions) ? file.deletions : 0,
      ...(typeof file.displayDiffContent === 'string' ? { displayDiffContent: file.displayDiffContent } : {}),
      ...(typeof file.diffContent === 'string' ? { diffContent: file.diffContent } : {}),
      ...(typeof file.firstChangedLine === 'number' && Number.isFinite(file.firstChangedLine)
        ? { firstChangedLine: file.firstChangedLine }
        : {}),
    }]
  })
}
