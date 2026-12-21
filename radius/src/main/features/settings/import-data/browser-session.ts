import type { BrowserImportWizardOptions } from '../../profiles/import/browser-import-dialog'
import type { BrowserImportOutcome } from './browser-import-outcome'

let running = false

/** Settings and chat share one standalone native picker. */
export async function runSettingsBrowserImport(options: BrowserImportWizardOptions = {}): Promise<BrowserImportOutcome> {
  if (running) throw new Error('Another browser import is already open.')
  running = true
  try {
    const { runBrowserImportWizardWithOutcome } = await import('../../profiles/import/browser-import-dialog')
    return (await runBrowserImportWizardWithOutcome(options)).outcome
  } finally {
    running = false
  }
}
