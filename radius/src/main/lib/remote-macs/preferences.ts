import { claudePreferences } from '../claude-code/preferences'

/**
 * The two switches for Claude Code on other Macs. Each is a setting, with an
 * environment variable that wins when set: `1` on, `0` off.
 */
export interface RemoteClaudePreferences {
  /** Claude Code may move a session to another Mac and back. */
  otherMacs: boolean
  /** Without a stored sign-in for other Macs, hand over this Mac's Claude login. */
  lendSignIn: boolean
}

type StoredPreferences = { claudeCodeOtherMacs: boolean; claudeCodeLendSignIn: boolean }

function override(value: string | undefined): boolean | null {
  return value === '1' ? true : value === '0' ? false : null
}

export async function remoteClaudePreferences(
  env: NodeJS.ProcessEnv = process.env,
  readStored: () => Promise<StoredPreferences | null> = async () => claudePreferences,
): Promise<RemoteClaudePreferences> {
  const otherMacs = override(env.RADIUS_CLAUDE_REMOTE_WORKSPACES)
  const lendSignIn = override(env.RADIUS_CLAUDE_REMOTE_LEND_LOGIN)
  if (otherMacs !== null && lendSignIn !== null) return { otherMacs, lendSignIn }
  const stored = await readStored()
  return {
    otherMacs: otherMacs ?? stored?.claudeCodeOtherMacs === true,
    lendSignIn: lendSignIn ?? stored?.claudeCodeLendSignIn === true,
  }
}
