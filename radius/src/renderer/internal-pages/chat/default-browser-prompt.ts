/**
 * Wrecking ball: new chats show no default-browser banner; it popped in and
 * out as chats were created. One switch for both the static boot shell and
 * the hydrated page, so the two frames cannot disagree. Set to true to
 * restore the banner on start surfaces whose creation seed says visible.
 */
export const DEFAULT_BROWSER_PROMPT_ENABLED: boolean = false
