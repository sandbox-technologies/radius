import type { BrowserShellDeleteWorktreeRequest, WorktreeTabScope } from '@shared/worktrees/contracts'

export type WorkspaceActivityStopResult = {
  stoppedCount: number
  remainingCount: number
}

export type WorkspaceActivityOwners = {
  tabs: {
    hasActive(scope: WorktreeTabScope): boolean
    stop(scope: WorktreeTabScope): Promise<void>
  }
  setup: {
    hasActive(request: BrowserShellDeleteWorktreeRequest): boolean
    stop(request: BrowserShellDeleteWorktreeRequest, reason: string): Promise<void>
  }
  terminal: {
    hasActiveProject(projectPath: string): boolean
    stopProject(projectPath: string): Promise<WorkspaceActivityStopResult>
  }
  chat: {
    hasActiveProject(projectPath: string): boolean | Promise<boolean>
    stopProject(projectPath: string): Promise<WorkspaceActivityStopResult>
  }
  claude: {
    hasActiveProject(projectPath: string): boolean | Promise<boolean>
    stopProject(projectPath: string, reason: string): Promise<WorkspaceActivityStopResult>
  }
  projectGit: {
    hasActiveProjectGitChangeWatch(projectPath: string): boolean
    closeProjectGitChangeWatches(projectPath: string): Promise<number>
  }
}

const NO_ACTIVITY: WorkspaceActivityStopResult = { stoppedCount: 0, remainingCount: 0 }

const noActivityOwners: WorkspaceActivityOwners = {
  tabs: {
    hasActive: () => false,
    stop: async () => undefined,
  },
  setup: {
    hasActive: () => false,
    stop: async () => undefined,
  },
  terminal: {
    hasActiveProject: () => false,
    stopProject: async () => NO_ACTIVITY,
  },
  chat: {
    hasActiveProject: () => false,
    stopProject: async () => NO_ACTIVITY,
  },
  claude: {
    hasActiveProject: () => false,
    stopProject: async () => NO_ACTIVITY,
  },
  projectGit: {
    hasActiveProjectGitChangeWatch: () => false,
    closeProjectGitChangeWatches: async () => 0,
  },
}

let activityOwners: WorkspaceActivityOwners = noActivityOwners

export function getWorkspaceActivityOwners(): WorkspaceActivityOwners {
  return activityOwners
}

export function setWorkspaceActivityOwners(owners: WorkspaceActivityOwners | null): void {
  activityOwners = owners ?? noActivityOwners
}
