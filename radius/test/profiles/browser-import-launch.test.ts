import test from 'node:test'
import assert from 'node:assert/strict'

import {
  runBrowserImportLaunch,
  type BrowserImportLaunchDeps,
} from '../../src/main/features/profiles/import/browser-import-launch.ts'
import { closeBrowserImportSourceWindow } from '../../src/main/features/profiles/import/browser-import-source-window.ts'
import type { BrowserShellProfileRecord } from '../../src/shared/profiles/contracts.ts'

function profile(id: string): BrowserShellProfileRecord {
  return {
    id,
    name: id,
    avatar: '',
    partition: `persist:profile-${id}`,
    createdAtMs: 1,
  }
}

function createDeps(options: {
  profiles: BrowserShellProfileRecord[]
  openedWindowId?: number
}) {
  const events: string[] = []
  const deps: BrowserImportLaunchDeps = {
    async runBrowserImportWizard() {
      events.push('run-wizard')
      return options.profiles
    },
    openProfileWindow(profileId) {
      events.push(`open:${profileId}`)
      return { windowId: options.openedWindowId ?? 1 }
    },
    closeSourceWindow(options) {
      events.push(`close-source:${options.importedProfileId}:${options.importedWindowId ?? 'none'}`)
    },
    refreshApplicationMenu() {
      events.push('refresh-menu')
    },
    refreshSettingsWindow(options) {
      events.push(`refresh-settings:${options.profileId}:${options.section}`)
    },
  }

  return {
    deps,
    events,
  }
}

test('in-app browser import opens the imported profile and closes the source window', async () => {
  const imported = profile('imported-chrome')
  const { deps, events } = createDeps({ profiles: [imported], openedWindowId: 42 })

  const result = await runBrowserImportLaunch(deps)

  assert.deepEqual(result, {
    importedProfileId: imported.id,
  })
  assert.deepEqual(events, [
    'run-wizard',
    `open:${imported.id}`,
    `close-source:${imported.id}:42`,
    'refresh-menu',
    `refresh-settings:${imported.id}:profiles`,
  ])
})

test('browser import launch does not mutate anything when the wizard imports no profiles', async () => {
  const { deps: inAppDeps, events: inAppEvents } = createDeps({
    profiles: [],
  })

  assert.equal(await runBrowserImportLaunch(inAppDeps), null)

  assert.deepEqual(inAppEvents, ['run-wizard'])
})

test('browser import source-window cleanup only closes an existing profile source window', () => {
  const events: string[] = []
  const sourceWindow = {
    id: 7,
    isDestroyed: () => false,
    close: () => {
      events.push('close')
    },
  }

  assert.equal(closeBrowserImportSourceWindow({
    sourceWindow,
    importedWindowId: 7,
    getWindowProfileId: () => 'source-profile',
  }), false)
  assert.deepEqual(events, [])

  assert.equal(closeBrowserImportSourceWindow({
    sourceWindow,
    importedWindowId: 42,
    getWindowProfileId: () => null,
  }), false)
  assert.deepEqual(events, [])

  assert.equal(closeBrowserImportSourceWindow({
    sourceWindow,
    importedWindowId: 42,
    getWindowProfileId: () => 'source-profile',
  }), true)
  assert.deepEqual(events, ['close'])
})
