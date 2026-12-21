import type { HistorySource } from './history'
import { buildImportPlan } from './plan'
import { previewSpaceImport } from './space-import-preview'
import { settingsImportSection, settingsImportRow, settingsImportSourceOptions } from '@shared/settings/import-presentation'
import type {
  NativeSettingsInfoRowSnapshot as Row,
  NativeSettingsPaneSnapshot,
} from '@shared/settings/types'
import {
  importSourceName,
  importSources,
  type SettingsImportAction as Action,
  type SettingsImportKind as Kind,
  type SettingsImportSource as Source,
} from '@shared/settings/import-data'

export type ImportCandidate = {
  id: string
  name: string
  detail?: string
  source: Source
  profilePath: string
  data?: unknown
  selected?: boolean
  color?: string
  icon?: string
  look?: import('@shared/profiles/space-look').SpaceLook
}
export type ImportOutcome = {
  label: string
  count: number
  skipped?: number
  warnings: string[]
  notes?: string[]
  retryable?: boolean
}
export type ImportJob = {
  id: string
  kind: Kind
  candidate: ImportCandidate
  spaces?: ImportCandidate[]
  file?: string
  destination: string
  includeOpenTabs: boolean
  keepHistoryUpdated?: boolean
}
export type ImportTask = {
  job: ImportJob
  status: 'queued' | 'running' | 'done' | 'failed' | 'partial'
  outcome?: ImportOutcome
}
export type ImportFlowDependencies = {
  discover: (kind: Kind, source: Source) => Promise<ImportCandidate[]>
  import: (job: ImportJob) => Promise<ImportOutcome>
  chooseFile: (source: Source) => Promise<string | undefined>
  trash: (path: string) => Promise<void>
  requestAccess?: () => Promise<boolean>
  openSafari: () => Promise<void>
  exportBookmarks: (destination: string) => Promise<boolean>
  destinations: () => Array<{ id: string; name: string }>
  refresh: () => void
  begin?: () => void
  /** Resolves once the current page is on screen. */
  present?: () => Promise<void>
  end?: () => Promise<void>
  historySources?: () => HistorySource[]
  setHistoryEnabled?: (id: string, enabled: boolean) => void
  watchSafari?: (found: (path: string) => void) => () => void
}
export class ImportAccessRequiredError extends Error {
  constructor(readonly candidates: ImportCandidate[]) {
    super('Allow Radius to read Chrome’s profiles.')
  }
}

const titles: Record<Kind, string> = {
  browser: 'Bring your profile',
  tabs: 'Spaces and tabs',
  passwords: 'Passwords',
  autofill: 'Cards and addresses',
  firefox: 'Firefox and Zen',
  bookmarks: 'Bookmarks',
  history: 'Browsing history',
  extensions: 'Extensions',
}
const act = (
  operation: Action['operation'],
  extra: Omit<Action, 'type' | 'operation'> = {},
): Action => ({ type: 'import-data', operation, ...extra })
const button = (
  id: string,
  label: string,
  buttonLabel: string,
  actionPayload: Action,
  extra: Partial<Row> = {},
): Row => ({ id, label, buttonLabel, actionPayload, ...extra })
const group = (id: string, label = ''): Row => ({
  id,
  label,
  kind: 'section-header',
})

/** Public selection first; the only secret-capable boundary is deps.import after Start. */
export class SettingsImportFlow {
  stage: 'home' | 'choose' | 'review' | 'file' | 'results' | 'export' = 'home'
  kind: Kind = 'browser'
  source: Source = 'dia'
  candidates: ImportCandidate[] = []
  selected = new Set<string>()
  destination = ''
  includeOpenTabs = true
  keepHistoryUpdated = false
  file?: string
  error?: string
  accessRequired = false
  busy = false
  tasks: ImportTask[] = []
  private generation = 0
  private stopRequested = false
  private stopWatching?: () => void
  constructor(private deps: ImportFlowDependencies) {}

