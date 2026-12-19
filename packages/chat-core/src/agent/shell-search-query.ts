import { parseShellCommand, type ShellInvocation } from './shell-command-rules'
import type { ShellWord } from './shell-tokenizer'

function searchQuery({ rule, options, script }: ShellInvocation): ShellWord | undefined {
  if (!rule.query || options.some((option) => rule.listOptions?.includes(option.option))) return undefined
  return script
}

/** Extract a literal query at a shell command boundary with bounded, linear scans. */
export function shellSearchQuery(command: string): ShellWord | undefined {
  for (const invocation of parseShellCommand(command) ?? []) {
    const query = searchQuery(invocation)
    if (query?.value && !query.dynamic) return query
  }
  return undefined
}
