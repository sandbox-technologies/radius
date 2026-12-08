import { shell } from 'electron'
import type { ProjectGitOpenFileExternalApp, ProjectGitOpenFileResponse } from '@shared/project-git/contracts'
import { openProjectGitFileWithDependencies, type OpenProjectGitFileOptions } from './open-project-git-file'

/** Native file opening is shared with Settings, not dependent on Git queries. */
export async function openProjectGitFile(rawProjectPath: string, rawFilePath: string,
  requestedApp?: ProjectGitOpenFileExternalApp, options: Partial<OpenProjectGitFileOptions> = {}): Promise<ProjectGitOpenFileResponse> {
  return openProjectGitFileWithDependencies(rawProjectPath, rawFilePath, requestedApp, {
    ...options, openPath: options.openPath ?? ((targetPath: string) => shell.openPath(targetPath)),
  })
}
