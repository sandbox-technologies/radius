import * as React from 'react'

import type {
  BrowserShellProjectSettingsApi,
  ProjectSettingsSnapshot,
} from '@shared/project-settings/contracts'
import { EMPTY_PROJECT_SETTINGS, type ProjectSettingsState } from './project-settings-state'

export type SettingsUpdater = (previous: ProjectSettingsState) => ProjectSettingsState

type ProjectSettingsSyncApi = Pick<BrowserShellProjectSettingsApi, 'get' | 'onChanged' | 'updateLocal'>

function diagnosticsMessage(snapshot: ProjectSettingsSnapshot): string | null {
  return snapshot.diagnostics.map((diagnostic) => diagnostic.message).join('\n') || null
}

export function useProjectSettingsSync(api: ProjectSettingsSyncApi, projectPath: string | null) {
  const [settings, setSettings] = React.useState<ProjectSettingsState>(() => structuredClone(EMPTY_PROJECT_SETTINGS))
  const [snapshot, setSnapshot] = React.useState<ProjectSettingsSnapshot | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const settingsRef = React.useRef(settings)
  const snapshotPathRef = React.useRef<string | null>(null)
  const pendingSavesRef = React.useRef(0)
  const savedRevisionRef = React.useRef<string | null>(null)

  const applySnapshot = React.useCallback((next: ProjectSettingsSnapshot, keepSettings = false) => {
    snapshotPathRef.current = next.projectPath
    setSnapshot(next)
    setError(diagnosticsMessage(next))
    if (keepSettings) return
    settingsRef.current = next.effective
    setSettings(next.effective)
  }, [])

  const load = React.useCallback(async () => {
    if (!projectPath) return
    const response = await api.get({ projectPath })
    if (!response.success) {
      setError(response.error)
      return
    }
    // our own saves come back through the change event; keep the form as typed
    const ownChange = pendingSavesRef.current > 0 || response.snapshot.revision === savedRevisionRef.current
    applySnapshot(response.snapshot, ownChange)
  }, [api, applySnapshot, projectPath])

  React.useEffect(() => {
    if (!projectPath) return undefined
    void load()
    return api.onChanged((event) => {
      if (event.projectPath !== projectPath && event.projectPath !== snapshotPathRef.current) return
      void load()
    })
  }, [api, load, projectPath])

  const save = React.useCallback(async (next: ProjectSettingsState) => {
    if (!projectPath) return
    pendingSavesRef.current += 1
    let response: Awaited<ReturnType<ProjectSettingsSyncApi['updateLocal']>>
    try {
      response = await api.updateLocal({ projectPath, settings: next })
    } finally {
      pendingSavesRef.current -= 1
    }
    if (!response.success) {
      setError(response.error)
      await load()
      return
    }
    savedRevisionRef.current = response.snapshot.revision
    applySnapshot(response.snapshot, true)
  }, [api, applySnapshot, load, projectPath])

  const update = React.useCallback((updater: SettingsUpdater) => {
    const next = updater(settingsRef.current)
    settingsRef.current = next
    setSettings(next)
    void save(next)
  }, [save])

  return { applySnapshot, error, setError, settings, snapshot, update }
}
