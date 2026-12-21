/** Provider item IDs are local to a run. Length framing also permits IDs
 * containing separators without aliasing a different (run, item) pair. */
export function assistantSegmentKey(runId: string, itemId: string): string {
  return `${runId.length}:${runId}${itemId}`
}
