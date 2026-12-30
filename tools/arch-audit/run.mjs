#!/usr/bin/env node
/**
 * Architecture import-graph & statistical rot audit runner (inform-only).
 *
 * Usage:
 *   node tools/arch-audit/run.mjs                       # audit working tree
 *   node tools/arch-audit/run.mjs --diff origin/main    # diff base ref vs working tree
 *   node tools/arch-audit/run.mjs --diff <sha> --md <out.md> --out <dir> --max-commits 1000
 */

import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '../..')
const CRATE_DIR = __dirname
const BIN_NAME = process.platform === 'win32' ? 'arch-audit.exe' : 'arch-audit'
const BIN_PATH = path.join(CRATE_DIR, 'target', 'release', BIN_NAME)

function parseArgs(argv) {
  const opts = {
    diffBase: null,
    outDir: path.join(REPO_ROOT, '.arch-audit'),
    mdOut: null,
    maxCommits: 2000,
    noGit: false,
    viz: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--diff' && argv[i + 1]) {
      opts.diffBase = argv[++i]
    } else if (a === '--out' && argv[i + 1]) {
      opts.outDir = path.resolve(argv[++i])
    } else if (a === '--md' && argv[i + 1]) {
      opts.mdOut = path.resolve(argv[++i])
    } else if (a === '--max-commits' && argv[i + 1]) {
      opts.maxCommits = Number(argv[++i]) || 2000
    } else if (a === '--no-git') {
      opts.noGit = true
    } else if (a === '--viz') {
      opts.viz = true
    } else if (a === '--help' || a === '-h') {
      console.log(
        'Usage: node tools/arch-audit/run.mjs [--diff <base-ref>] [--out <dir>] [--md <file>] [--max-commits <n>] [--no-git] [--viz]',
      )
      process.exit(0)
    }
  }
  return opts
}

function ensureBinary() {
  const srcDir = path.join(CRATE_DIR, 'src')
  let needsBuild = !fs.existsSync(BIN_PATH)
  if (!needsBuild) {
    const binMtime = fs.statSync(BIN_PATH).mtimeMs
    const toCheck = [
      path.join(CRATE_DIR, 'Cargo.toml'),
      ...fs.readdirSync(srcDir).map((f) => path.join(srcDir, f)),
    ]
    for (const f of toCheck) {
      if (fs.statSync(f).mtimeMs > binMtime) {
        needsBuild = true
        break
      }
    }
  }
  if (!needsBuild) return

  const env = {
    ...process.env,
    PATH: `/opt/homebrew/opt/rustup/bin:${path.join(os.homedir(), '.cargo/bin')}:${process.env.PATH || ''}`,
  }
  const res = spawnSync('cargo', ['build', '--release', '--manifest-path', path.join(CRATE_DIR, 'Cargo.toml')], {
    stdio: 'inherit',
    env,
  })
  if (res.status !== 0) {
    throw new Error(`cargo build failed (exit ${res.status ?? 'null'}). Is rustc/cargo installed?`)
  }
}

function runAnalyzer(snapshotDir, outJson, gitRef, maxCommits, noGit, vizPrefix = null) {
  const args = [snapshotDir, outJson, '--export-full-graph']
  if (noGit) {
    args.push('--no-git')
  } else {
    args.push('--git-repo', REPO_ROOT, '--git-ref', gitRef, '--max-commits', String(maxCommits))
  }
  if (vizPrefix) {
    args.push(
      '--emit-d2',
      `${vizPrefix}.d2`,
      '--emit-dot',
      `${vizPrefix}.dot`,
      '--emit-gexf',
      `${vizPrefix}.gexf`,
    )
  }
  execFileSync(BIN_PATH, args, { stdio: ['ignore', 'inherit', 'inherit'] })
  if (vizPrefix) {
    spawnSync('d2', ['--layout=elk', '--theme=200', `${vizPrefix}.d2`, `${vizPrefix}-d2.svg`], {
      stdio: 'ignore',
    })
    spawnSync('sfdp', ['-Tsvg', `${vizPrefix}.dot`, '-o', `${vizPrefix}-sfdp.svg`], {
      stdio: 'ignore',
    })
  }
  return JSON.parse(fs.readFileSync(outJson, 'utf8'))
}

