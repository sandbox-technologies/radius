import { tokenizeShell, type ShellRedirect, type ShellSegment, type ShellWord } from './shell-tokenizer'

export type ShellCommandKind = 'read' | 'ls' | 'search' | 'command'

export type ShellCommandRule = {
  kind?: Exclude<ShellCommandKind, 'command'>
  /** options whose value is the next word, or attached as in `-n50` and `--lines=50` */
  valueOptions?: readonly string[]
  /** options whose value is the script or pattern, like `sed -e` and `grep -e` */
  scriptOptions?: readonly string[]
  /** options that load the script from a file, so there is no literal one to show */
  scriptFileOptions?: readonly string[]
  /** without a script option, the first operand is the script (`sed 1p file`, `grep needle file`) */
  scriptOperand?: boolean
  /** its script is a search query to show, like the needle in `rg needle src` */
  query?: boolean
  /** options that make it list files instead of searching, like `rg --files` */
  listOptions?: readonly string[]
  /** options are whole words, like `find -name`, not bundles of single letters */
  wordOptions?: boolean
  /** the first operand after the options names the real command, like `git grep` */
  subcommand?: boolean
  /** runs the value of its -c option as a shell script, like `bash -lc '...'` */
  runsScript?: boolean
}

const HEAD_TAIL: ShellCommandRule = { kind: 'read', valueOptions: ['-n', '-c', '--lines', '--bytes'] }
const SHELL: ShellCommandRule = { runsScript: true, valueOptions: ['-c', '-o', '-O'] }
const PATTERN_OPTIONS = { query: true, scriptOptions: ['-e', '--regexp'], scriptFileOptions: ['-f', '--file'], scriptOperand: true }
// grep, egrep, fgrep and git grep. Unlike ripgrep: -r recurses, -E and -T take
// no value, -d and -D take an action, and --color takes one only as --color=WHEN.
const GREP: ShellCommandRule = {
  kind: 'search',
  ...PATTERN_OPTIONS,
  valueOptions: [
    '-A', '--after-context', '-B', '--before-context', '-C', '--context',
    '-m', '--max-count', '-d', '--directories', '-D', '--devices',
    '--include', '--exclude', '--exclude-dir', '--exclude-from', '--max-depth', '--threads',
    '--binary-files', '--label', '--group-separator', '--include-dir',
  ],
}
// not checked against ag or ack: the list this parser used for every tool before
const AG_ACK: ShellCommandRule = {
  kind: 'search',
  ...PATTERN_OPTIONS,
  valueOptions: [
    '-g', '--glob', '--iglob', '-t', '--type', '-T', '--type-not',
    '-A', '--after-context', '-B', '--before-context', '-C', '--context',
    '-m', '--max-count', '-M', '--max-columns', '-j', '--threads',
    '--max-depth', '--max-filesize', '--encoding', '--engine', '--color', '--colors',
    '--sort', '--sortr', '--ignore-file', '--path-separator', '--pre', '--pre-glob',
    '--include', '--exclude', '--exclude-dir', '--exclude-from',
  ],
}

// how each known command takes its arguments. a new command shape should be one line here.
export const SHELL_COMMAND_RULES: Readonly<Record<string, ShellCommandRule>> = {
  cat: { kind: 'read' },
  head: HEAD_TAIL,
  tail: HEAD_TAIL,
  less: { kind: 'read' },
  more: { kind: 'read' },
  nl: { kind: 'read', valueOptions: ['-b', '-d', '-f', '-h', '-i', '-l', '-n', '-s', '-v', '-w'] },
  sed: {
    kind: 'read',
    valueOptions: ['-l', '--line-length'],
    scriptOptions: ['-e', '--expression'],
    scriptFileOptions: ['-f', '--file'],
    scriptOperand: true,
  },
  ls: { kind: 'ls' },
  tree: { kind: 'ls' },
  pwd: { kind: 'ls' },
  // the ripgrep list follows `rg --help` (ripgrep 14)
  rg: {
    kind: 'search',
    ...PATTERN_OPTIONS,
    listOptions: ['--files'],
    valueOptions: [
      '-g', '--glob', '--iglob', '-t', '--type', '-T', '--type-not', '--type-add', '--type-clear',
      '-A', '--after-context', '-B', '--before-context', '-C', '--context',
      '-m', '--max-count', '-M', '--max-columns', '-j', '--threads', '-d', '--max-depth',
      '-E', '--encoding', '-r', '--replace', '--max-filesize', '--engine', '--color', '--colors',
      '--sort', '--sortr', '--ignore-file', '--path-separator', '--pre', '--pre-glob',
      '--dfa-size-limit', '--regex-size-limit', '--context-separator', '--field-context-separator',
      '--field-match-separator', '--hostname-bin', '--hyperlink-format', '--generate',
    ],
  },
  grep: GREP,
  egrep: GREP,
  fgrep: GREP,
  'git grep': GREP,
  ag: AG_ACK,
  ack: AG_ACK,
  find: {
    kind: 'search',
    query: true,
    wordOptions: true,
    scriptOptions: ['-name', '-iname', '-path', '-ipath', '-regex', '-iregex', '-wholename', '-iwholename'],
  },
  mdfind: { query: true, wordOptions: true, scriptOptions: ['-name'], valueOptions: ['-onlyin'], scriptOperand: true },
  pgrep: { query: true, scriptOperand: true, valueOptions: ['-u', '-U', '-g', '-G', '-P', '-s', '-t', '-F', '-d', '--ns', '--nslist'] },
  git: { subcommand: true, valueOptions: ['-C', '-c', '--git-dir', '--work-tree'] },
  sh: SHELL,
  bash: SHELL,
  zsh: SHELL,
  dash: SHELL,
}

