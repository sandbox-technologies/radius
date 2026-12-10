import { projectFolderArtwork } from './project-folder.generated.mjs'

const closed = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(projectFolderArtwork.closed)}`
const open = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(projectFolderArtwork.open)}`

/** Stable blue identity; profile accents and selection never recolor folders. */
export function projectFolderIconDataUri(expanded = false): string {
  return expanded ? open : closed
}
