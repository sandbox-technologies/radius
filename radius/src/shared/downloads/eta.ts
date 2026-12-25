export function formatDownloadEta(seconds: number): string {
  // Round up once, then split, so a rounded-up 60 carries into the next unit
  // instead of showing "1m 60s" or "1h 60m".
  const totalSeconds = Math.ceil(seconds)
  if (totalSeconds < 60) return `${totalSeconds}s`
  if (totalSeconds < 3600) {
    const mins = Math.floor(totalSeconds / 60)
    const secs = totalSeconds % 60
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
  }
  const totalMinutes = Math.ceil(totalSeconds / 60)
  const hrs = Math.floor(totalMinutes / 60)
  const mins = totalMinutes % 60
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`
}
