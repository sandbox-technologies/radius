import type { RadiusReducedFileChange } from '../agent/radius-event-reducer'

export function summarizeFileChanges(fileChanges: RadiusReducedFileChange[]) {
  const paths = new Set<string>()
  let linesAdded = 0
  let linesRemoved = 0
  for (const file of fileChanges) {
    paths.add(file.path)
    linesAdded += file.linesAdded
    linesRemoved += file.linesRemoved
  }
  return {
    filesChanged: paths.size,
    linesAdded,
    linesRemoved,
  }
}