  /** Settings navigation abandons discovery, while confirmed imports continue. */
  leave(): void {
    this.stopWatching?.()
    this.stopWatching = undefined
    if (this.busy && this.stage === 'review') {
      // Discovery is shared with onboarding. Only invalidate this selection.
      this.generation++
      this.busy = false
      this.stage = 'choose'
      this.error = undefined
      this.deps.refresh()
    }
  }

  private createsProfile(): boolean {
    return this.kind === 'browser' || this.kind === 'tabs'
  }

  destinations() {
    return this.deps.destinations()
  }

  private destinationRow(): Row {
    const options = this.deps.destinations()
    const id = options.some((p) => p.id === this.destination)
      ? this.destination
      : (options[0]?.id ?? '')
    this.destination = id
    return {
      id: 'import-destination',
      label: 'Into',
      value: options.find((p) => p.id === id)?.name ?? 'Choose a profile',
      menuOptions: options.map((p) => ({
        id: p.id,
        label: p.name,
        selected: p.id === id,
        actionPayload: act('destination', { id: p.id }),
      })),
    }
  }
  entryRows(kind: Kind, label: string): Row[] {
    return [
      settingsImportRow(kind, label),
      ...(this.tasks[0]?.job.kind === kind
        ? [button('import-activity', 'Last import', this.busy ? 'View progress…' : 'View…', act('open', { id: 'results', kind }))]
        : []),
    ]
  }

  historyRows(): Row[] {
    return (this.deps.historySources?.() ?? []).map((source) => ({
      id: `history-source-${source.id}`,
      label: source.name,
      description: source.error ?? 'Keep history updated',
      kind: 'checkbox',
      checkboxValue: source.enabled,
      destinationProfileId: source.destination,
      actionPayload: act('history-source', { id: source.id, enabled: !source.enabled }),
    }))
  }

