type SearchHypothesisId = 'H1' | 'H2' | 'H3' | 'H4'

export function logSearchDebug(
  _hypothesisId: SearchHypothesisId,
  _location: string,
  _message: string,
  _data: Record<string, unknown> = {},
): void {
  // Never log raw omnibox input or suggestion rows.
}

export function logOmniboxKeywordDebug(
  _location: string,
  _message: string,
  _data: Record<string, unknown> = {},
): void {
  // Never log raw omnibox keyword input or suggestion rows.
}

export { describeSearchError } from '@shared/navigation/omnibox/diagnostics'
