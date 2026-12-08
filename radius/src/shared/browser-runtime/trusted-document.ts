/** A main-owned session does not grant browser capabilities to arbitrary host navigations. */
export function isWindowSessionDocument(expected: string, candidate: string): boolean {
  try {
    const entry = new URL(expected)
    const document = new URL(candidate)
    return entry.protocol === document.protocol && entry.host === document.host && entry.pathname === document.pathname
  } catch { return false }
}
