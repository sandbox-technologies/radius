import { randomUUID } from 'node:crypto'
import {
  importSources,
  importSourceName,
  type SettingsImportKind,
  type SettingsImportSource,
} from '@shared/settings/import-data'
import type { SettingsImportFlow } from './flow'
import { categorySummaryLines, type BrowserImportOutcome } from './browser-import-outcome'

const routes: Record<SettingsImportKind, string> = {
  browser:
    'Profile data without Spaces. Chromium includes bookmarks, history, passwords, cookies, addresses, cards and extensions. Firefox and Zen include bookmarks and history. Safari uses the supported data in an export.',
  tabs: 'Spaces, pinned and grouped tabs, optional open tabs and website sign-ins. Use this after browser for both profile and Space data.',
  firefox: 'Firefox or Zen bookmarks and history into an existing profile.',
  passwords: 'Saved passwords. Firefox and Zen require a CSV export.',
  bookmarks: 'Bookmarks from an HTML export.',
  autofill: 'Payment cards and addresses.',
  history: 'History from a browser or a JSON or CSV export. Live sources optionally support ongoing updates.',
  extensions: 'Selected extensions from a Chromium browser.',
}

type Dependencies = {
  createFlow: () => SettingsImportFlow
  confirm: (detail: string) => Promise<boolean>
  full: (signal: AbortSignal) => Promise<BrowserImportOutcome>
  refresh: () => void
}
type Plan = {
  id: string
  owner: string
  flow: SettingsImportFlow
  full: boolean
  destinations: ReturnType<SettingsImportFlow['destinations']>
  state:
    | 'ready'
    | 'confirming'
    | 'running'
    | 'stopping'
    | 'stopped'
    | 'cancelled'
    | 'completed'
    | 'partial'
    | 'failed'
    | 'skipped'
  detail?: string
  controller: AbortController
  result?: object
  expiry?: NodeJS.Timeout
}
type Input = Record<string, unknown>
function check(valid: unknown): asserts valid {
  if (!valid) throw new Error('Invalid or expired browser import selection. Review a new plan.')
}
function label(value: string) {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 100)
}
function status(plan: Plan) {
  return {
    planId: plan.id,
    status: plan.state,
    ...plan.result,
    jobs: plan.flow.tasks.map(({ status, outcome }) => ({
      status,
      count: outcome?.count,
      skipped: outcome?.skipped,
      warnings: outcome?.warnings.length,
    })),
  }
}

