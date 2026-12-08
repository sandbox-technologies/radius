import { lstatSync } from 'node:fs'

/** Constant-size fence. All primary-file commits run on main's event loop. */
export function profileSessionFileRevision(path: string): string | null {
  try {
    const stat = lstatSync(path, { bigint: true })
    if (!stat.isFile()) throw Error('Profile session is not a regular file')
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}
