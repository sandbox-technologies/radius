import type {
  TranslationShowOfferRequest,
  TranslationShowOfferResponse,
  TranslationSelectionResult,
} from '../../../shared/translation/contracts'

type TranslationPrompt = {
  kind?: string
  origin?: string
  respond?: (response?: unknown) => Promise<void> | void
}

const handledOffers = new WeakSet<TranslationPrompt>()

export function handleSelectionTranslationOffer(
  prompt: TranslationPrompt,
  payload: Record<string, unknown>,
): boolean {
  // Automatic full-page offers retain their existing policy. The native menu
  // sends selectedText and owns partial translation; never call translatePage.
  if (prompt.kind !== 'translation-offer' ||
      typeof payload.selectedText !== 'string' || !payload.selectedText) return false
  if (handledOffers.has(prompt)) return true
  handledOffers.add(prompt)

  const request: TranslationShowOfferRequest = {
    origin: prompt.origin || '',
    pageLanguage: typeof payload.pageLanguage === 'string' ? payload.pageLanguage : '',
    suggestedTarget: typeof payload.suggestedTarget === 'string' ? payload.suggestedTarget : '',
    selectedText: payload.selectedText,
    availableLanguages: Array.isArray(payload.availableLanguages)
      ? payload.availableLanguages.filter((language): language is string => typeof language === 'string')
      : [],
    anchorHint: 'context-menu',
  }
  void (async () => {
    let response: TranslationShowOfferResponse = { action: 'dismiss' }
    try {
      response = await window.browserShell.showTranslationOffer(request)
    } catch {
      console.warn('[translation] selected-text offer could not be shown')
    }
    // Selection requests must not accidentally change page/site preferences.
    await prompt.respond?.(response?.action === 'translate' && response.targetLanguage
      ? { action: 'translate', targetLanguage: response.targetLanguage }
      : { action: 'dismiss' })
  })().catch(() => console.warn('[translation] selected-text prompt is no longer available'))
  return true
}

export function showSelectionTranslationResult(event: Event): void {
  const result = event as Event & Partial<TranslationSelectionResult>
  const translatedText = typeof result.translatedText === 'string' ? result.translatedText : ''
  // A transport success with no translated text is not a successful translation.
  const response: TranslationSelectionResult = {
    success: result.success === true && translatedText.trim().length > 0,
    translatedText,
    targetLanguage: typeof result.targetLanguage === 'string' ? result.targetLanguage : '',
    error: typeof result.error === 'string' ? result.error : undefined,
  }
  void (async () => {
    await window.browserShell.showTranslationSelectionResult(response)
  })().catch(() => console.warn('[translation] selected-text result could not be shown'))
}
