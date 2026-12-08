export interface TerminalReplaySnapshot {
  cursor: number
  data: string
}

/** Keeps a bounded terminal tail while preserving an absolute data cursor. */
export class TerminalReplayBuffer {
  private cursor = 0
  private data = ''

  constructor(private readonly maxChars: number) {}

  append(data: string): void {
    if (!data) return
    this.data += data
    this.cursor += data.length
    if (this.data.length > this.maxChars) {
      this.data = this.sliceFrom(this.data.length - this.maxChars)
    }
  }

  snapshot(): TerminalReplaySnapshot {
    return { cursor: this.cursor, data: this.data }
  }

  dataSince(cursor: number): string {
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor >= this.cursor) return ''
    const retainedStartCursor = this.cursor - this.data.length
    // A valid cursor may follow a high surrogate from an earlier live chunk.
    // Preserve the suffix exactly so the existing emulator can finish it.
    return this.data.slice(Math.max(0, cursor - retainedStartCursor))
  }

  private sliceFrom(start: number): string {
    // A fresh/reconnected emulator cannot recover a discarded high surrogate.
    // Drop the incomplete character while keeping the absolute UTF-16 cursor.
    const previous = this.data.charCodeAt(start - 1)
    const next = this.data.charCodeAt(start)
    if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) start++
    return this.data.slice(start)
  }
}
