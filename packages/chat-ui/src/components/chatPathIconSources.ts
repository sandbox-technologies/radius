import { fileIconDataUri, projectFolderIconDataUri } from '@inspector/brand-icons/file-icons'

export type ChatPathIconKind = 'file' | 'folder' | 'open-folder' | 'worktree'

export function getChatPathIconSources(path: string, kind: ChatPathIconKind = path.endsWith('/') ? 'folder' : 'file') {
  return kind === 'file'
    ? { src: fileIconDataUri(path), darkImage: `url("${fileIconDataUri(path, 'dark')}")`, kind }
    : { src: projectFolderIconDataUri(kind === 'open-folder'), darkImage: undefined, kind }
}