export function createAgentImports(deps: Dependencies) {
  const plans = new Map<string, Plan>()
  let active: Plan | undefined
  function retain(plan: Plan) {
    clearTimeout(plan.expiry)
    plan.expiry = setTimeout(() => plans.delete(plan.id), 15 * 60_000)
    plan.expiry.unref()
    // Discovery can retain tab snapshots. Bound memory even when the agent
    // abandons a plan without starting it.
    if (!plans.has(plan.id) && plans.size >= 16) {
      const oldest = [...plans.values()].find((p) => p !== active)
      if (oldest) {
        clearTimeout(oldest.expiry)
        plans.delete(oldest.id)
      }
    }
    plans.set(plan.id, plan)
  }

  async function prepare(owner: string, input: Input) {
    const { kind, source, requestAccess } = input
    if (!Object.keys(input).length)
      return {
        workflows: Object.entries(routes).map(([kind, scope]) => ({
          kind,
          scope,
          sources: importSources(kind as SettingsImportKind),
        })),
        full: 'Native combined import including tabs and download history. Omit source and let the user select in Radius.',
        instructions:
          'Use plan with one kind and source. Safari requires a ZIP exported from Safari. For file routes tell the user to choose their export in the Mac picker. For access-required repeat with requestAccess true. Use the returned numbers with browser_import_run. Review status before starting another import.',
      }
    check(Object.keys(input).every((k) => ['kind', 'source', 'requestAccess'].includes(k)))
    check(typeof kind === 'string' && (kind === 'full' || Object.hasOwn(routes, kind)))
    check(requestAccess === undefined || typeof requestAccess === 'boolean')
    const flow = deps.createFlow()
    const full = kind === 'full'
    if (full) check(source === undefined && requestAccess === undefined)
    else {
      check(
        typeof source === 'string' &&
          importSources(kind as SettingsImportKind).includes(source as SettingsImportSource),
      )
      await flow.handle({
        type: 'import-data',
        operation: 'source',
        kind: kind as SettingsImportKind,
        source: source as SettingsImportSource,
      })
      if (flow.accessRequired && requestAccess)
        await flow.handle({ type: 'import-data', operation: 'access' })
      if (flow.accessRequired) return { status: 'access-required' }
      if (flow.stage === 'file' && !source.endsWith('-file'))
        await flow.handle({ type: 'import-data', operation: 'file' })
      if (flow.error) return { status: 'failed' }
      if (flow.stage === 'file' && !flow.file) return { status: 'cancelled' }
      if (!flow.file && !flow.candidates.length) return { status: 'no-matches' }
    }
    const destinations = full || kind === 'tabs' || kind === 'browser' ? [] : flow.destinations()
    const plan: Plan = {
      id: randomUUID(),
      owner,
      flow,
      full,
      destinations,
      state: 'ready',
      controller: new AbortController(),
    }
    retain(plan)
    return {
      planId: plan.id,
      status: plan.state,
      kind,
      source,
      choices: flow.candidates.map((c, i) => ({
        choice: i + 1,
        source: c.source,
        name: label(c.name),
        detail: kind === 'extensions' && c.detail ? label(c.detail) : undefined,
      })),
      destinations: destinations.map((d, i) => ({ destination: i + 1, name: label(d.name) })),
    }
  }

  function select(plan: Plan, input: Input) {
    const { flow, destinations } = plan
    const { choices, destination, includeOpenTabs, keepHistoryUpdated } = input
    check(
      Object.keys(input).every((k) =>
        ['planId', 'choices', 'destination', 'includeOpenTabs', 'keepHistoryUpdated'].includes(k),
      ),
    )
    if (plan.full) {
      check(Object.keys(input).length === 1)
      return
    }
    check(includeOpenTabs === undefined || (flow.kind === 'tabs' && typeof includeOpenTabs === 'boolean'))
    check(
      keepHistoryUpdated === undefined ||
        (flow.kind === 'history' && !flow.file && typeof keepHistoryUpdated === 'boolean'),
    )
    const target =
      typeof destination === 'number' && Number.isInteger(destination)
        ? destinations[destination - 1]
        : undefined
    check(flow.kind === 'browser' || flow.kind === 'tabs' ? destination === undefined : target)
    if (flow.file) check(choices === undefined)
    else {
      check(
        Array.isArray(choices) &&
          choices.length &&
          choices.every((i) => Number.isInteger(i) && flow.candidates[i - 1]),
      )
      flow.selected = new Set(choices.map((i) => flow.candidates[i - 1].id))
      check(
        flow.candidates.filter((c) => flow.selected.has(c.id)).length === choices.length &&
          flow.selected.size === choices.length,
      )
    }
    flow.destination = target?.id ?? ''
    flow.includeOpenTabs = includeOpenTabs !== false
    flow.keepHistoryUpdated = keepHistoryUpdated === true
    const names = flow.candidates.filter((c) => flow.selected.has(c.id)).map((c) => label(c.name))
    plan.detail = [
      importSourceName(flow.source) +
        ' → ' +
        (target ? label(target.name) : 'new or matching Radius profiles'),
      routes[flow.kind],
      flow.file
        ? 'Selected export'
        : names.length + ' selected: ' + names.slice(0, 6).join(', ') + (names.length > 6 ? '…' : ''),
      flow.kind === 'tabs'
        ? flow.includeOpenTabs
          ? 'Include open tabs.'
          : 'Exclude ungrouped, unpinned tabs.'
        : '',
      flow.keepHistoryUpdated ? 'Keep importing new history automatically.' : '',
    ]
      .filter(Boolean)
      .join('\n\n')
  }

  async function run(plan: Plan, retry: boolean, assertActive: () => void) {
    const { flow, controller } = plan
    try {
      if (plan.full) {
        plan.state = 'running'
        const result = await deps.full(controller.signal)
        plan.state = result.status
        // A late cancellation can leave profiles already published.
        if (result.status === 'cancelled' && result.importedProfileIds?.length) {
          plan.state = 'partial'
          plan.result = { profiles: result.importedProfileIds.length }
        }
        if ('warningCount' in result)
          plan.result = {
            profiles: result.importedProfileCount,
            failed: result.failedProfileCount,
            warnings: result.warningCount,
            categories: categorySummaryLines(result.categories ?? []),
            warningReasons: result.warningReasons,
          }
        return
      }
      if (!(await deps.confirm(plan.detail!)) || controller.signal.aborted) {
        plan.state = 'cancelled'
        return
      }
      assertActive()
      // Settings normally falls back to the first destination. A reviewed
      // chat selection must fail closed if that profile vanished or changed.
      if (plan.destinations.length)
        check(
          flow
            .destinations()
            .some(
              (d) =>
                d.id === flow.destination &&
                plan.destinations.some((old) => old.id === d.id && old.name === d.name),
            ),
        )
      plan.state = 'running'
      await flow.handle({ type: 'import-data', operation: retry ? 'retry' : 'start' })
      const tasks = flow.tasks
      plan.state = tasks.some((t) => t.status === 'queued')
        ? 'stopped'
        : !tasks.length || tasks.every((t) => t.status === 'failed')
          ? 'failed'
          : tasks.every((t) => t.status === 'done')
            ? 'completed'
            : 'partial'
    } catch {
      plan.state = 'failed'
    } finally {
      active = undefined
      retain(plan)
      try {
        deps.refresh()
      } catch {
        /* The import outcome is already settled. */
      }
    }
  }

  return async (owner: string, method: string, raw: unknown, assertActive: () => void) => {
    check(owner && raw && typeof raw === 'object' && !Array.isArray(raw))
    const input = raw as Input
    if (method === 'browser_import_plan') return prepare(owner, input)
    const plan = typeof input.planId === 'string' && plans.get(input.planId)
    check(plan && plan.owner === owner)
    const retry = method === 'browser_import_status' && input.action === 'retry'
    if (method === 'browser_import_status') {
      check(Object.keys(input).every((k) => ['planId', 'action'].includes(k)))
      if (input.action === 'stop' && active === plan) {
        plan.state = 'stopping'
        plan.controller.abort()
        await plan.flow.handle({ type: 'import-data', operation: 'stop' })
      }
      if (!retry) {
        check(input.action === undefined || input.action === 'get' || input.action === 'stop')
        return status(plan)
      }
      check(plan.flow.tasks.some((t) => t.status === 'failed' || t.status === 'queued'))
    } else {
      check(method === 'browser_import_run' && plan.state === 'ready')
      select(plan, input)
    }
    if (active) return { status: 'busy' }
    active = plan
    clearTimeout(plan.expiry)
    plan.controller = new AbortController()
    plan.state = 'confirming'
    void run(plan, retry, assertActive)
    return status(plan)
  }
}

let handler: ReturnType<typeof createAgentImports> | undefined
export function registerAgentImports(deps: Dependencies) {
  handler = createAgentImports(deps)
}
export function handleAgentImport(...args: Parameters<ReturnType<typeof createAgentImports>>) {
  if (!handler) throw new Error('Browser imports are unavailable.')
  return handler(...args)
}
