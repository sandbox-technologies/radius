# `arch-audit` — Import Graph & Statistical Rot Analyzer

A fast, zero-dependency Rust static analyzer (`tools/arch-audit`) that builds the full and runtime-only TypeScript/JavaScript import graphs for Radius, measures architectural coupling and size tiers (`>1k`, `>3k`, `>5k`, `>8k` LOC), and runs 12 extended statistical rot signals across TS/TSX, git history, and `radius/native/` Swift/Obj-C++ sources.

Currently wired as an **inform-only** CI report (`.github/workflows/architecture-report.yml`) that writes a `base -> HEAD` architectural diff to the GitHub Actions Step Summary without failing PRs.

## Quick start

```sh
# Audit the current working tree (outputs Markdown summary + .arch-audit/report.json)
pnpm arch:audit

# Compare against origin/main (writes base.json, head.json, and a PR-style Markdown diff)
pnpm arch:audit -- --diff origin/main

# Fast static-only run without git-history mining (~480 ms)
pnpm arch:audit -- --no-git

# Emit D2, Graphviz DOT (sfdp), and GEXF 1.3 (Gephi / Gephi Lite) + auto-render SVGs
pnpm arch:audit -- --viz

# Run Rust unit tests
cargo test --manifest-path tools/arch-audit/Cargo.toml
```

## Signals included

### Import graph & architectural structure
- **Full (value+type) & runtime (value-only) directed graphs** with 99.9%+ internal alias/workspace resolution
- **Tarjan SCCs** (cycle knots, cycle ratio, condensation DAG depth)
- **Brandes exact betweenness centrality** (coupling chokepoints) and **all-pairs BFS propagation cost**
- **Louvain modularity** & folder-vs-community NMI
- **Architectural layer boundaries** (hard cross-process checks, cross-feature internal reaches, upward-layer edges, deep `../../../+` hops, Stable Dependencies Principle violations)
- **LOC size tiers** (`>1k`, `>3k`, `>5k`, `>8k` LOC), Gini concentration, composite `god_score`
- **Dead code & naming drift**: strict vs test-only orphans (across all `radius/test/` and `packages/*/test/`), unused exports, unused/phantom `radius/package.json` dependencies, default-import divergence, `as` renames, and parallel exported symbols

### 12 extended statistical & Radius-specific signals
1. **Hidden temporal co-change coupling** (`git log` pairs changing together with no static import edge)
2. **Churn × complexity hotspots** (30d/90d commit frequency, `fix:`/`revert:` recurrence, net rework ratio)
3. **Authorship fragmentation** (Shannon entropy of commit ownership + 60d distinct authors)
4. **Function / hook / closure size & nesting** (`max_fn_loc`, `>150 / >300 / >600` LOC functions, max nesting, cyclomatic complexity)
5. **React state & effect density** (`useState`, `useRef`, `useEffect`, `useMemo`, `useCallback`, max `useEffect` dep-array length)
6. **Listener / timer leak-risk symmetry** (`addEventListener`/`on`/`setInterval` vs removals)
7. **Type-safety & suppression debt** (`as any`, `as unknown as`, `@ts-ignore`/`@ts-expect-error`, `eslint-disable`, empty `catch {}`, plus `radius/typecheck-baseline.json` error counts per file)
8. **IPC channel graph** (unique channels, one-sided main/renderer channels, unshared cross-process duplicates)
9. **Env-var liveness audit** (`process.env.*` reads cross-referenced against scripts, docs, workflows, `.env.example`, and `radius/native/`)
10. **Entry-point transitive isolation** (static boot vs total runtime reach, runtime `electron` leaks in `radiusd.ts`, static `pi` pulls in `main/index.ts`)
11. **Source-text / regex test coupling ratio** (tests reading production source files with `readFileSync`)
12. **Native (`radius/native/`) Swift & Obj-C++ parity** (`>1k / >3k` LOC tiers, max function length, and git bug-fix churn)
