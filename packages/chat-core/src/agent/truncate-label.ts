const labelGraphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * Shortens a label to at most `maxLength` characters, ending in `ellipsis`.
 * Counts and cuts whole characters (grapheme clusters), so an emoji at the
 * cut is never split into a broken half.
 */
export function truncateLabel(text: string, maxLength: number, ellipsis: string): string {
  if (text.length <= maxLength) return text
  const graphemes = Array.from(labelGraphemes.segment(text), ({ segment }) => segment)
  if (graphemes.length <= maxLength) return text
  return `${graphemes.slice(0, maxLength - ellipsis.length).join('')}${ellipsis}`
}
