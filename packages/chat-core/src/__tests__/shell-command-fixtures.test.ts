import { describe, expect, it } from 'vitest'

import {
  fileFromShellReadCommand,
  readFromShellCommand,
  searchQueryFromShellCommand,
  shellCommandKind,
  summarizeShellCommand,
  type ShellCommandKind,
} from '../agent/shell-command-summary'

// real commands from claude code and codex sessions (paths made relative), plus the
// shapes earlier regex fixes covered. each row: kind, row file, row label, search query, read card file.
type Fixture = [command: string, kind: ShellCommandKind, file: string, label: string, query: string, read: string]

const CLAUDE_FIXTURES: Fixture[] = [
  ['cat -n src/components/Providers.tsx', 'read', 'src/components/Providers.tsx', 'Reading Providers.tsx', '', 'src/components/Providers.tsx'],
  ['cd /repo/app && cat docs/WEBSITE_UPDATE_STATUS.md', 'command', 'docs/WEBSITE_UPDATE_STATUS.md', 'Reading WEBSITE_UPDATE_STATUS.md', '', 'docs/WEBSITE_UPDATE_STATUS.md'],
  ['head -40 app/projects/projects-client.tsx', 'read', 'app/projects/projects-client.tsx', 'Reading projects-client.tsx', '', 'app/projects/projects-client.tsx'],
  ['head -5 components/home/exhibition.tsx && wc -l components/home/exhibition.tsx', 'read', 'components/home/exhibition.tsx', 'Reading exhibition.tsx', '', 'components/home/exhibition.tsx'],
  ['tail -80 src/components/studio/ConversationPane.tsx', 'read', 'src/components/studio/ConversationPane.tsx', 'Reading ConversationPane.tsx', '', 'src/components/studio/ConversationPane.tsx'],
  ['sed -n 700,730p src/editor/PdfWorkspace.tsx; sed -n 1885,1905p src/editor/PdfWorkspace.tsx', 'command', '', 'Running sed -n 700,730p src/editor/PdfWorkspace.tsx; sed -n 1885,1905p src/ed...', '', 'src/editor/PdfWorkspace.tsx'],
  ['grep -n "ScanningDoc\\|useReducedMotion" src/components/jobs/JobProgressPanel.tsx', 'search', '', 'Searching for ScanningDoc\\|useReducedMotion', 'ScanningDoc\\|useReducedMotion', ''],
  ['grep -rn "past_due\\|trialing" src | grep -v "src/lib/billing/" | head', 'search', '', 'Searching for past_due\\|trialing', 'past_due\\|trialing', ''],
  ['grep -rln "initiateConvert" app/api 2>/dev/null | head', 'search', '', 'Searching for initiateConvert', 'initiateConvert', ''],
  ['grep -c "Clock3" src/components/course-v1/CourseStudio.tsx', 'search', '', 'Searching for Clock3', 'Clock3', ''],
  ['ls -la src/components/blog/', 'ls', '', 'Listing files', '', ''],
  ['rg -n "webhooks" packages/sdk/src/contracts/executor.ts | head', 'search', '', 'Searching for webhooks', 'webhooks', ''],
  ['find src -name "*Hero*" -o -name "*hero*" | head', 'search', '', 'Searching for *Hero*', '*Hero*', ''],
]

