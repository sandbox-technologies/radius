/* global require, window */
const { ipcRenderer, contextBridge } = require('electron')
const profile = { id: 'headless-test', name: 'Headless Browser', partition: 'persist:headless-test',
  color: 'blue', createdAtMs: 0, avatar: '', newtabOverride: { url: 'about:blank' } }
const preferences = { appearanceSnapshot: { preference: 'light', resolvedTheme: 'light', revision: 1 } }
const subscribe = (channel, listener) => {
  const handler = (_event, value) => listener(value)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}
// Only application policy is supplied by the fixture. Browser commands,
// snapshots, native transport, geometry and rendering are production code.
const bridge = {
  localGroupTitles: {
    onRequest: listener => subscribe('browser-shell:tab-group-local-title-request', listener),
    onCancel: listener => subscribe('browser-shell:tab-group-local-title-cancel', listener),
    respond: (requestId, title) => ipcRenderer.send('browser-shell:tab-group-local-title-response', { requestId, title }),
  },
  windowSession: {
    connect: token => ipcRenderer.invoke('browser-runtime:connect', token),
    disconnect: token => ipcRenderer.invoke('browser-runtime:disconnect', token),
    command: (token, command) => ipcRenderer.invoke('browser-runtime:command', token, command),
    subscribe: listener => subscribe('browser-runtime:event', listener),
  },
  platform: { os: 'darwin' }, isTestBridgeEnabled: true, isAgentHarnessEnabled: false,
  getPwaWindowContext: async () => ({ mode: 'browser' }),
  getContentViewKeybindingsPreloadPath: () => '',
  getSettingsPreferences: async () => preferences, getSettingsPreferencesSync: () => preferences,
  onSettingsPreferencesUpdated: () => () => {},
  auth: {
    getSession: async () => ({ authenticated: false, user: null, expiresAt: null, sessionId: null, pendingEmailVerification: null }),
    onChanged: listener => subscribe('test:auth', listener),
  },
  profiles: {
    getCurrentProfileSync: () => ({ profile }), getCurrentProfile: async () => ({ profile }),
    listProfiles: async () => [profile], onProfilesUpdated: () => () => {}, onSpaceThemeUpdated: () => () => {},
  },
  showNativeBrowserShell: state => ipcRenderer.invoke('native-browser-shell:show', state),
  updateNativeBrowserShell: state => ipcRenderer.invoke('native-browser-shell:update', state),
  hideNativeBrowserShell: shellId => ipcRenderer.invoke('native-browser-shell:hide', shellId),
  acknowledgeNativeBrowserShellCommand: result => ipcRenderer.invoke('native-browser-shell:command-result', result),
  onNativeBrowserShellIntent: listener => subscribe('native-browser-shell:intent', listener),
}
contextBridge.exposeInMainWorld('browserShell', bridge)
contextBridge.exposeInMainWorld('runHeadlessBusyProbe', () => {
  ipcRenderer.send('test:host-busy')
  const end = performance.now() + 900
  while (performance.now() < end) { /* Deliberately block only this disposable host renderer. */ }
})
