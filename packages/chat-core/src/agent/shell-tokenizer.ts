export type ShellWord = { value: string; quoted: boolean; dynamic?: boolean }
export type ShellRedirect = { operator: string; target?: ShellWord }
export type ShellSegment = { words: ShellWord[]; redirects: ShellRedirect[] }

const MAX_COMMAND_LENGTH = 64 * 1024
const MAX_SEGMENTS = 128
const MAX_WORDS = 2048
const MAX_SUBSTITUTION_DEPTH = 32
const SEPARATORS = ';|&()'

// Skip substitutions as opaque arguments, so a later literal word survives
// but commands inside $(...) or backticks never become display candidates.
function substitutionEnd(command: string, start: number): number | undefined {
  const backtick = command[start] === '`'
  let depth = 1
  let quote = ''
  for (let index = start + (backtick ? 1 : 2); index < command.length; index++) {
    const char = command[index]
    if (char === '\\') { index++; continue }
    if (backtick) {
      if (char === '`') return index + 1
    } else if (quote) {
      if (char === quote) quote = ''
    } else if (char === '"' || char === "'" || char === '`') {
      quote = char
    } else if (char === '(') {
      if (++depth > MAX_SUBSTITUTION_DEPTH) return undefined
    } else if (char === ')' && --depth === 0) {
      return index + 1
    }
  }
  return undefined
}

function isWordEnd(char: string): boolean {
  return /\s/.test(char) || SEPARATORS.includes(char)
}

function isRedirectChar(char: string): boolean {
  return char === '<' || char === '>'
}

/**
 * splits a shell command into segments of words and redirects, for display only:
 * nothing is expanded or run. scanning stops at heredoc data, and oversized or
 * unclosed input returns null so callers fall back to a generic label.
 */
export function tokenizeShell(command: string): ShellSegment[] | null {
  if (command.length > MAX_COMMAND_LENGTH) return null
  const segments: ShellSegment[] = []
  let segment: ShellSegment = { words: [], redirects: [] }
  let wordCount = 0
  let index = 0

  const endSegment = () => {
    if (segment.words.length || segment.redirects.length) segments.push(segment)
    segment = { words: [], redirects: [] }
  }

  // reads one word starting at `index`, or returns null on unclosed quotes
  const readWord = (): ShellWord | null => {
    let value = ''
    let quoted = false
    let dynamic = false
    while (index < command.length && !isWordEnd(command[index]) && !isRedirectChar(command[index])) {
      const char = command[index++]
      if (char === '`' || (char === '$' && command[index] === '(')) {
        const end = substitutionEnd(command, index - 1)
        if (end === undefined) return null
        value += command.slice(index - 1, end)
        dynamic = true
        index = end
      } else if (char === '\\') {
        if (index === command.length) return null
        const next = command[index++]
        if (next !== '\n') value += next
      } else if (char === '"' || char === "'") {
        quoted = true
        while (index < command.length && command[index] !== char) {
          const next = command[index++]
          if (char === '"' && next === '\\' && /["\\$`\n]/.test(command[index] ?? '')) {
            const escaped = command[index++]
            if (escaped !== '\n') value += escaped
          } else {
            value += next
          }
        }
        if (index === command.length) return null
        index++
      } else {
        value += char
      }
    }
    return { value, quoted, dynamic }
  }

  // reads `<`, `>`, `>>`, `>|`, `<>`, `>&` and `<&`, after an optional fd like `2` or `&`
  const readRedirect = (prefix: string): ShellRedirect | null => {
    let operator = prefix + command[index++]
    const next = command[index]
    if (next === '>' || next === '&' || next === '|') {
      operator += next
      index++
    }
    while (index < command.length && /[ \t]/.test(command[index])) index++
    if (index === command.length || isWordEnd(command[index]) || isRedirectChar(command[index])) return { operator }
    const target = readWord()
    return target ? { operator, target } : null
  }

  while (index < command.length) {
    const char = command[index]
    if (command.startsWith('<<', index)) break
    if (command.startsWith('&>', index)) {
      index++
      const redirect = readRedirect('&')
      if (!redirect) return null
      segment.redirects.push(redirect)
      continue
    }
    if (char === '\n' || SEPARATORS.includes(char)) {
      endSegment()
      if (segments.length > MAX_SEGMENTS) return null
      index++
      continue
    }
    if (/\s/.test(char)) { index++; continue }
    if (char === '#') {
      while (index < command.length && command[index] !== '\n') index++
      continue
    }
    if (isRedirectChar(char)) {
      const redirect = readRedirect('')
      if (!redirect) return null
      segment.redirects.push(redirect)
      continue
    }
    const word = readWord()
    if (!word) return null
    const heredocNext = command.startsWith('<<', index)
    // an fd number right before `<` or `>` belongs to the redirect, as in `2>/dev/null`
    if (!heredocNext && isRedirectChar(command[index] ?? '') && /^\d+$/.test(word.value) && !word.quoted) {
      const redirect = readRedirect(word.value)
      if (!redirect) return null
      segment.redirects.push(redirect)
      continue
    }
    if (word.value || word.quoted) segment.words.push(word)
    if (++wordCount > MAX_WORDS) return null
    if (heredocNext) break
  }
  endSegment()
  return segments
}
