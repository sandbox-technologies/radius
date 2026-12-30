const TITLE_QUOTE_MARKS = new Set(['"', "'", '`'])

/**
 * Removes quote marks left without a partner, such as the closing quote of a
 * phrase whose opening quote was trimmed off. Balanced quotes stay, and so do
 * apostrophes ("doesn't", "users'"): a single quote after a word with no open
 * single quote is never treated as unpaired.
 */
function dropUnpairedQuotes(title: string): string {
  const chars = Array.from(title)
  const open = new Map<string, number>()
  const unpaired = new Set<number>()
  chars.forEach((char, index) => {
    if (!TITLE_QUOTE_MARKS.has(char)) return
    const opensPhrase = index === 0 || /[\s([{]/.test(chars[index - 1])
    const openIndex = open.get(char)
    if (openIndex !== undefined && !opensPhrase) {
      open.delete(char)
    } else if (opensPhrase) {
      if (openIndex !== undefined) unpaired.add(openIndex)
      open.set(char, index)
    } else if (char !== "'") {
      unpaired.add(index)
    }
  })
  open.forEach((index) => unpaired.add(index))
  return unpaired.size === 0 ? title : chars.filter((_, index) => !unpaired.has(index)).join('')
}

const titleGraphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

export function cleanTitle(raw: string, maxLength: number): string | null {
  const title = dropUnpairedQuotes(raw.trim().replace(/^["'`]+|["'`.]+$/g, ''))
    .replace(/\s+/g, ' ')
    .trim()
  if (!title) return null
  if (title.length <= maxLength) return title
  // Cut whole characters so an emoji is never split into a broken half.
  const graphemes = Array.from(titleGraphemes.segment(title), ({ segment }) => segment)
  return graphemes.length > maxLength ? graphemes.slice(0, maxLength).join('').trim() : title
}

export function localConversationTitle(message: string, maxLength = 50): string | null {
  return cleanTitle(message.trim().split(/\s+/, 6).join(' '), maxLength)
}
