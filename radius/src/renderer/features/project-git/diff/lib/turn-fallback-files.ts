export function normalizeTurnFilePath(
  value: string | null | undefined,
  targetProjectPath: string,
): string | null {
  const project = targetProjectPath.trim().replace(/\\/g, '/')
  const path = value?.trim().replace(/\\/g, '/') ?? ''
  const prefix = `${project.replace(/\/+$/, '')}/`
  const absolute = /^(?:[A-Za-z]:)?\//.test(path)
  if (absolute && (!project || !path.startsWith(prefix))) return null

  const relative = absolute ? path.slice(prefix.length) : path
  if (!relative || relative === '.' || relative.startsWith('/') || relative.split('/').includes('..')) return null
  return relative
}
