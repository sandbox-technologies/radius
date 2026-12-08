/**
 * Production PDF text backend using `pdfjs-dist` (legacy Node build).
 * Registered on first content-extraction use via `installPDFJSBackend()`.
 *
 * Mirrors Dia's native `PDFUtilities`: extracts per-page text + per-text-item
 * positions. The position info feeds `pdf-ocr-extractor.sortOCRMultiColumnLayout`
 * heuristics when OCR fallback runs on adjacent pages.
 */

import {
  setPDFTextBackend,
  type PDFPageText,
  type PDFTextBackend,
  type PDFTextItem,
} from './pdf-utilities.ts'
import { tabContextDebugLog } from '../debug-log.ts'

interface PDFJSTextItem {
  str: string
  /** Affine transform: [scaleX, skewX, skewY, scaleY, x, y] in PDF user space. */
  transform?: number[]
  width?: number
  height?: number
  hasEOL?: boolean
}

interface PDFJSTextContent {
  items: PDFJSTextItem[]
}

interface PDFJSPage {
  pageNumber: number
  getTextContent(options?: { includeMarkedContent?: boolean }): Promise<PDFJSTextContent>
}

interface PDFJSDocument {
  numPages: number
  getPage(pageNumber: number): Promise<PDFJSPage>
  destroy(): Promise<void>
}

interface PDFJSLoadingTask {
  promise: Promise<PDFJSDocument>
  destroy?(): Promise<void>
}

interface PDFJSGetDocument {
  (params: { data: Uint8Array; useSystemFonts?: boolean; disableFontFace?: boolean }): PDFJSLoadingTask
}

type PDFJSModule = {
  getDocument: PDFJSGetDocument
  GlobalWorkerOptions?: { workerSrc?: string }
}

let cachedPdfjs: { getDocument: PDFJSGetDocument } | null = null

async function loadPdfJs(): Promise<{ getDocument: PDFJSGetDocument }> {
  if (cachedPdfjs) return cachedPdfjs
  // The legacy build is mandatory in Node — the default ESM entry uses
  // browser-only globals (DOMMatrix, etc.) and crashes on import.
  const mod = await import('pdfjs-dist/legacy/build/pdf.mjs') as PDFJSModule
  // pdfjs-dist 5.x requires a workerSrc even when running in Node — the
  // "fake worker" still loads the worker module via dynamic import. Point
  // at the bundled legacy worker; resolved at runtime via import.meta.
  if (mod.GlobalWorkerOptions) {
    try {
      if (typeof import.meta.resolve === 'function') {
        const workerUrl = await import.meta.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs')
        mod.GlobalWorkerOptions.workerSrc = workerUrl
      } else {
        mod.GlobalWorkerOptions.workerSrc = 'pdfjs-dist/legacy/build/pdf.worker.mjs'
      }
    } catch {
      // Fall back to a guess; pdfjs will surface a clear error if missing.
      mod.GlobalWorkerOptions.workerSrc = 'pdfjs-dist/legacy/build/pdf.worker.mjs'
    }
  }
  cachedPdfjs = { getDocument: mod.getDocument }
  return cachedPdfjs
}

function itemToText(item: PDFJSTextItem): { text: string; eol: boolean } {
  return { text: item.str ?? '', eol: Boolean(item.hasEOL) }
}

function itemToPosition(item: PDFJSTextItem): PDFTextItem | null {
  if (!item.str) return null
  const x = Array.isArray(item.transform) ? Number(item.transform[4]) : 0
  const y = Array.isArray(item.transform) ? Number(item.transform[5]) : 0
  return {
    text: item.str,
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0,
    width: Number.isFinite(item.width) ? item.width : undefined,
    height: Number.isFinite(item.height) ? item.height : undefined,
  }
}

function joinPageItems(items: PDFJSTextItem[]): string {
  // pdf.js doesn't insert spaces between items reliably; we glue with a
  // single space when the previous fragment doesn't already end with
  // whitespace, and add a newline whenever pdf.js says hasEOL.
  let out = ''
  for (const item of items) {
    const { text, eol } = itemToText(item)
    if (!text) continue
    if (out.length > 0 && !/\s$/.test(out) && !text.startsWith(' ')) out += ' '
    out += text
    if (eol) out += '\n'
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

const PDFJS_BACKEND: PDFTextBackend = {
  available: true,
  describe(): string {
    return 'pdfjs-dist legacy backend (worker disabled)'
  },
  async extractText(buffer: Uint8Array): Promise<{ pages: PDFPageText[] }> {
    const pdfjs = await loadPdfJs()
    const loadingTask = pdfjs.getDocument({
      data: buffer,
      useSystemFonts: true,
      disableFontFace: true,
    })
    let doc: PDFJSDocument | null = null
    try {
      doc = await loadingTask.promise
      const pages: PDFPageText[] = []
      for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
        const page = await doc.getPage(pageNumber)
        const content = await page.getTextContent()
        const text = joinPageItems(content.items)
        const items = content.items
          .map((item) => (item ? itemToPosition(item) : null))
          .filter((it): it is PDFTextItem => it !== null)
        pages.push({
          pageNumber,
          text,
          empty: text.trim().length === 0,
          items: items.length > 0 ? items : undefined,
        })
      }
      tabContextDebugLog('[PDF] pdfjs extracted pages=', doc.numPages)
      return { pages }
    } finally {
      if (doc) {
        await doc.destroy().catch(() => undefined)
      } else if (loadingTask.destroy) {
        await loadingTask.destroy().catch(() => undefined)
      }
    }
  },
}

let installed = false

/**
 * Installs the pdfjs-dist text backend. Idempotent; called on first use.
 * Tests that need a different backend should call `setPDFTextBackend` directly.
 */
export function installPDFJSBackend(): void {
  if (installed) return
  setPDFTextBackend(PDFJS_BACKEND)
  installed = true
  tabContextDebugLog('[PDF] pdfjs-dist backend installed')
}

export const __test = {
  joinPageItems,
  itemToPosition,
  reset: (): void => {
    installed = false
    cachedPdfjs = null
  },
}
