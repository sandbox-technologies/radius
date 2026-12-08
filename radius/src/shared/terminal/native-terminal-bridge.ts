/** Separate namespace: a renderer adapter must never dispatch these commands. */
export const NATIVE_TERMINAL_CHANNEL_PREFIX = 'radius-native-terminal:'
export function nativeTerminalChannel(channel: string): string {
  return NATIVE_TERMINAL_CHANNEL_PREFIX + channel
}
