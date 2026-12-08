/**
 * Orders native omnibox batches after asynchronous renderer enrichment.
 *
 * Chromium emits several result batches for one input. Mapping favicons makes
 * applying those batches asynchronous, so an older batch can otherwise finish
 * after a newer one and overwrite its default match.
 */
export interface OmniboxBatchGate {
  readonly appliedSeq: number
  readonly trackedInput: string | null
  noteReceived(input: string, seq: number | null): void
  shouldApply(input: string, seq: number | null): boolean
  reset(): void
}

export function createOmniboxBatchGate(): OmniboxBatchGate {
  let trackedInput: string | null = null
  let appliedSeq = -1

  const resetForInput = (input: string): void => {
    trackedInput = input
    appliedSeq = -1
  }

  return {
    get appliedSeq() {
      return appliedSeq
    },
    get trackedInput() {
      return trackedInput
    },
    noteReceived(input: string, _seq: number | null): void {
      if (trackedInput !== input) resetForInput(input)
    },
    shouldApply(input: string, seq: number | null): boolean {
      // Older Electron binaries do not provide ordering metadata.
      if (seq === null) return true
      if (trackedInput !== input || seq <= appliedSeq) return false
      appliedSeq = seq
      return true
    },
    reset(): void {
      trackedInput = null
      appliedSeq = -1
    },
  }
}
