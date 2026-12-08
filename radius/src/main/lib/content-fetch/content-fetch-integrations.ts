// Catalog/implementation imports happen only when a real extraction requests
// them. Keep their order: equal-priority extractor registrations are ordered.
import './extractors/index'
import './integrations/index'
import './fetchers/index'
import './pdf/pdf-extractor'
import { installPDFJSBackend } from './pdf/pdfjs-backend'
import { installTesseractOCRBackend, disposeTesseractOCRBackend } from './pdf/tesseract-ocr-backend'

export function install(): void {
  installPDFJSBackend()
  installTesseractOCRBackend()
}

export const dispose = disposeTesseractOCRBackend