  snapshot(): NativeSettingsPaneSnapshot {
    const rows: Row[] = []
    const discovering = this.busy && this.stage === 'review'
    // Annotate the existing choices, including unchecked ones, instead of
    // repeating the selected candidates in a second read-only list.
    const candidatePreviews = new Map(
      this.kind === 'tabs' && this.stage === 'review' && !discovering && !this.accessRequired && !this.error
        ? previewSpaceImport(buildImportPlan({
          kind: this.kind, candidates: this.candidates,
          selected: new Set(this.candidates.map(candidate => candidate.id)),
          destination: this.destination, includeOpenTabs: this.includeOpenTabs,
        })).spaces.map(space => [space.id, space])
        : [],
    )
    if (discovering) rows.push({
      id: 'import-discovering',
      label: this.kind === 'tabs' ? 'Finding spaces and tabs…' : this.kind === 'extensions' ? 'Finding extensions…' : 'Finding profiles…',
      statusAccessory: 'loading',
    })
    if (this.stage === 'choose' || this.stage === 'home') {
      rows.push({
        id: 'import-pick-source',
        label: 'From',
        value: 'Choose a browser…',
        menuOptions: [
          {
            id: 'choose',
            label: 'Choose a browser…',
            disabled: true,
            selected: true,
            actionPayload: { type: 'noop' },
          },
          ...settingsImportSourceOptions(this.kind),
        ],
      })
    }
    if (this.stage === 'export') {
      rows.push(
        { ...this.destinationRow(), label: 'From' },
        button('import-export-save', '', 'Export…', act('export-bookmarks'), {
          buttonEnabled: !!this.destination,
        }),
      )
    }
    if (this.stage === 'file') {
      if (this.source === 'safari') {
        rows.push({
          id: 'safari-export-guide',
          label: 'Safari File menu: Export Browsing Data to File',
          kind: 'illustration',
        })
        rows.push(
          button(
            'safari-open',
            '1. Export from Safari',
            'Open Safari',
            act('open-safari'),
            { description: 'File → Export Browsing Data to File…' },
          ),
        )
        rows.push(
          button(
            'safari-file',
            '2. Choose the saved ZIP',
            'Choose Export…',
            act('file'),
          ),
        )
      } else {
        if (this.source === 'firefox' || this.source === 'zen')
          rows.push({
            id: 'firefox-export',
            label: 'Export passwords from about:logins',
            description: 'Menu → Export Passwords…',
          })
        rows.push(
          button(
            'import-choose-file',
            this.kind === 'passwords'
              ? 'Password CSV'
              : this.kind === 'bookmarks'
                ? 'Bookmark HTML'
                : 'History JSON or CSV',
            'Choose File…',
            act('file'),
          ),
        )
      }
      if (this.file)
        rows.push({
          id: 'import-file-name',
          label: this.file.split(/[\\/]/).pop() ?? '',
          leadingIcon: 'doc',
        })
    }
    if (this.stage === 'review' && !discovering) {
      if (this.accessRequired)
        rows.push(
          button(
            'import-access',
            'Allow access to Chrome',
            'Allow…',
            act('access'),
          ),
        )
      for (const candidate of this.candidates) {
        const preview = candidatePreviews.get(candidate.id)
        const description = preview ? [
          candidate.detail,
          preview.profileName !== candidate.name ? preview.profileName : undefined,
          preview.counts
            ? `${preview.counts.pinned} pinned · ${preview.counts.other} other · ${preview.counts.groups} ${preview.counts.groups === 1 ? 'group' : 'groups'}`
            : preview.deferred ? 'Preview after unlock' : 'Preview unavailable',
        ].filter(Boolean).join(' · ') : candidate.detail
        rows.push({
          id: `import-select-${candidate.id}`,
          label: candidate.name,
          description,
          kind: 'selection',
          selected: this.selected.has(candidate.id),
          enabled: !this.busy,
          actionPayload: act('select', { id: candidate.id }),
        })
      }
      if (!this.busy && this.error)
        rows.push(
          button(
            'import-discovery-retry',
            'Try reading the browser again',
            'Try Again',
            act('source', { source: this.source, kind: this.kind }),
          ),
        )
      if (
        !this.busy &&
        this.candidates.length === 0 &&
        !this.error &&
        !this.accessRequired
      )
        rows.push({
          id: 'import-empty',
          label: `Nothing to import from ${importSourceName(this.source)}.`,
        })
    }
    if (this.stage === 'file' || (this.stage === 'review' && !discovering && this.candidates.length > 0 && !this.accessRequired && !this.error)) {
      if (!this.createsProfile()) {
        rows.push(group('import-target'))
        rows.push(this.destinationRow())
      }
      if (this.kind === 'history' && this.stage === 'review')
        rows.push({
          id: 'keep-history',
          label: 'Keep history updated',
          kind: 'checkbox',
          checkboxValue: this.keepHistoryUpdated,
          enabled: !this.busy,
          actionPayload: act('keep-history', {
            enabled: !this.keepHistoryUpdated,
          }),
        })
      if (this.kind === 'tabs')
        rows.push({
          id: 'import-tabs-open',
          label: 'Include open tabs',
          kind: 'checkbox',
          checkboxValue: this.includeOpenTabs,
          enabled: !this.busy,
          actionPayload: act('open-tabs', { enabled: !this.includeOpenTabs }),
        })
      if (this.kind === 'tabs') {
        const preview = previewSpaceImport(buildImportPlan({
          kind: this.kind,
          candidates: this.candidates,
          selected: this.selected,
          destination: this.destination,
          includeOpenTabs: this.includeOpenTabs,
        }))
        rows.push({
          id: 'import-space-isolation',
          label: preview.profiles === 1 ? '1 source Profile' : `${preview.profiles} source Profiles`,
          description: 'Spaces keep their source Profile’s website sign-ins. Different Profiles stay separate; importing tabs does not connect a password manager.',
          kind: 'note',
        })
        // The native note renderer displays its label, not its description.
        // Explain preview limits once, without repeating profile/space names.
        const previews = [...candidatePreviews.values()]
        rows.push({
          id: 'import-space-preview-note',
          label: [
            'Spaces keep their source Profile’s website sign-ins. Different Profiles stay separate; importing tabs does not connect a password manager.',
            previews.some(space => space.deferred)
              ? 'Final Spaces and tab counts are read after you approve import and unlock the source.' : undefined,
            previews.some(space => !space.deferred && !space.counts)
              ? 'Some tab counts are unavailable in this preview. This does not mean the source is empty.' : undefined,
            previews.some(space => space.counts)
              ? 'Tab counts are previews; source changes may affect the final result.' : undefined,
          ].filter(Boolean).join(' '),
          kind: 'note',
        })
      }
      if (this.kind === 'extensions')
        rows.push({
          id: 'import-extension-note',
          label: 'Extension settings and sign-ins stay in the old browser.',
          kind: 'note',
        })
      rows.push(
        { ...group('import-confirm'), sectionStyle: 'plain' },
        button('import-start', '', 'Bring In', act('start'), {
          prominent: true,
          buttonEnabled:
            !this.busy &&
            (this.stage === 'file' ? !!this.file : this.selected.size > 0) &&
            (this.createsProfile() || !!this.destination),
        }),
      )
    }
    if (this.stage === 'results') {
      const canRetry = !this.busy && this.tasks.some((task) => task.status === 'failed' || task.status === 'queued')
      const inlineRetry = canRetry && this.tasks.length === 1
      if (this.busy && this.tasks.length > 1) rows.push({
        id: 'import-progress',
        label: `${this.tasks.filter((task) => task.status === 'done' || task.status === 'partial' || task.status === 'failed').length} of ${this.tasks.length} finished`,
      })
      for (const task of this.tasks) {
        const outcome = task.status === 'running' || task.status === 'queued' ? undefined : task.outcome
        rows.push({
          id: `import-result-${task.job.id}`,
          label:
            outcome?.label ??
            task.job.candidate?.name ??
            titles[task.job.kind],
          value: inlineRetry ? undefined :
            task.status === 'queued'
              ? this.busy ? 'Waiting' : undefined
              : task.status === 'running'
                ? 'Bringing in…'
                : task.status === 'failed'
                  ? outcome?.count ? `${outcome.count} added` : undefined
                  : task.status === 'partial'
                    ? outcome?.count ? `${outcome.count} added` : undefined
                    : outcome?.count
                      ? `${outcome.count} added`
                      : outcome?.skipped
                        ? 'Already here'
                        : 'Nothing new',
          description:
            [
              ...(inlineRetry && outcome?.count ? [`${outcome.count} added.`] : []),
              ...(task.status === 'queued' && !this.busy ? ['Not imported yet.'] : []),
              ...(outcome?.warnings ?? []), ...(outcome?.notes ?? []),
            ].join(
              '\n',
            ) || undefined,
          statusAccessory: task.status === 'running' ? 'loading' : task.status === 'done' ? 'success' : 'none',
          reserveStatusAccessory: this.busy || this.tasks.length > 1,
          ...(inlineRetry ? { buttonLabel: 'Try Again', actionPayload: act('retry') } : {}),
        })
      }
      if (this.busy)
        rows.push(
          button(
            'import-stop',
            this.stopRequested ? 'Finishing the current import…' : '',
            this.stopRequested ? 'Stopping…' : 'Stop',
            act('stop'),
            { buttonEnabled: !this.stopRequested },
          ),
        )
      else if (canRetry && !inlineRetry)
        rows.push(
          button(
            'import-retry',
            '',
            'Try Again',
            act('retry'),
          ),
        )
      if (this.canTrash())
        rows.push(
          button(
            'import-cleanup',
            'Remove the unencrypted export',
            'Move to Trash',
            act('trash'),
          ),
        )
      if (!this.busy && !canRetry)
        rows.push(button('import-done', '', 'Done', act('back')))
    }
    if (this.error)
      rows.push({ id: 'import-error', label: this.error, kind: 'note' })
    return {
      id: 'imports',
      parentPaneId: settingsImportSection(this.kind),
      label: 'Bring In',
      title: 'Bring In',
      toolbarLabel: 'Bring In',
      toolbarIcon: this.kind === 'passwords' ? 'key' : this.kind === 'autofill' ? 'creditcard' : 'square.and.arrow.down',
      kind: 'rows',
      introTitle:
        this.stage === 'results'
          ? this.busy
            ? 'Bringing it over…'
            : this.tasks.some((t) => t.status === 'failed' || t.status === 'queued')
              ? titles[this.kind]
              : this.tasks.some((t) => t.status === 'partial')
                ? 'Import finished'
                : 'Import complete'
          : titles[this.kind],
      introDescription: ['home', 'choose'].includes(this.stage) ? '' : `From ${importSourceName(this.source)}`,
      rows,
    }
  }
  private canTrash(): boolean {
    return (
      !this.busy &&
      !!this.file &&
      (this.source === 'safari' || this.kind === 'passwords') &&
      this.tasks.length > 0 &&
      this.tasks.every((t) => t.status === 'done')
    )
  }
  async handle(action: Action): Promise<void> {
    if (action.operation === 'stop') {
      this.stopRequested = true
      this.deps.refresh()
      return
    }
    if (action.operation === 'back' && this.busy && this.stage === 'review') {
      this.leave()
      return
    }
    if (this.busy) return
    if (action.operation === 'start' && (this.accessRequired || (this.stage === 'review' && this.error))) return
    this.error = undefined
    if ((action.operation === 'open' || action.operation === 'source') && action.profileId) {
      if (this.deps.destinations().some((profile) => profile.id === action.profileId))
        this.destination = action.profileId
    }
    switch (action.operation) {
      case 'open':
        this.stopWatching?.()
        this.stopWatching = undefined
        this.stage =
          action.id === 'results'
            ? 'results'
            : action.id === 'export'
              ? 'export'
              : action.kind
                ? 'choose'
                : 'home'
        if (action.id === 'results' && this.tasks[0]) {
          const job = this.tasks[0].job
          this.kind = job.kind
          this.source = job.candidate.source
          this.file = job.file
          this.destination = job.destination
        } else if (action.kind) this.kind = action.kind
        break
      case 'back':
        this.stopWatching?.()
        this.stopWatching = undefined
        this.stage = 'home'
        this.generation++
        break
      case 'select':
        if (action.id && this.candidates.some((p) => p.id === action.id)) {
          if (this.selected.has(action.id)) this.selected.delete(action.id)
          else this.selected.add(action.id)
        }
        break
      case 'destination':
        if (
          action.id &&
          this.deps.destinations().some((p) => p.id === action.id)
        )
          this.destination = action.id
        break
      case 'keep-history':
        this.keepHistoryUpdated = action.enabled === true
        break
      case 'history-source':
        if (action.id)
          this.deps.setHistoryEnabled?.(action.id, action.enabled === true)
        break
      case 'open-tabs':
        this.includeOpenTabs = action.enabled === true
        break
      case 'source': {
        this.stopWatching?.()
        this.stopWatching = undefined
        if (
          !action.kind ||
          !action.source ||
          !importSources(action.kind).includes(action.source)
        )
          return
        this.kind = action.kind
        this.keepHistoryUpdated = false
        this.source = action.source
        this.file = undefined
        this.tasks = []
        this.selected.clear()
        this.candidates = []
        this.accessRequired = false
        this.destinationRow()
        if (
          action.source === 'safari' ||
          action.source.endsWith('-file') ||
          (this.kind === 'passwords' &&
            ['firefox', 'zen'].includes(action.source))
        ) {
          this.stage = 'file'
          if (action.source.endsWith('-file')) await this.handle(act('file'))
          break
        }
        this.stage = 'review'
        this.busy = true
        const generation = ++this.generation
        this.deps.refresh()
        try {
          const candidates = await this.deps.discover(this.kind, this.source)
          if (generation !== this.generation) return
          this.candidates = candidates
          this.selected = new Set(
            candidates.filter((p) => p.selected !== false).map((p) => p.id),
          )
        } catch (error) {
          if (generation !== this.generation) return
          if (error instanceof ImportAccessRequiredError) {
            this.accessRequired = true
            this.candidates = error.candidates
            this.selected = new Set(error.candidates.map((p) => p.id))
          } else
            this.error = `Couldn’t read ${importSourceName(this.source)}. Close it and try again.`
        } finally {
          if (generation === this.generation) this.busy = false
        }
        break
      }
      case 'access':
        if (this.accessRequired) {
          try {
            if (await this.deps.requestAccess?.())
              await this.handle(
                act('source', { kind: this.kind, source: this.source }),
              )
          } catch {
            this.error = 'Couldn’t get folder access. Try again.'
          }
        }
        break
      case 'file':
        this.stopWatching?.()
        this.stopWatching = undefined
        try {
          const file = await this.deps.chooseFile(this.source)
          if (file) this.file = file
        } catch {
          this.error = 'Couldn’t open that file. Try choosing it again.'
        }
        break
      case 'open-safari':
        try {
          this.stopWatching?.()
          this.stopWatching = this.deps.watchSafari?.((path) => {
            if (this.source !== 'safari' || this.stage !== 'file' || this.busy)
              return
            this.file = path
            this.deps.refresh()
          })
          await this.deps.openSafari()
        } catch {
          this.error = 'Couldn’t open Safari.'
        }
        break
      case 'export-bookmarks':
        this.destinationRow()
        try {
          await this.deps.exportBookmarks(this.destination)
        } catch {
          this.error = 'Couldn’t export bookmarks.'
        }
        break
      case 'trash':
        if (this.canTrash() && this.file) {
          try {
            await this.deps.trash(this.file)
            this.file = undefined
          } catch {
            this.error = 'Couldn’t move the export to Trash.'
          }
        }
        break
      case 'start': {
        this.destinationRow()
        if (
          !['file', 'review'].includes(this.stage) ||
          (!this.createsProfile() && !this.destination)
        )
          return
        const jobs: ImportJob[] =
          this.stage === 'file'
            ? this.file
              ? [
                  {
                    id: 'file',
                    kind: this.kind,
                    file: this.file,
                    destination: this.destination,
                    includeOpenTabs: this.includeOpenTabs,
                    candidate: {
                      id: 'file',
                      source: this.source,
                      name: importSourceName(this.source),
                      profilePath: '',
                    },
                  },
                ]
              : []
            : buildImportPlan({
                kind: this.kind,
                candidates: this.candidates,
                selected: this.selected,
                destination: this.destination,
                includeOpenTabs: this.includeOpenTabs,
              })
        if (!jobs.length) return
        for (const job of jobs)
          job.keepHistoryUpdated =
            this.kind === 'history' && this.keepHistoryUpdated && !job.file
        this.tasks = jobs.map((job) => ({ job, status: 'queued' }))
        await this.run()
        break
      }
      case 'retry':
        await this.run()
        break
    }
    this.deps.refresh()
  }
  private async run(): Promise<void> {
    this.busy = true
    this.stopRequested = false
    this.stage = 'results'
    this.stopWatching?.()
    this.stopWatching = undefined
    try {
      this.deps.begin?.()
      let presented = false
      for (const task of this.tasks) {
        if (this.stopRequested) break
        if (task.status === 'done' || task.status === 'partial') continue
        task.status = 'running'
        this.deps.refresh()
        // Put the results page, with its first spinner, on screen before the
        // first job takes the main thread.
        if (!presented && this.deps.present) {
          presented = true
          try { await this.deps.present() } catch { /* Feedback only. */ }
        }
        try {
          task.outcome = await this.deps.import(task.job)
          task.status = task.outcome.warnings.length
            ? task.outcome.retryable === false
              ? 'partial'
              : 'failed'
            : 'done'
        } catch {
          task.status = 'failed'
          task.outcome = {
            label: task.job.candidate?.name ?? titles[task.job.kind],
            count: 0,
            warnings: ['Couldn’t finish this import.'],
          }
        }
        this.deps.refresh()
      }
    } finally {
      try {
        await this.deps.end?.()
      } finally {
        this.busy = false
      }
    }
  }
}
