import { describe, expect, it } from 'vitest'

import { middleTruncateText } from '../QuoteReferenceCard'

const graphemes = (text: string) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].length
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

describe('middleTruncateText', () => {
  it('keeps short text as it is, with whitespace collapsed', () => {
    expect(middleTruncateText('Hello world')).toBe('Hello world')
    expect(middleTruncateText('  twenty  characters\n ok ')).toBe('twenty characters ok')
  })

  it('shortens two long words instead of only swapping the space for an ellipsis', () => {
    const result = middleTruncateText('International Telecommunication')
    expect(result).toContain('…')
    expect(graphemes(result)).toBeLessThanOrEqual(20)
    expect(result.startsWith('Internati')).toBe(true)
    expect(result.endsWith('unication')).toBe(true)
  })

  it('keeps whole words at both ends when they fit', () => {
    expect(middleTruncateText('the quick brown fox jumps over the lazy dog')).toBe('the quick…lazy dog')
  })

  it('cuts one long word in the middle', () => {
    const result = middleTruncateText('Supercalifragilisticexpialidocious')
    expect(result).toBe('Supercalif…lidocious')
    expect(graphemes(result)).toBe(20)
  })

  it('never splits an emoji at either cut point', () => {
    const emoji = '👩‍💻'
    for (let pad = 0; pad < 12; pad += 1) {
      const input = `${'a'.repeat(pad)}${emoji.repeat(8)}${'b'.repeat(pad)}`
      const result = middleTruncateText(input)
      expect(result).not.toMatch(LONE_SURROGATE)
      expect(result.replace(/[a-b…]/g, '').length % emoji.length).toBe(0)
      expect(graphemes(result)).toBeLessThanOrEqual(20)
      expect(result.length).toBeLessThanOrEqual(input.length)
    }
  })
})