function exportRefToDir(ref, destDir) {
  fs.mkdirSync(destDir, { recursive: true })
  const tar = spawnSync('git', ['-C', REPO_ROOT, 'archive', ref], {
    maxBuffer: 256 * 1024 * 1024,
  })
  if (tar.status !== 0) {
    throw new Error(`git archive ${ref} failed: ${tar.stderr?.toString()}`)
  }
  const untar = spawnSync('tar', ['-x', '-C', destDir], {
    input: tar.stdout,
  })
  if (untar.status !== 0) {
    throw new Error(`tar extract for ${ref} failed: ${untar.stderr?.toString()}`)
  }
}

function fmtDelta(base, head, digits = 0, suffix = '') {
  const d = head - base
  if (Math.abs(d) < 1e-9) return '0'
  const sign = d > 0 ? '+' : ''
  const v = digits > 0 ? d.toFixed(digits) : Math.round(d).toLocaleString()
  return `${sign}${v}${suffix}`
}

function renderSingleMarkdown(r) {
  const s = r.summary
  const lines = [
    '## Architecture & Statistical Rot Report',
    '',
    `Analyzed **${s.prod_files.toLocaleString()}** TS/JS production files (${s.total_loc.toLocaleString()} LOC), **${s.test_files.toLocaleString()}** tests, and **${s.native_files.toLocaleString()}** native Swift/Obj-C++ files (${s.native_loc.toLocaleString()} LOC) in ${r.elapsed_ms} ms.`,
    '',
    '### Core Import-Graph & Size Metrics',
    '| Metric | Value |',
    '| --- | ---: |',
    `| Runtime edges / Full (val+type) edges | ${s.edges_runtime.toLocaleString()} / ${s.edges_full.toLocaleString()} |`,
    `| Runtime SCCs (nodes / largest knot) | ${s.scc_count_runtime} (${s.scc_nodes_runtime} nodes / max **${s.largest_scc_runtime}**) |`,
    `| Full (val+type) SCCs (nodes / largest) | ${s.scc_count_full} (${s.scc_nodes_full} nodes / max ${s.largest_scc_full}) |`,
    `| Runtime propagation cost | ${(s.propagation_cost_rt * 100).toFixed(2)}% |`,
    `| Louvain modularity / Folder NMI | ${s.louvain_modularity.toFixed(3)} / ${s.folder_community_nmi.toFixed(3)} |`,
    `| Hard process-boundary violations | ${s.boundary_violations_hard} |`,
    `| Internal boundary leaks / Deep \`../../../+\` | ${s.boundary_violations_total} / ${s.deep_relative_imports} |`,
    `| TS LOC tiers (\`>1k\` / \`>3k\` / \`>5k\` / \`>8k\`) | ${r.loc_tiers.gt_1k.count} / ${r.loc_tiers.gt_3k.count} / ${r.loc_tiers.gt_5k.count} / ${r.loc_tiers.gt_8k.count} |`,
    `| Native LOC tiers (\`>1k\` / \`>3k\`) | ${s.native_gt_1k} / ${s.native_gt_3k} |`,
    `| Orphans (strict / test-only) | ${s.orphans_strict} / ${s.orphans_test_only} |`,
    `| Unused exports / Parallel exported symbols | ${s.unused_exports_total.toLocaleString()} / ${s.parallel_impl_symbols} |`,
    '',
    '### Extended Architectural & Code-Shape Signals',
    '| Signal | Value |',
    '| --- | ---: |',
    `| Hidden co-change pairs (no static import edge) | ${s.hidden_cochange_pairs} |`,
    `| Oversized functions (\`>150\` / \`>300\` / \`>600\` LOC) | ${s.fn_gt_150} / ${s.fn_gt_300} / ${s.fn_gt_600} |`,
    `| High React state/effect density files | ${s.high_react_density_files} |`,
    `| Listener/timer leak-risk files (\`+adds - removes >= 3\`) | ${s.listener_leak_risk_files} |`,
    `| Type debt (\`as any\` / \`as unknown as\` / empty \`catch\`) | ${s.as_any_total} / ${s.as_unknown_as_total} / ${s.empty_catch_total} |`,
    `| \`typecheck-baseline.json\` errors | ${s.typecheck_baseline_errors.toLocaleString()} |`,
    `| IPC channels (unique / one-sided / unshared dup) | ${s.ipc_unique_channels} / ${s.ipc_one_sided_channels} / ${s.ipc_unshared_duplicates} |`,
    `| Env vars (prod unique / dormant) | ${s.env_prod_vars} / ${s.env_dormant_vars} |`,
    `| \`radiusd.ts\` transitive runtime \`electron\` imports | ${s.radiusd_electron_rt_files} |`,
    `| Source-text coupled tests | ${s.source_text_coupled_tests} (${(s.source_text_test_ratio * 100).toFixed(1)}%) |`,
    '',
  ]
  return lines.join('\n')
}

