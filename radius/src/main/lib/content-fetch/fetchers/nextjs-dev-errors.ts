// Next.js dev error overlay fetcher. When a loopback tab running
// `next dev` shows the error overlay, read the error from the overlay's
// shadow root. The generic page reader cannot: for runtime errors Next
// mounts <nextjs-portal> inside a <script> element, and the reader drops
// script subtrees. With no open overlay this returns a benign VALIDATION
// error, so the adapter falls back to the generic reader.
//
// The page script is read-only: it never clicks, so only the error the
// overlay is showing is read, plus the "N of M" count.

import type { ContentFetchErrorCategory } from './errors.ts'
import { ContentFetchError, parsingError, validationError } from './errors.ts'
import type { ContentFetcher } from './types.ts'
import { execInTab, parseTabWebContentsId } from './webcontents-exec.ts'

const METHOD = 'dom-nextjs-overlay'
const MAX_MESSAGE_CHARS = 2000
const MAX_CODE_FRAME_LINES = 20
const MAX_STACK_FRAMES = 10

type PageNextjsResult =
  | {
      ok: true
      label: string
      message: string
      location?: string
      codeFrame?: string
      stack: string[]
      /** Visible frames in the overlay; `stack` holds at most MAX_STACK_FRAMES. */
      stackTotal?: number
      index?: number
      total?: number
    }
  | {
      ok: false
      category: ContentFetchErrorCategory
      message: string
      isBenign?: boolean
    }

// Reads with textContent, not innerText, so the result does not depend on
// layout (the overlay's innerText loses line breaks while it animates).
// Selectors are Next's own ids and data-nextjs-* attributes; the two class
// names are only used inside a call-stack frame, with a fallback.
export const NEXTJS_OVERLAY_SCRIPT = `
(() => {
  try {
    const clean = (node) => (node?.textContent || '').replace(/\\s+/g, ' ').trim();
    const benign = (message) => JSON.stringify({ ok: false, category: 'VALIDATION', message, isBenign: true });
    const root = document.querySelector('nextjs-portal')?.shadowRoot;
    if (!root) return benign('No Next.js dev overlay on this page');
    const dialog = root.querySelector('[data-nextjs-dialog]');
    if (!dialog) return benign('No open Next.js error overlay');
    const message = clean(root.querySelector('#nextjs__container_errors_desc'));
    if (!message) return benign('Next.js error overlay has no error message');
    const count = (selector) => {
      const value = Number.parseInt(clean(root.querySelector(selector)), 10);
      return Number.isFinite(value) && value > 0 ? value : undefined;
    };
    // Runtime errors render one element per code-frame line; build errors
    // render the whole frame as text in a <pre>.
    const lines = [...dialog.querySelectorAll('[data-nextjs-codeframe-line]')];
    const codeFrame = (lines.length > 0
      ? lines.map((line) => (line.textContent || '').replace(/\\s+$/, '')).join('\\n')
      : dialog.querySelector('[data-nextjs-codeframe] pre')?.textContent || ''
    ).replace(/\\u00a0/g, ' ').replace(/\\s+$/, '');
    const frames = [...dialog.querySelectorAll('[data-nextjs-call-stack-frame]:not([data-nextjs-call-stack-frame-ignored="true"])')];
    const stack = frames
      .slice(0, ${MAX_STACK_FRAMES})
      .map((frame) => {
        const method = clean(frame.querySelector('.call-stack-frame-method-name'));
        const file = clean(frame.querySelector('.call-stack-frame-file'));
        return method && file ? method + ' at ' + file : clean(frame);
      })
      .filter(Boolean);
    return JSON.stringify({
      ok: true,
      label: clean(root.querySelector('#nextjs__container_errors_label')),
      message,
      location: clean(dialog.querySelector('[data-nextjs-codeframe] [data-text]')) || undefined,
      codeFrame: codeFrame || undefined,
      stack,
      stackTotal: frames.length,
      index: count('[data-nextjs-dialog-error-index]'),
      total: count('[data-nextjs-dialog-header-total-count]'),
    });
  } catch (error) {
    return JSON.stringify({
      ok: false,
      category: 'INTERNAL',
      message: error instanceof Error ? error.message : String(error),
    });
  }
})();
`

