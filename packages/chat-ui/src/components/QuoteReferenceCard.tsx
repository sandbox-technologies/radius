'use client'

import * as React from 'react'
import { LetterText as TextInitial } from 'lucide-react'

import { AttachmentCard } from './AttachmentCard'

type QuoteReferenceCardProps = {
  text: string
  onRemove?: () => void
}

const MAX_DISPLAY_TEXT_LENGTH = 20
// The ellipsis takes one of the 20 places; the start gets the extra one.
const HEAD_LENGTH = Math.ceil((MAX_DISPLAY_TEXT_LENGTH - 1) / 2)
const TAIL_LENGTH = MAX_DISPLAY_TEXT_LENGTH - 1 - HEAD_LENGTH

let graphemeSegmenter: Intl.Segmenter | undefined
const splitGraphemes = (text: string) =>
  Array.from((graphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })).segment(text), part => part.segment)

/** Shortens to at most 20 graphemes with "…" in the middle, keeping whole words at each end when they fit. */
export function middleTruncateText(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  const graphemes = splitGraphemes(normalized)
  if (graphemes.length <= MAX_DISPLAY_TEXT_LENGTH) return normalized

  const words = normalized.split(' ')
  let head = ''
  let headWords = 0
  for (const word of words) {
    const next = head ? `${head} ${word}` : word
    if (splitGraphemes(next).length > HEAD_LENGTH) break
    head = next
    headWords += 1
  }
  let tail = ''
  for (let index = words.length - 1; index >= headWords; index -= 1) {
    const next = tail ? `${words[index]} ${tail}` : words[index]
    if (splitGraphemes(next).length > TAIL_LENGTH) break
    tail = next
  }
  if (head && tail) return `${head}…${tail}`

  return `${graphemes.slice(0, HEAD_LENGTH).join('').trimEnd()}…${graphemes.slice(-TAIL_LENGTH).join('').trimStart()}`
}

export function QuoteReferenceCard({ text, onRemove }: QuoteReferenceCardProps) {
  const displayText = middleTruncateText(text)

  return (
    <AttachmentCard
      title={displayText}
      titleAttribute={text}
      subtitle="Selected Text"
      leading={<TextInitial className="h-4 w-4" strokeWidth={1.6} />}
      leadingClassName="text-neutral-400 dark:text-neutral-500"
      onRemove={onRemove}
      removeLabel="Remove selected text"
    />
  )
}