function renderDiffMarkdown(baseRef, base, head) {
  const b = base.summary
  const h = head.summary
  const rows = [
    ['Production files', b.prod_files.toLocaleString(), h.prod_files.toLocaleString(), fmtDelta(b.prod_files, h.prod_files)],
    ['Production LOC', b.total_loc.toLocaleString(), h.total_loc.toLocaleString(), fmtDelta(b.total_loc, h.total_loc)],
    ['Runtime edges', b.edges_runtime.toLocaleString(), h.edges_runtime.toLocaleString(), fmtDelta(b.edges_runtime, h.edges_runtime)],
    ['Giant runtime SCC (nodes)', String(b.largest_scc_runtime), String(h.largest_scc_runtime), fmtDelta(b.largest_scc_runtime, h.largest_scc_runtime)],
    ['Total runtime SCC nodes', String(b.scc_nodes_runtime), String(h.scc_nodes_runtime), fmtDelta(b.scc_nodes_runtime, h.scc_nodes_runtime)],
    ['Runtime propagation cost', `${(b.propagation_cost_rt * 100).toFixed(2)}%`, `${(h.propagation_cost_rt * 100).toFixed(2)}%`, fmtDelta(b.propagation_cost_rt * 100, h.propagation_cost_rt * 100, 2, '%')],
    ['Louvain modularity', b.louvain_modularity.toFixed(3), h.louvain_modularity.toFixed(3), fmtDelta(b.louvain_modularity, h.louvain_modularity, 3)],
    ['Hard boundary violations', String(b.boundary_violations_hard), String(h.boundary_violations_hard), fmtDelta(b.boundary_violations_hard, h.boundary_violations_hard)],
    ['Internal boundary leaks', String(b.boundary_violations_total), String(h.boundary_violations_total), fmtDelta(b.boundary_violations_total, h.boundary_violations_total)],
    ['LOC tiers (`>1k / >3k / >5k / >8k`)', `${base.loc_tiers.gt_1k.count} / ${base.loc_tiers.gt_3k.count} / ${base.loc_tiers.gt_5k.count} / ${base.loc_tiers.gt_8k.count}`, `${head.loc_tiers.gt_1k.count} / ${head.loc_tiers.gt_3k.count} / ${head.loc_tiers.gt_5k.count} / ${head.loc_tiers.gt_8k.count}`, `${fmtDelta(base.loc_tiers.gt_1k.count, head.loc_tiers.gt_1k.count)} / ${fmtDelta(base.loc_tiers.gt_3k.count, head.loc_tiers.gt_3k.count)}`],
    ['Orphans (strict / test-only)', `${b.orphans_strict} / ${b.orphans_test_only}`, `${h.orphans_strict} / ${h.orphans_test_only}`, `${fmtDelta(b.orphans_strict, h.orphans_strict)} / ${fmtDelta(b.orphans_test_only, h.orphans_test_only)}`],
    ['Functions > 300 LOC', String(b.fn_gt_300), String(h.fn_gt_300), fmtDelta(b.fn_gt_300, h.fn_gt_300)],
    ['High React density files', String(b.high_react_density_files), String(h.high_react_density_files), fmtDelta(b.high_react_density_files, h.high_react_density_files)],
    ['Listener leak-risk files', String(b.listener_leak_risk_files), String(h.listener_leak_risk_files), fmtDelta(b.listener_leak_risk_files, h.listener_leak_risk_files)],
    ['Empty `catch {}` / `as any`', `${b.empty_catch_total} / ${b.as_any_total}`, `${h.empty_catch_total} / ${h.as_any_total}`, `${fmtDelta(b.empty_catch_total, h.empty_catch_total)} / ${fmtDelta(b.as_any_total, h.as_any_total)}`],
    ['`typecheck-baseline.json` errors', b.typecheck_baseline_errors.toLocaleString(), h.typecheck_baseline_errors.toLocaleString(), fmtDelta(b.typecheck_baseline_errors, h.typecheck_baseline_errors)],
    ['IPC one-sided / unshared dup', `${b.ipc_one_sided_channels} / ${b.ipc_unshared_duplicates}`, `${h.ipc_one_sided_channels} / ${h.ipc_unshared_duplicates}`, `${fmtDelta(b.ipc_one_sided_channels, h.ipc_one_sided_channels)} / ${fmtDelta(b.ipc_unshared_duplicates, h.ipc_unshared_duplicates)}`],
    ['Dormant env vars', String(b.env_dormant_vars), String(h.env_dormant_vars), fmtDelta(b.env_dormant_vars, h.env_dormant_vars)],
    ['`radiusd.ts` runtime `electron` files', String(b.radiusd_electron_rt_files), String(h.radiusd_electron_rt_files), fmtDelta(b.radiusd_electron_rt_files, h.radiusd_electron_rt_files)],
    ['Source-text coupled tests', String(b.source_text_coupled_tests), String(h.source_text_coupled_tests), fmtDelta(b.source_text_coupled_tests, h.source_text_coupled_tests)],
    ['Native files `>1k` / `>3k` LOC', `${b.native_gt_1k} / ${b.native_gt_3k}`, `${h.native_gt_1k} / ${h.native_gt_3k}`, `${fmtDelta(b.native_gt_1k, h.native_gt_1k)} / ${fmtDelta(b.native_gt_3k, h.native_gt_3k)}`],
  ]

  const lines = [
    `## Architecture & Rot Diff (\`${baseRef}\` -> \`HEAD\`) — Inform-Only`,
    '',
    '| Metric | Base | Head | Delta |',
    '| --- | ---: | ---: | ---: |',
    ...rows.map(([m, bv, hv, dv]) => `| ${m} | ${bv} | ${hv} | ${dv} |`),
    '',
  ]

  // Newly stranded orphans
  const baseStrict = new Set(base.orphans_strict_list.map((o) => o.path))
  const baseTestOnly = new Set(base.orphans_test_only_list.map((o) => o.path))
  const newStrict = head.orphans_strict_list.filter((o) => !baseStrict.has(o.path))
  const newTestOnly = head.orphans_test_only_list.filter((o) => !baseTestOnly.has(o.path))
  if (newStrict.length > 0 || newTestOnly.length > 0) {
    lines.push('### Newly Stranded Orphans')
    for (const o of newStrict.slice(0, 15)) {
      lines.push(`- \`${o.path}\` (${o.loc} LOC) — strict orphan (0 prod & 0 test importers)`)
    }
    for (const o of newTestOnly.slice(0, 15)) {
      lines.push(`- \`${o.path}\` (${o.loc} LOC) — test-only orphan (0 prod importers)`)
    }
    lines.push('')
  }

  // Giant runtime SCC membership changes
  const baseScc = new Set(base.sccs_runtime[0]?.files || [])
  const headScc = new Set(head.sccs_runtime[0]?.files || [])
  const addedScc = [...headScc].filter((f) => !baseScc.has(f)).sort()
  const removedScc = [...baseScc].filter((f) => !headScc.has(f)).sort()
  if (addedScc.length > 0 || removedScc.length > 0) {
    lines.push(`### Giant Runtime SCC Changes (${baseScc.size} -> ${headScc.size} nodes)`)
    if (addedScc.length > 0) {
      lines.push(`- **Added (${addedScc.length}):** ${addedScc.slice(0, 12).map((f) => `\`${f}\``).join(', ')}`)
    }
    if (removedScc.length > 0) {
      lines.push(`- **Removed (${removedScc.length}):** ${removedScc.slice(0, 12).map((f) => `\`${f}\``).join(', ')}`)
    }
    lines.push('')
  }

  // Files crossing >1k or >3k LOC upward
  const baseGt1k = new Set(base.loc_tiers.gt_1k.files.map((f) => f.path))
  const newGt1k = head.loc_tiers.gt_1k.files.filter((f) => !baseGt1k.has(f.path))
  if (newGt1k.length > 0) {
    lines.push('### Files Newly Crossing `> 1,000 LOC`')
    for (const f of newGt1k.slice(0, 10)) {
      lines.push(`- \`${f.path}\` (${f.loc.toLocaleString()} LOC, max fn ${f.max_fn_loc} LOC, fan-out ${f.fan_out})`)
    }
    lines.push('')
  }

  // Entry-point reachability table
  const baseEpMap = Object.fromEntries(base.entry_point_isolation.map((e) => [e.path, e]))
  lines.push('### Entry-Point Transitive Reach (Static Boot vs Total Runtime)')
  lines.push('| Entry Point | Static Reach (LOC) | Total Reach (LOC) | Runtime `electron` | Runtime `pi` |')
  lines.push('| --- | ---: | ---: | ---: | ---: |')
  for (const ep of head.entry_point_isolation) {
    const bep = baseEpMap[ep.path]
    const dStat = bep ? ` (${fmtDelta(bep.static_reachable_files, ep.static_reachable_files)}f)` : ' (new)'
    const dTot = bep ? ` (${fmtDelta(bep.reachable_files, ep.reachable_files)}f)` : ' (new)'
    lines.push(
      `| \`${ep.path}\` | ${ep.static_reachable_files}f / ${(ep.static_reachable_loc / 1000).toFixed(0)}k${dStat} | ${ep.reachable_files}f / ${(ep.reachable_loc / 1000).toFixed(0)}k${dTot} | ${ep.electron_rt_count} | ${ep.pi_rt_count} |`,
    )
  }
  lines.push('')

  return lines.join('\n')
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  ensureBinary()
  fs.mkdirSync(opts.outDir, { recursive: true })

  let markdown
  if (opts.diffBase) {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'radius-arch-base-'))
    try {
      exportRefToDir(opts.diffBase, tmpBase)
      const baseJson = path.join(opts.outDir, 'base.json')
      const headJson = path.join(opts.outDir, 'head.json')
      const baseReport = runAnalyzer(
        tmpBase,
        baseJson,
        opts.diffBase,
        opts.maxCommits,
        opts.noGit,
        opts.viz ? path.join(opts.outDir, 'base') : null,
      )
      const headReport = runAnalyzer(
        REPO_ROOT,
        headJson,
        'HEAD',
        opts.maxCommits,
        opts.noGit,
        opts.viz ? path.join(opts.outDir, 'head') : null,
      )
      markdown = renderDiffMarkdown(opts.diffBase, baseReport, headReport)
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true })
    }
  } else {
    const outJson = path.join(opts.outDir, 'report.json')
    const report = runAnalyzer(
      REPO_ROOT,
      outJson,
      'HEAD',
      opts.maxCommits,
      opts.noGit,
      opts.viz ? path.join(opts.outDir, 'graph') : null,
    )
    markdown = renderSingleMarkdown(report)
  }

  if (opts.mdOut) {
    fs.mkdirSync(path.dirname(opts.mdOut), { recursive: true })
    fs.writeFileSync(opts.mdOut, markdown)
  }
  process.stdout.write(markdown)
}

main()
