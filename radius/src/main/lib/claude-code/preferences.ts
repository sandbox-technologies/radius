/** Profile settings that affect Claude sessions, refreshed on desktop reconnect. */
export interface ClaudePreferences {
  claudeCodeOtherMacs: boolean
  claudeCodeLendSignIn: boolean
  claudeCodeDisableExperimentalBetas: boolean
  setupLane?: string
}

export let claudePreferences: ClaudePreferences = {
  claudeCodeOtherMacs: false,
  claudeCodeLendSignIn: false,
  claudeCodeDisableExperimentalBetas: false,
}

export function setClaudePreferences(preferences: ClaudePreferences) {
  claudePreferences = preferences
}
