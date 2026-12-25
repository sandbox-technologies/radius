const FENCE_LINE = /^([ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?)(`{3,})([^\n]*)$/
// Indentation, then any `>` blockquote markers, then an optional list marker.
const FENCE_CONTAINER_PREFIX = /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?$/
// Every character FENCE_CONTAINER_PREFIX can match.
const CONTAINER_MARKUP_CHARS = ' \t>-*+.)0123456789'

export function normalizeCodeFences(text: string): string {
  return normalizeSegment(text, { openLength: 0 })
}

// Keep just one checkpoint per streaming message. The fence rewrites may
// consume the following line (references, glued prose or list markers), so
// only commit through a complete line that has no fence of its own.
export function createStreamingFenceNormalizer() {
  let source = ''
  let normalized = ''
  const state = { openLength: 0 }
  return (text: string) => {
    if (!text.startsWith(source)) {
      source = normalized = ''
      state.openLength = 0
    }
    if (!source && !text.includes('```')) return text
    const start = source.length
    if (text.length - start >= 512) {
      let end = text.lastIndexOf('\n') + 1
      while (end > start) {
        const line = end === 1 ? 0 : text.lastIndexOf('\n', end - 2) + 1
        if (!text.slice(line, end).includes('```')) break
        end = line
      }
      if (end > start) {
        normalized += normalizeSegment(text.slice(start, end), state)
        source = text.slice(0, end)
      }
    }
    // The incomplete tail is speculative. Corrections and later appends
    // must start from the checkpoint, not its temporary closing-fence state.
    return normalized + normalizeSegment(text.slice(source.length), { ...state })
  }
}

function normalizeSegment(text: string, state: { openLength: number }): string {
  // Every rewrite below anchors on an existing fence; streaming deltas re-run
  // this over the whole message, so skip the six passes for fence-free text.
  if (!text || !text.includes('```')) return text

  let normalized = text.replace(/```\n(\d+:\d+:[^\n`]+)\n/g, (_match, ref) => {
    return '```' + encodeCodeReferenceSpaces(ref) + '\n'
  })

  normalized = normalized.replace(/```(\d+:\d+:[^\n`]+)/g, (_match, ref) => {
    return '```' + encodeCodeReferenceSpaces(ref)
  })

  // Split a fence glued to prose ("Here is code:```ts") onto its own line, but
  // leave fences that only follow indentation, blockquote markers or a list
  // marker: those already open or close a block nested in a list item or quote.
  // Matches come left to right, so walk the text once to track where the
  // current line starts and whether only container markup precedes the match.
  // Slicing back to the line start on every match made long lines quadratic.
  let scanned = 0
  let lineStart = 0
  let markupOnly = true
  normalized = normalized.replace(
    /([^\n`])(```(?:\d+:\d+:[^\n`]+|[a-zA-Z]*))/g,
    (match, before: string, fence: string, offset: number, source: string) => {
      for (; scanned <= offset; scanned++) {
        const char = source[scanned]
        if (char === '\n') {
          lineStart = scanned + 1
          markupOnly = true
        } else if (!CONTAINER_MARKUP_CHARS.includes(char)) {
          markupOnly = false
        }
      }
      // `before` is source[offset], so the prefix runs through it.
      const nested = markupOnly && FENCE_CONTAINER_PREFIX.test(source.slice(lineStart, offset + 1))
      return nested ? match : before + '\n' + fence
    },
  )
  normalized = splitProseAfterClosingFences(normalized, state)
  normalized = normalized.replace(/(```)\n([-*#]|\d+\.)/g, '$1\n\n$2')
  return normalized
}

// Only text after a closing fence can be glued prose; what follows an opening
// fence is its info string or code ("```Python", "```\nHello world").
function splitProseAfterClosingFences(text: string, state: { openLength: number }): string {
  const lines = text.split('\n')
  const out: string[] = []
  let { openLength } = state
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const fence = FENCE_LINE.exec(line)
    if (!fence) {
      out.push(line)
      continue
    }
    const run = fence[2]
    const rest = fence[3]
    if (openLength === 0) {
      // A backtick fence's info string can't contain a backtick, so a line
      // like "```hello``` here." is an inline span, not an opening fence.
      if (!rest.includes('`')) openLength = run.length
      out.push(line)
      continue
    }
    // Inside a block, a fence line with an info string ("```ts") is code. Only
    // a bare fence closes it, or one with prose glued on ("```Then ...").
    if (run.length < openLength || (rest.trim() !== '' && !/^[A-Z]/.test(rest))) {
      out.push(line)
      continue
    }
    openLength = 0
    const head = fence[1] + run
    const next = index + 1 < lines.length ? lines[index + 1] : undefined
    if (/^[A-Z][a-zA-Z]*(\s|$)/.test(rest) && (next !== undefined || /^[A-Z][a-zA-Z]*\s/.test(rest))) {
      out.push(head, '', rest)
    } else if (/^[A-Z]/.test(rest)) {
      out.push(head, rest)
    } else if (rest.trim() === '' && next !== undefined && /^[A-Z][a-zA-Z]*\s/.test(next)) {
      // Keep the line as it was (CRLF or trailing spaces) and give the blank
      // line the same ending.
      out.push(line, line.endsWith('\r') ? '\r' : '')
    } else {
      out.push(line)
    }
  }
  state.openLength = openLength
  return out.join('\n')
}

function encodeCodeReferenceSpaces(infoString: string): string {
  const match = infoString.match(/^(\d+:\d+:)(.+)$/)
  if (!match) return infoString
  return match[1] + match[2].replace(/ /g, '%20')
}

