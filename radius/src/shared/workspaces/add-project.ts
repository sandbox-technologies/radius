/**
 * Adding a project from the sidebar: a folder on this Mac, or a folder on one
 * of the person's other Macs. The card that asks is native
 * (`RadiusNativeAddProjectDialog.swift`); what it shows and reports is here.
 */
export const ADD_PROJECT_CHOOSE_CHANNEL = 'browser-shell:workspaces:choose-project'
export const WORKSPACE_CLOSE_PROJECT_CHANNEL = 'browser-shell:workspaces:close-project'

export interface BrowserShellCloseProjectRequest {
  rootPath: string
  label?: string
}

export interface BrowserShellCloseProjectResponse {
  decision: 'keep' | 'trash' | 'cancelled'
  trashed?: boolean
  error?: string
}

/**
 * The folder the project is on this Mac. For a project on another Mac that is
 * the folder standing for it here, and `label` says how to name the project.
 */
export type BrowserShellChooseProjectResponse =
  | { success: true; path: string; label?: string }
  | { success: false; path: null }

export type AddProjectDialogSource = 'this-mac' | 'other-mac'

export type AddProjectDialogMachineState =
  /** One of this Mac's machines: it can be picked for the project. */
  | 'added'
  /** A host from the ssh config that has not been added. */
  | 'available'
  /** Being added, or having Radius installed on it. */
  | 'working'
  /** ssh needs a person: `command` is the line to run in a terminal. */
  | 'needs-terminal'
  /** Radius is missing there, or too old: the button installs it. */
  | 'needs-install'
  | 'failed'

/** What kind of Mac it is, for the picture beside its name. `desktop` when that is not known. */
export type AddProjectDialogComputerKind = 'laptop' | 'mini' | 'studio' | 'imac' | 'pro' | 'desktop' | 'cloud'

/** The kind a model name ("Mac mini", "MacBook Pro") or a host name speaks of; null when it speaks of none. */
export function computerKindIn(text: string): AddProjectDialogComputerKind | null {
  const lower = text.toLowerCase()
  const run = lower.replace(/[^a-z0-9]+/gu, '')
  const word = (name: string): boolean => new RegExp(`(^|[^a-z])${name}([^a-z]|$)`, 'u').test(lower)
  if (run.includes('cloudmac') || run.includes('xnulinux') || word('cloud') || word('xnu')) return 'cloud'
  if (run.includes('macbook') || word('laptop')) return 'laptop'
  if (run.includes('macmini') || word('mini')) return 'mini'
  if (run.includes('macstudio') || word('studio')) return 'studio'
  if (run.includes('imac')) return 'imac'
  if (run.includes('macpro')) return 'pro'
  return null
}

/** The first kind any of a Mac's names speaks of; a Mac with no telling name is a desktop. */
export function guessComputerKind(names: ReadonlyArray<string | null | undefined>): AddProjectDialogComputerKind {
  for (const name of names) {
    const kind = name ? computerKindIn(name) : null
    if (kind) return kind
  }
  return 'desktop'
}

export interface AddProjectDialogMachine {
  id: string
  name: string
  kind: AddProjectDialogComputerKind
  /** How it is reached, for reading: `user@host`. */
  detail: string
  state: AddProjectDialogMachineState
  message: string
  command: string
  /** The row's button; empty for none. */
  actionLabel: string
  /** The machine's name once it is added. */
  machine: string
}

/** The folders in one folder on another Mac, for choosing the project's folder there. */
export interface AddProjectDialogFolders {
  /** The Mac being looked at, by the name it was added under. */
  machine: string
  /** The folder as it is really named there: no links, no `..`. Empty until the first answer. */
  path: string
  /** The folders in it, hidden ones left out. */
  names: string[]
  /** Another folder is being read: `path` and `names` are still the last one's. */
  loading: boolean
  /** Why the folder that was asked for could not be read. */
  error: string
}

/** The folder the project is to work in, once one has been chosen. */
export interface AddProjectDialogChosenFolder {
  /** The Mac it is on, by the name it was added under; empty for this Mac. */
  machine: string
  /** The folder there, as it is really named. */
  path: string
}

export interface AddProjectDialogRequest {
  dark: boolean
  thisMacKind: AddProjectDialogComputerKind
  /**
   * What the card opens on: a folder on this Mac, or on the first of the
   * person's other Macs (adding one, when there is none yet).
   */
  source: AddProjectDialogSource
  /** The person's Macs (`added`), and the ssh hosts and typed destinations that could become one. */
  machines: AddProjectDialogMachine[]
  /** Said in place of the list when it is empty. */
  machinesNote: string
  /** What was last read of another Mac's folders; null before anything was asked for. */
  folders: AddProjectDialogFolders | null
  /** The folder that has been chosen; null while there is none. */
  chosen: AddProjectDialogChosenFolder | null
  /** The folder picker for this Mac has been asked for and is not closed yet. */
  picking: boolean
  /** Why the folder that was asked for cannot be used. */
  folderError: string
  /** The folder on the other Mac is being checked. */
  busy: boolean
}

export type AddProjectDialogEvent =
  | { action: 'cancel' }
  | { action: 'choose-local-folder' }
  | { action: 'add-machine'; id: string }
  | { action: 'add-target'; target: string }
  /** Read the folders in a folder on an added Mac; an empty path is its home folder. */
  | { action: 'list-folders'; machine: string; path: string }
  /** Use a folder on an added Mac for the project; an empty folder is that Mac's home folder. */
  | { action: 'choose-remote-folder'; machine: string; folder: string }
  /** Forget the folder that was chosen. */
  | { action: 'clear-folder' }
  /** Make the project: in the folder that was chosen, or with only a name in a new folder of Radius's own. */
  | { action: 'create-project'; name: string }

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** What the card said, read from what crossed the bridge; anything unreadable is a cancel. */
export function parseAddProjectDialogEvent(json: string): AddProjectDialogEvent {
  try {
    const value = JSON.parse(json) as Record<string, unknown> | null
    switch (value?.action) {
      case 'choose-local-folder':
        return { action: 'choose-local-folder' }
      case 'add-machine':
        if (text(value.id)) return { action: 'add-machine', id: text(value.id) }
        break
      case 'add-target':
        if (text(value.target).trim()) return { action: 'add-target', target: text(value.target).trim() }
        break
      case 'list-folders':
        if (text(value.machine)) return { action: 'list-folders', machine: text(value.machine), path: text(value.path).trim() }
        break
      case 'choose-remote-folder':
        if (text(value.machine)) return { action: 'choose-remote-folder', machine: text(value.machine), folder: text(value.folder).trim() }
        break
      case 'clear-folder':
        return { action: 'clear-folder' }
      case 'create-project':
        return { action: 'create-project', name: text(value.name).trim().slice(0, 200) }
    }
  } catch {
    // Falls through.
  }
  return { action: 'cancel' }
}