// words that run the next word as the command, with their own options skipped
const COMMAND_PREFIXES: Readonly<Record<string, ShellCommandRule>> = {
  env: { valueOptions: ['-u', '--unset', '-C', '--chdir'] },
  sudo: { valueOptions: ['-u', '--user', '-g', '--group', '-C'] },
  command: {},
  exec: {},
  then: {},
  do: {},
  else: {},
  '!': {},
}

const MAX_SHELL_DEPTH = 3
const ASSIGNMENT = /^[A-Za-z_]\w*=/

export type ShellOption = { option: string; value?: ShellWord }

export type ShellInvocation = {
  /** the command name without its path, like `cat` for `/bin/cat`, or `git grep` */
  name: string
  rule: ShellCommandRule
  options: ShellOption[]
  /** the script or pattern, unless it comes from a file */
  script?: ShellWord
  /** operands other than the script, usually files */
  operands: ShellWord[]
  redirects: ShellRedirect[]
}

function takesValue(rule: ShellCommandRule, option: string): boolean {
  return Boolean(
    rule.valueOptions?.includes(option)
    || rule.scriptOptions?.includes(option)
    || rule.scriptFileOptions?.includes(option),
  )
}

function commandName(value: string): string {
  return value.slice(value.lastIndexOf('/') + 1)
}

function withValue(word: ShellWord, value: string): ShellWord {
  return { ...word, value }
}

// a lone `-` (stdin) and anything after `--` are operands
function parseArguments(rule: ShellCommandRule, args: ShellWord[]): { options: ShellOption[]; operands: ShellWord[] } {
  const options: ShellOption[] = []
  const operands: ShellWord[] = []
  let optionsEnded = false
  for (let index = 0; index < args.length; index++) {
    const word = args[index]
    const { value } = word
    if (optionsEnded || value === '-' || !value.startsWith('-')) {
      operands.push(word)
      continue
    }
    if (value === '--') {
      optionsEnded = true
      continue
    }
    if (rule.wordOptions || value.startsWith('--')) {
      const equals = value.indexOf('=')
      if (value.startsWith('--') && equals !== -1) {
        options.push({ option: value.slice(0, equals), value: withValue(word, value.slice(equals + 1)) })
      } else {
        options.push(takesValue(rule, value) ? { option: value, value: args[++index] } : { option: value })
      }
      continue
    }
    // once a bundled letter takes a value, the rest of the word is that value: -nC3, -rreplacement
    for (let letter = 1; letter < value.length; letter++) {
      const option = `-${value[letter]}`
      if (!takesValue(rule, option)) {
        options.push({ option })
        continue
      }
      const attached = value.slice(letter + 1)
      options.push({ option, value: attached ? withValue(word, attached) : args[++index] })
      break
    }
  }
  return { options, operands }
}

function skipOptions(rule: ShellCommandRule, words: ShellWord[], start: number): number {
  let index = start
  while (words[index]?.value.startsWith('-') && words[index].value !== '-') {
    index += takesValue(rule, words[index].value) ? 2 : 1
  }
  return index
}

/** the command a segment runs, after prefixes like `FOO=1`, `env` or `command` */
export function parseShellInvocation({ words, redirects }: ShellSegment): ShellInvocation | undefined {
  let index = 0
  while (index < words.length) {
    const { value } = words[index]
    if (ASSIGNMENT.test(value)) {
      index++
      continue
    }
    const prefix = COMMAND_PREFIXES[value]
    if (!prefix) break
    index = skipOptions(prefix, words, index + 1)
  }
  if (index >= words.length) return undefined

  let name = commandName(words[index++].value)
  if (SHELL_COMMAND_RULES[name]?.subcommand) {
    index = skipOptions(SHELL_COMMAND_RULES[name], words, index)
    const subcommand = words[index++]?.value
    if (!subcommand) return undefined
    name = `${name} ${subcommand}`
  }
  const rule = SHELL_COMMAND_RULES[name] ?? {}
  const { options, operands } = parseArguments(rule, words.slice(index))
  const scriptOption = options.find((option) => rule.scriptOptions?.includes(option.option))
  const scriptFromFile = options.some((option) => rule.scriptFileOptions?.includes(option.option))
  const scriptIsOperand = rule.scriptOperand && !scriptOption && !scriptFromFile
  return {
    name,
    rule,
    options,
    script: scriptOption?.value ?? (scriptIsOperand ? operands[0] : undefined),
    operands: scriptIsOperand ? operands.slice(1) : operands,
    redirects,
  }
}

/** the script inside `bash -lc '...'` and similar shell wrappers */
export function shellWrapperScript(invocation: ShellInvocation): string | undefined {
  if (!invocation.rule.runsScript) return undefined
  return invocation.options.find((option) => option.option === '-c')?.value?.value
}

/** the commands in a shell line, looking inside `bash -lc '...'`. null when it can't be read safely. */
export function parseShellCommand(command: string, depth = 0): ShellInvocation[] | null {
  const segments = tokenizeShell(command)
  if (!segments) return null
  const invocations: ShellInvocation[] = []
  for (const segment of segments) {
    const invocation = parseShellInvocation(segment)
    if (!invocation) continue
    const script = shellWrapperScript(invocation)
    if (script === undefined) {
      invocations.push(invocation)
      continue
    }
    if (depth >= MAX_SHELL_DEPTH) return null
    const inner = parseShellCommand(script, depth + 1)
    if (!inner) return null
    invocations.push(...inner)
  }
  return invocations
}

export function shellCommandKindOf(invocation: ShellInvocation | undefined): ShellCommandKind {
  return invocation?.rule.kind ?? 'command'
}