function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    hostname.endsWith('.localhost')
  )
}

function parsePageResult(raw: string): PageNextjsResult {
  try {
    return JSON.parse(raw) as PageNextjsResult
  } catch {
    return {
      ok: false,
      category: 'PARSING',
      message: 'Failed to parse Next.js overlay extraction result',
      isBenign: true,
    }
  }
}

function errorFromPageResult(result: Extract<PageNextjsResult, { ok: false }>): ContentFetchError {
  const opts = {
    integrationName: nextjsDevErrorsFetcher.name,
    method: METHOD,
    isBenign: result.isBenign,
  }
  if (result.category === 'VALIDATION') return validationError(result.message, opts)
  if (result.category === 'PARSING') return parsingError(result.message, opts)
  return new ContentFetchError(result.category, result.message, opts)
}

function capMessage(message: string): string {
  if (message.length <= MAX_MESSAGE_CHARS) return message
  let cut = message.slice(0, MAX_MESSAGE_CHARS)
  // Don't leave half of a surrogate pair (an emoji, say) before the ellipsis.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1)
  return `${cut}…`
}

// A fence longer than any run of backticks in the code, so source that
// contains ``` (MDX, a string holding markdown) cannot close it early.
function fenceFor(code: string): string {
  const longestRun = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length))
  return '`'.repeat(Math.max(3, longestRun + 1))
}

function formatNextjsMarkdown(result: Extract<PageNextjsResult, { ok: true }>): string {
  const label = result.label.trim().toLowerCase() || 'dev error'
  const count = result.total && result.total > 1 ? ` (${result.index ?? 1} of ${result.total})` : ''
  const blocks = [`# Next.js ${label}${count}`, capMessage(result.message.trim())]

  if (result.location?.trim()) blocks.push(`Location: ${result.location.trim()}`)

  if (result.codeFrame?.trim()) {
    const lines = result.codeFrame.replace(/\s+$/, '').split('\n')
    const shown = lines.slice(0, MAX_CODE_FRAME_LINES)
    if (lines.length > MAX_CODE_FRAME_LINES) shown.push('…')
    const fence = fenceFor(shown.join('\n'))
    blocks.push([`${fence}text`, ...shown, fence].join('\n'))
  }

  if (result.stack.length > 0) {
    const frames = result.stack.slice(0, MAX_STACK_FRAMES).map((frame) => `- ${frame}`)
    const hidden = Math.max(result.stackTotal ?? 0, result.stack.length) - frames.length
    if (hidden > 0) frames.push(`- … ${hidden} more frame${hidden === 1 ? '' : 's'}`)
    blocks.push(['## Call stack', '', ...frames].join('\n'))
  }

  return blocks.filter(Boolean).join('\n\n')
}

export const nextjsDevErrorsFetcher: ContentFetcher = {
  name: 'nextjs-dev-errors',
  version: '1',
  match(url, descriptor) {
    const isWeb = url.protocol === 'http:' || url.protocol === 'https:'
    return isWeb && isLoopbackHost(url.hostname) && Boolean(descriptor.tabId)
  },
  async fetch(ctx) {
    const tabId = parseTabWebContentsId(ctx.descriptor.tabId)
    if (tabId === undefined) {
      return {
        ok: false,
        error: validationError('No tab id was provided for Next.js overlay extraction', {
          integrationName: nextjsDevErrorsFetcher.name,
          method: METHOD,
          isBenign: true,
        }),
      }
    }

    const raw = await execInTab<string>(tabId, NEXTJS_OVERLAY_SCRIPT, ctx.signal)
    const result = parsePageResult(raw)
    if (!result.ok) {
      return { ok: false, error: errorFromPageResult(result) }
    }

    return {
      ok: true,
      content: {
        markdown: formatNextjsMarkdown(result),
        raw,
        mediaType: 'application/json',
      },
      method: METHOD,
    }
  },
}
