import { createContentFetchRuntime } from './content-fetch-runtime-core'
import { setContentFetchAdmission } from './content-fetch-admission'

const runtime = createContentFetchRuntime(() => import('./content-fetch-integrations'))
let installed = false

export function installContentFetchRuntime(): void {
  if (installed) return
  installed = true
  setContentFetchAdmission(runtime.run)
}

export const closeContentFetchRuntime = runtime.close
