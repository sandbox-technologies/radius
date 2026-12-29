let graphemeSegmenter: Intl.Segmenter | undefined

// Count and cut by grapheme so an emoji is never split or counted twice.
function splitGraphemes(label: string): string[] {
  graphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  return Array.from(graphemeSegmenter.segment(label), part => part.segment)
}

export function truncateProfileSwitcherLabel(label: string, maxLength: number): string {
  if (maxLength <= 0) return ''
  const graphemes = splitGraphemes(label)
  if (graphemes.length <= maxLength) return label
  if (maxLength <= 3) return '.'.repeat(maxLength)

  return `${graphemes.slice(0, maxLength - 3).join('').trimEnd()}...`
}