const CODEX_FIXTURES: Fixture[] = [
  ["sed -n '1,180p' apps/web-app/src/components/app/signal-row.tsx", 'command', '', "Running sed -n '1,180p' apps/web-app/src/components/app/signal-row.tsx", '', 'apps/web-app/src/components/app/signal-row.tsx'],
  ["nl -ba apps/dashboard/app/layout.tsx | sed -n '1,30p'", 'command', '', "Running nl -ba apps/dashboard/app/layout.tsx | sed -n '1,30p'", '', 'apps/dashboard/app/layout.tsx'],
  ["sed -n '1,560p' app/page.tsx && sed -n '1,120p' app/globals.css", 'command', '', "Running sed -n '1,560p' app/page.tsx && sed -n '1,120p' app/globals.css", '', 'app/page.tsx'],
  ['rg -n "nb-border|nb-paper|@layer" app components lib app/globals.css', 'search', '', 'Searching for nb-border|nb-paper|@layer', 'nb-border|nb-paper|@layer', ''],
  ["rg --files components app | rg 'Auth|Login|Modal'", 'search', '', 'Searching for Auth|Login|Modal', 'Auth|Login|Modal', ''],
  ['ls -la api vercel.json .vercel 2>/dev/null || true', 'ls', '', 'Listing files', '', ''],
  ['find . -maxdepth 2 -type f | sort | head -120', 'search', '', 'Searching files', '', ''],
  ["find . -maxdepth 2 -iname 'design.md' -o -iname 'design*.md'", 'search', '', 'Searching for design.md', 'design.md', ''],
  ['tail -n 140 phases.md', 'read', 'phases.md', 'Reading phases.md', '', 'phases.md'],
  ["/bin/zsh -lc \"sed -n '1,120p' README.md\"", 'command', '', "Running sed -n '1,120p' README.md", '', 'README.md'],
  ["bash -lc 'rg -n \"TODO\" src'", 'search', '', 'Searching for TODO', 'TODO', ''],
  ["/bin/zsh -lc 'cat package.json'", 'read', 'package.json', 'Reading package.json', '', 'package.json'],
  ['git grep -n useEffect -- src', 'search', '', 'Searching files', 'useEffect', ''],
]

const PATCH_FIXTURES: Fixture[] = [
  ['grep --binary-files text needle file.txt', 'search', '', 'Searching files', 'needle', ''],
  ['grep -r --include-dir src needle .', 'search', '', 'Searching files', 'needle', ''],
  ['rg -d 2 needle src', 'search', '', 'Searching files', 'needle', ''],
  ['rg -E latin1 needle src', 'search', '', 'Searching files', 'needle', ''],
  ['grep -d skip needle file.txt', 'search', '', 'Searching files', 'needle', ''],
  ['grep -T needle file.txt', 'search', '', 'Searching files', 'needle', ''],
  ['grep --color needle file.txt', 'search', '', 'Searching files', 'needle', ''],
  ['grep -r needle src', 'search', '', 'Searching files', 'needle', ''],
  ['rg -r replacement needle src', 'search', '', 'Searching files', 'needle', ''],
  ["python3 - <<'PY'\nrg needle src\nPY", 'command', '', "Running python3 - <<'PY'\nrg needle src\nPY", '', ''],
  ["/bin/zsh -lc 'rg \"needle\" src'", 'search', '', 'Searching for needle', 'needle', ''],
  ['head -n 20 src/app.ts', 'read', 'src/app.ts', 'Reading app.ts', '', 'src/app.ts'],
  ['tail -n +5 logs/server.log', 'read', 'logs/server.log', 'Reading server.log', '', 'logs/server.log'],
  ['cat -n 123 other.txt', 'read', '123', 'Reading 123', '', '123'],
  ['head --lines=20 src/app.ts', 'read', 'src/app.ts', 'Reading app.ts', '', 'src/app.ts'],
  ['cat < src/app.ts', 'read', 'src/app.ts', 'Reading app.ts', '', 'src/app.ts'],
  ['cat README.md 2>/dev/null', 'read', 'README.md', 'Reading README.md', '', 'README.md'],
  ['env LC_ALL=C cat README.md', 'read', 'README.md', 'Reading README.md', '', 'README.md'],
  ["sed -n '1p;2p' src/app.ts", 'command', '', "Running sed -n '1p;2p' src/app.ts", '', 'src/app.ts'],
]

const LIST_FIXTURES: Fixture[] = [
  ['tree -L 2 src', 'ls', '', 'Listing files', '', ''],
  ['ls', 'ls', '', 'Listing files', '', ''],
  ['pwd', 'ls', '', 'Listing files', '', ''],
]

describe.each([
  ['claude code bash commands', CLAUDE_FIXTURES],
  ['codex commands', CODEX_FIXTURES],
  ['shapes earlier fixes covered', PATCH_FIXTURES],
  ['listings', LIST_FIXTURES],
])('shell command fixtures: %s', (_name, fixtures) => {
  it.each(fixtures)('%s', (command, kind, file, label, query, read) => {
    expect(shellCommandKind(command)).toBe(kind)
    expect(fileFromShellReadCommand(command)).toBe(file)
    expect(summarizeShellCommand(command)).toBe(label)
    expect(searchQueryFromShellCommand(command)).toBe(query)
    expect(readFromShellCommand(command)?.file ?? '').toBe(read)
  })
})
