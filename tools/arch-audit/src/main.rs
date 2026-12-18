mod export;
mod git_signals;
mod graph;
mod json;
mod lexer;
mod resolver;
mod signals;

use std::collections::{HashMap, HashSet, VecDeque};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Instant;

use export::{emit_d2, emit_dot, emit_gexf, ExportContext};
use git_signals::{collect_git_history, compute_hidden_cochange, GitHistoryData};
use graph::{
    brandes_betweenness, condensation_dag_stats, gini, lift_ratio, louvain_communities,
    normalized_mutual_info, reachability_and_propagation, spearman, tarjan_scc,
};
use json::{escape_str, fmt_f64};
use lexer::{parse_source, ParsedFile};
use resolver::{
    check_boundary, classify_layer, count_parent_hops, folder_group, Layer, ResolveResult, Resolver,
};
use signals::{
    analyze_file_signals, audit_env_vars, audit_ipc_channels, audit_native_sources,
    audit_source_text_tests, collect_shared_string_literals, parse_typecheck_baseline,
    FileCodeSignals,
};

fn is_source_ext(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|e| e.to_str()),
        Some("ts" | "tsx" | "mts" | "cts" | "js" | "jsx" | "mjs")
    )
}

fn is_test_or_decl(rel: &str) -> bool {
    rel.ends_with(".d.ts")
        || rel.ends_with(".d.mts")
        || rel.ends_with(".test.ts")
        || rel.ends_with(".test.tsx")
        || rel.ends_with(".test.js")
        || rel.ends_with(".spec.ts")
        || rel.ends_with(".spec.tsx")
        || rel.ends_with(".stories.ts")
        || rel.ends_with(".stories.tsx")
        || rel.contains("/__tests__/")
        || rel.contains("/__mocks__/")
        || rel.contains("/fixtures/")
}

fn walk_dir(root: &Path, dir: &Path, out: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if matches!(
            name_str.as_ref(),
            "node_modules" | "dist" | "out" | ".git" | "build" | ".tsbuild" | "coverage" | "target"
        ) {
            continue;
        }
        if path.is_dir() {
            walk_dir(root, &path, out);
        } else if is_source_ext(&path) {
            if let Ok(rel) = path.strip_prefix(root) {
                out.push(rel.to_string_lossy().replace('\\', "/"));
            }
        }
    }
}

fn known_entry_points(files: &HashSet<String>) -> HashSet<String> {
    let mut entries = HashSet::new();
    let fixed = [
        "radius/src/main/index.ts",
        "radius/src/main/radiusd/radiusd.ts",
        "radius/src/main/features/rampart/model-worker.ts",
        "radius/src/main/lib/agent-runtime/host/agent-host-entry.ts",
        "radius/src/main/lib/agent-runtime/extensions/agent-harness-worker.ts",
        "radius/src/main/features/profiles/import/browser-import-discovery-worker.ts",
        "radius/src/main/features/profiles/import/browser-import-read-worker.ts",
        "radius/src/main/lib/project-git/project-git-worker.ts",
        "radius/src/main/lib/chat/chat-storage-worker.ts",
        "radius/src/main/features/tabs/recently-closed-storage-worker.ts",
        "radius/src/preload/index.ts",
        "radius/src/preload/dialog-window.ts",
        "radius/src/preload/contentview-keybindings.ts",
        "radius/src/renderer/main.tsx",
        "radius/src/renderer/internal-pages/chat/boot.ts",
        "radius/src/renderer/internal-pages/chat/main.tsx",
        "radius/src/renderer/internal-pages/dialog-playground/main.tsx",
        "radius/src/renderer/internal-pages/diffs/main.tsx",
        "radius/src/renderer/internal-pages/file-viewer-lab/main.tsx",
        "radius/src/renderer/internal-pages/files/boot.ts",
        "radius/src/renderer/internal-pages/files/main.tsx",
        "radius/src/renderer/internal-pages/newtab/main.tsx",
        "radius/src/renderer/internal-pages/project-settings/main.tsx",
        "radius/src/renderer/internal-pages/terminal/boot.ts",
        "radius/src/renderer/internal-pages/terminal/main.tsx",
        "packages/radius-cli/src/index.ts",
        "packages/radius-cli/src/cli.ts",
        "packages/radius-cli/src/radius.ts",
        "packages/radius-cli/src/protocol.ts",
        "packages/radius-cli/src/machines-api.ts",
        "packages/profile-extractor/src/cli.ts",
        "packages/profile-extractor/src/index.ts",
        "packages/brand/src/index.ts",
        "packages/brand/src/assets.ts",
        "packages/brand/src/tokens.ts",
        "packages/brand-icons/src/index.tsx",
        "packages/brand-icons/src/glyphs.ts",
        "packages/brand-icons/src/file-icons/index.mts",
        "packages/browser-runtime/src/index.ts",
        "packages/browser-runtime/src/contracts.ts",
        "packages/browser-runtime/src/session.ts",
        "packages/browser-runtime/src/client.ts",
        "packages/browser-runtime/src/electron-driver.ts",
        "packages/browser-runtime/src/react.ts",
        "packages/chat-agents/src/index.ts",
        "packages/chat-core/src/index.ts",
        "packages/chat-ui/src/index.ts",
        "packages/chat-ui/src/radius/index.ts",
        "packages/contracts/src/index.ts",
        "packages/contracts/src/browser-sync.ts",
        "packages/contracts/src/cloud-agents.ts",
        "packages/ghostty-terminal/src/index.ts",
        "packages/logger/src/index.ts",
        "packages/observability/src/index.ts",
        "packages/ui/src/index.ts",
    ];
    for e in fixed {
        if files.contains(e) {
            entries.insert(e.to_string());
        }
    }
    entries
}

fn is_legacy_rename_pattern(orig: &str, alias: &str) -> bool {
    let lower = alias.to_lowercase();
    let markers = [
        "old",
        "legacy",
        "v1",
        "v2",
        "v3",
        "prev",
        "raw",
        "orig",
        "compat",
        "fallback",
        "deprecated",
        "internal",
        "base",
        "default",
        "impl",
        "inner",
        "local",
    ];
    for m in markers {
        if lower.contains(m) && !orig.to_lowercase().contains(m) {
            return true;
        }
    }
    false
}

fn is_generic_export_name(name: &str) -> bool {
    matches!(
        name,
        "default"
            | "__test"
            | "Props"
            | "State"
            | "Options"
            | "Config"
            | "Context"
            | "Provider"
            | "Error"
            | "Result"
            | "Item"
            | "Entry"
            | "Event"
            | "Action"
            | "Status"
            | "Mode"
            | "Kind"
            | "Type"
            | "Data"
            | "Metadata"
            | "Summary"
            | "Snapshot"
            | "Payload"
            | "Request"
            | "Response"
            | "Handler"
            | "Client"
            | "Server"
            | "Service"
            | "Store"
            | "Manager"
            | "Controller"
            | "init"
            | "reset"
            | "clear"
            | "close"
            | "dispose"
            | "start"
            | "stop"
            | "run"
            | "main"
            | "render"
            | "create"
            | "update"
            | "remove"
            | "get"
            | "set"
            | "index"
            | "VERSION"
            | "SCHEMA_VERSION"
    )
}

fn parse_package_json_deps(pkg_path: &Path) -> (HashSet<String>, HashSet<String>) {
    let mut deps = HashSet::new();
    let mut dev_deps = HashSet::new();
    let Ok(text) = fs::read_to_string(pkg_path) else {
        return (deps, dev_deps);
    };
    for section in [
        "\"dependencies\"",
        "\"devDependencies\"",
        "\"optionalDependencies\"",
    ] {
        let target = if section == "\"devDependencies\"" {
            &mut dev_deps
        } else {
            &mut deps
        };
        if let Some(pos) = text.find(section) {
            if let Some(open) = text[pos..].find('{') {
                let start = pos + open + 1;
                if let Some(close) = text[start..].find('}') {
                    let block = &text[start..start + close];
                    for line in block.lines() {
                        let t = line.trim();
                        if t.starts_with('"') {
                            if let Some(end_q) = t[1..].find('"') {
                                target.insert(t[1..1 + end_q].to_string());
                            }
                        }
                    }
                }
            }
        }
    }
    (deps, dev_deps)
}

fn reachable_set(start: usize, adj: &[Vec<usize>]) -> Vec<bool> {
    let mut vis = vec![false; adj.len()];
    let mut q = VecDeque::new();
    vis[start] = true;
    q.push_back(start);
    while let Some(u) = q.pop_front() {
        for &v in &adj[u] {
            if !vis[v] {
                vis[v] = true;
                q.push_back(v);
            }
        }
    }
    vis
}

fn main() {
    let t0 = Instant::now();
    let args: Vec<String> = env::args().collect();
    if args.len() < 3 {
        eprintln!(
            "Usage: arch-audit <snapshot_root> <out_json> [--git-repo <path>] [--git-ref <ref>] [--max-commits <N>] [--export-full-graph]"
        );
        std::process::exit(1);
    }
    let root = PathBuf::from(&args[1]);
    let out_json = &args[2];
    let mut git_repo: Option<PathBuf> = None;
    let mut git_ref = "HEAD".to_string();
    let mut max_commits: usize = 5000;
    let mut no_git = false;
    let mut export_full_graph = false;
    let mut emit_d2_path: Option<String> = None;
    let mut emit_dot_path: Option<String> = None;
    let mut emit_gexf_path: Option<String> = None;

    let mut i = 3;
    while i < args.len() {
        match args[i].as_str() {
            "--git-repo" if i + 1 < args.len() => {
                git_repo = Some(PathBuf::from(&args[i + 1]));
                i += 2;
            }
            "--git-ref" if i + 1 < args.len() => {
                git_ref = args[i + 1].clone();
                i += 2;
            }
            "--max-commits" if i + 1 < args.len() => {
                max_commits = args[i + 1].parse().unwrap_or(5000);
                i += 2;
            }
            "--no-git" => {
                no_git = true;
                i += 1;
            }
            "--export-full-graph" => {
                export_full_graph = true;
                i += 1;
            }
            "--emit-d2" if i + 1 < args.len() => {
                emit_d2_path = Some(args[i + 1].clone());
                i += 2;
            }
            "--emit-dot" if i + 1 < args.len() => {
                emit_dot_path = Some(args[i + 1].clone());
                i += 2;
            }
            "--emit-gexf" if i + 1 < args.len() => {
                emit_gexf_path = Some(args[i + 1].clone());
                i += 2;
            }
            _ => i += 1,
        }
    }

    // 1. Discover production & test source files
    let mut all_files = Vec::new();
    let radius_src = root.join("radius/src");
    if radius_src.is_dir() {
        walk_dir(&root, &radius_src, &mut all_files);
    }
    let pkgs_dir = root.join("packages");
    if let Ok(entries) = fs::read_dir(&pkgs_dir) {
        for e in entries.flatten() {
            let src = e.path().join("src");
            if src.is_dir() {
                walk_dir(&root, &src, &mut all_files);
            }
        }
    }
    all_files.sort();

    let mut prod_files: Vec<String> = Vec::new();
    let mut test_files: Vec<String> = Vec::new();
    for f in all_files {
        if is_test_or_decl(&f) {
            test_files.push(f);
        } else {
            prod_files.push(f);
        }
    }
    let radius_test = root.join("radius/test");
    if radius_test.is_dir() {
        walk_dir(&root, &radius_test, &mut test_files);
    }
    if let Ok(entries) = fs::read_dir(&pkgs_dir) {
        for e in entries.flatten() {
            let tdir = e.path().join("test");
            if tdir.is_dir() {
                walk_dir(&root, &tdir, &mut test_files);
            }
        }
    }
    test_files.sort();
    test_files.dedup();

    // 2. Parallel parse of imports/exports + per-file code-shape/React/listener/type/IPC/env signals
    let n_threads = thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .min(12);

    let parse_prod_parallel = |paths: &[String]| -> (Vec<ParsedFile>, Vec<FileCodeSignals>) {
        let len = paths.len();
        if len == 0 {
            return (Vec::new(), Vec::new());
        }
        let chunk_size = (len + n_threads - 1) / n_threads;
        let results: Vec<Vec<(ParsedFile, FileCodeSignals)>> = thread::scope(|s| {
            let mut handles = Vec::new();
            for chunk in paths.chunks(chunk_size) {
                let root_ref = &root;
                handles.push(s.spawn(move || {
                    chunk
                        .iter()
                        .map(|rel| {
                            let src = fs::read_to_string(root_ref.join(rel)).unwrap_or_default();
                            let pf = parse_source(&src);
                            let sig = analyze_file_signals(&src);
                            (pf, sig)
                        })
                        .collect::<Vec<_>>()
                }));
            }
            handles.into_iter().map(|h| h.join().unwrap()).collect()
        });
        let mut pfs = Vec::with_capacity(len);
        let mut sigs = Vec::with_capacity(len);
        for (pf, sig) in results.into_iter().flatten() {
            pfs.push(pf);
            sigs.push(sig);
        }
        (pfs, sigs)
    };

    let parse_tests_parallel = |paths: &[String]| -> Vec<ParsedFile> {
        let len = paths.len();
        if len == 0 {
            return Vec::new();
        }
        let chunk_size = (len + n_threads - 1) / n_threads;
        let results: Vec<Vec<ParsedFile>> = thread::scope(|s| {
            let mut handles = Vec::new();
            for chunk in paths.chunks(chunk_size) {
                let root_ref = &root;
                handles.push(s.spawn(move || {
                    chunk
                        .iter()
                        .map(|rel| {
                            let src = fs::read_to_string(root_ref.join(rel)).unwrap_or_default();
                            parse_source(&src)
                        })
                        .collect::<Vec<_>>()
                }));
            }
            handles.into_iter().map(|h| h.join().unwrap()).collect()
        });
        results.into_iter().flatten().collect()
    };

    let (parsed_prod, mut file_signals) = parse_prod_parallel(&prod_files);
    let parsed_test = parse_tests_parallel(&test_files);

    // Signal #7: attach radius/typecheck-baseline.json counts per file
    let (baseline_ts_total, baseline_ts_map) = parse_typecheck_baseline(&root);
    for (u, path) in prod_files.iter().enumerate() {
        if let Some(&cnt) = baseline_ts_map.get(path) {
            file_signals[u].baseline_ts_errors = cnt;
        }
    }

    let n = prod_files.len();
    let resolver = Resolver::new(&prod_files);
    let path_to_idx: HashMap<String, usize> = prod_files
        .iter()
        .enumerate()
        .map(|(i, p)| (p.clone(), i))
        .collect();
    let layers: Vec<Layer> = prod_files.iter().map(|p| classify_layer(p)).collect();
    let folders: Vec<String> = prod_files.iter().map(|p| folder_group(p)).collect();
    let locs: Vec<usize> = parsed_prod.iter().map(|p| p.total_loc).collect();
    let code_locs: Vec<usize> = parsed_prod.iter().map(|p| p.code_loc).collect();

    // Test importers
    let mut test_imported: HashSet<usize> = HashSet::new();
    for (tf, pf) in test_files.iter().zip(parsed_test.iter()) {
        for imp in &pf.imports {
            if let ResolveResult::Internal(target) = resolver.resolve(tf, &imp.specifier) {
                if let Some(&tidx) = path_to_idx.get(&target) {
                    test_imported.insert(tidx);
                }
            }
        }
    }

    // 3. Build directed graphs (full + runtime) and collect structural signals
    let mut adj_full: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut rev_full: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut adj_rt: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut adj_rt_static: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut rev_rt: Vec<Vec<usize>> = vec![Vec::new(); n];

    let mut full_edge_set: HashSet<(usize, usize)> = HashSet::new();
    let mut rt_edge_set: HashSet<(usize, usize)> = HashSet::new();
    let mut rt_static_edge_set: HashSet<(usize, usize)> = HashSet::new();
    let mut direct_edge_paths: HashSet<(String, String)> = HashSet::new();

    let mut violations_total = 0usize;
    let mut violations_hard = 0usize;
    let mut node_boundary_violations = vec![0usize; n];
    let mut node_deep_relatives = vec![0usize; n];
    let mut deep_relative_count = 0usize;

    let mut radius_ext_imports: HashMap<String, usize> = HashMap::new();
    let mut node_imports_electron_rt = vec![false; n];
    let mut node_ext_rt_pkgs: Vec<HashSet<String>> = vec![HashSet::new(); n];

    let mut default_names: HashMap<usize, HashMap<String, usize>> = HashMap::new();
    let mut as_renames: Vec<(usize, usize, String, String, bool)> = Vec::new();
    let mut node_as_renames = vec![0usize; n];

    let mut imported_symbols: Vec<HashSet<String>> = vec![HashSet::new(); n];
    let mut all_exports_consumed = vec![false; n];
    let mut star_reexport_edges: Vec<(usize, usize)> = Vec::new();
    let mut unresolved_rel_count = 0usize;

    for u in 0..n {
        let from_path = &prod_files[u];
        let from_layer = &layers[u];
        for imp in &parsed_prod[u].imports {
            if count_parent_hops(&imp.specifier) >= 3 {
                node_deep_relatives[u] += 1;
                deep_relative_count += 1;
            }
            match resolver.resolve(from_path, &imp.specifier) {
                ResolveResult::Internal(target) => {
                    if let Some(&v) = path_to_idx.get(&target) {
                        if u != v {
                            if full_edge_set.insert((u, v)) {
                                adj_full[u].push(v);
                                rev_full[v].push(u);
                                direct_edge_paths.insert((from_path.clone(), target.clone()));
                            }
                            if !imp.is_type_only && rt_edge_set.insert((u, v)) {
                                adj_rt[u].push(v);
                                rev_rt[v].push(u);
                            }
                            if !imp.is_type_only && !imp.is_dynamic && rt_static_edge_set.insert((u, v)) {
                                adj_rt_static[u].push(v);
                            }
                            if let Some(kind) = check_boundary(
                                from_path,
                                from_layer,
                                &target,
                                &layers[v],
                                &imp.specifier,
                            ) {
                                node_boundary_violations[u] += 1;
                                violations_total += 1;
                                if kind.is_hard() {
                                    violations_hard += 1;
                                }
                            }
                        }
                        if let Some(ref def_name) = imp.default_name {
                            *default_names
                                .entry(v)
                                .or_default()
                                .entry(def_name.clone())
                                .or_insert(0) += 1;
                            imported_symbols[v].insert("default".to_string());
                        }
                        if imp.namespace_name.is_some() || imp.is_dynamic {
                            all_exports_consumed[v] = true;
                        }
                        if imp.is_star_reexport {
                            star_reexport_edges.push((u, v));
                        }
                        for b in &imp.named {
                            imported_symbols[v].insert(b.imported.clone());
                            if !imp.is_reexport && b.imported != b.local && b.imported != "default"
                            {
                                let legacy = is_legacy_rename_pattern(&b.imported, &b.local);
                                node_as_renames[u] += 1;
                                as_renames.push((u, v, b.imported.clone(), b.local.clone(), legacy));
                            }
                        }
                    }
                }
                ResolveResult::External(pkg) => {
                    if from_path.starts_with("radius/src/") {
                        *radius_ext_imports.entry(pkg.clone()).or_insert(0) += 1;
                    }
                    if !imp.is_type_only {
                        if pkg == "electron" {
                            node_imports_electron_rt[u] = true;
                        }
                        node_ext_rt_pkgs[u].insert(pkg);
                    }
                }
                ResolveResult::UnresolvedRelative => {
                    unresolved_rel_count += 1;
                }
                ResolveResult::Builtin | ResolveResult::Asset => {}
            }
        }
    }

    // Fixed-point star re-export propagation
    for _ in 0..8 {
        let mut changed = false;
        for &(reexporter, source) in &star_reexport_edges {
            if all_exports_consumed[reexporter] && !all_exports_consumed[source] {
                all_exports_consumed[source] = true;
                changed = true;
            }
            let syms: Vec<String> = imported_symbols[reexporter].iter().cloned().collect();
            for s in syms {
                if imported_symbols[source].insert(s) {
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }

    // 4. Graph algorithms
    let (sccs_rt, node_to_scc_rt) = tarjan_scc(n, &adj_rt);
    let (sccs_full, node_to_scc_full) = tarjan_scc(n, &adj_full);
    let (dag_depth_rt, dag_edges_rt) = condensation_dag_stats(&sccs_rt, &node_to_scc_rt, &adj_rt);
    let (dag_depth_full, dag_edges_full) =
        condensation_dag_stats(&sccs_full, &node_to_scc_full, &adj_full);

    let mut nontrivial_sccs_rt: Vec<Vec<usize>> =
        sccs_rt.iter().filter(|c| c.len() > 1).cloned().collect();
    nontrivial_sccs_rt.sort_by(|a, b| b.len().cmp(&a.len()));
    let mut nontrivial_sccs_full: Vec<Vec<usize>> =
        sccs_full.iter().filter(|c| c.len() > 1).cloned().collect();
    nontrivial_sccs_full.sort_by(|a, b| b.len().cmp(&a.len()));

    let mut in_scc_rt = vec![false; n];
    for c in &nontrivial_sccs_rt {
        for &u in c {
            in_scc_rt[u] = true;
        }
    }
    let mut in_scc_full = vec![false; n];
    for c in &nontrivial_sccs_full {
        for &u in c {
            in_scc_full[u] = true;
        }
    }
    let nodes_in_scc_rt = in_scc_rt.iter().filter(|&&b| b).count();
    let nodes_in_scc_full = in_scc_full.iter().filter(|&&b| b).count();
    let loc_in_scc_rt: usize = (0..n).filter(|&i| in_scc_rt[i]).map(|i| locs[i]).sum();
    let loc_in_scc_full: usize = (0..n).filter(|&i| in_scc_full[i]).map(|i| locs[i]).sum();

    let betweenness_rt = brandes_betweenness(n, &adj_rt);
    let (reach_cnt_rt, reach_loc_rt, prop_cost_rt) = reachability_and_propagation(n, &adj_rt, &locs);
    let (_reach_cnt_full, _reach_loc_full, prop_cost_full) =
        reachability_and_propagation(n, &adj_full, &locs);

    let fan_in_rt: Vec<usize> = rev_rt.iter().map(|v| v.len()).collect();
    let fan_out_rt: Vec<usize> = adj_rt.iter().map(|v| v.len()).collect();
    let fan_in_full: Vec<usize> = rev_full.iter().map(|v| v.len()).collect();
    let instability_rt: Vec<f64> = (0..n)
        .map(|i| {
            let d = fan_in_rt[i] + fan_out_rt[i];
            if d == 0 {
                0.0
            } else {
                fan_out_rt[i] as f64 / d as f64
            }
        })
        .collect();

    let mut sdp_violations = 0usize;
    for u in 0..n {
        if fan_in_rt[u] < 3 {
            continue;
        }
        for &v in &adj_rt[u] {
            if instability_rt[v] - instability_rt[u] > 0.30 {
                sdp_violations += 1;
            }
        }
    }

    let (comms, modularity) = louvain_communities(n, &adj_rt);
    let nmi = normalized_mutual_info(&folders, &comms);

    // Orphans & unused exports & unused/phantom npm deps
    let entry_points = known_entry_points(&resolver.file_set);
    let mut orphans_strict: Vec<usize> = Vec::new();
    let mut orphans_test_only: Vec<usize> = Vec::new();
    for u in 0..n {
        if fan_in_full[u] == 0 && !entry_points.contains(&prod_files[u]) {
            if test_imported.contains(&u) {
                orphans_test_only.push(u);
            } else {
                orphans_strict.push(u);
            }
        }
    }
    orphans_strict.sort_by(|&a, &b| locs[b].cmp(&locs[a]));
    orphans_test_only.sort_by(|&a, &b| locs[b].cmp(&locs[a]));

    let mut unused_exports_total = 0usize;
    let mut node_unused_exports = vec![0usize; n];
    for u in 0..n {
        if entry_points.contains(&prod_files[u]) || all_exports_consumed[u] {
            continue;
        }
        let mut seen: HashSet<&str> = HashSet::new();
        for exp in &parsed_prod[u].exports {
            if seen.insert(exp.name.as_str()) && !imported_symbols[u].contains(&exp.name) {
                unused_exports_total += 1;
                node_unused_exports[u] += 1;
            }
        }
    }

    let (pkg_deps, pkg_dev_deps) = parse_package_json_deps(&root.join("radius/package.json"));
    let all_declared: HashSet<&String> = pkg_deps.union(&pkg_dev_deps).collect();
    let mut unused_runtime_deps: Vec<String> = pkg_deps
        .iter()
        .filter(|d| {
            !radius_ext_imports.contains_key(*d)
                && !d.starts_with("@inspector/")
                && !d.starts_with("@sandbox-technologies/")
        })
        .cloned()
        .collect();
    unused_runtime_deps.sort();
    let mut phantom_deps: Vec<(String, usize)> = radius_ext_imports
        .iter()
        .filter(|(pkg, _)| {
            !all_declared.contains(pkg)
                && *pkg != "electron"
                && !pkg.starts_with("@inspector/")
                && !pkg.starts_with("@sandbox-technologies/")
        })
        .map(|(k, &v)| (k.clone(), v))
        .collect();
    phantom_deps.sort_by(|a, b| b.1.cmp(&a.1));

    // Naming drift
    let default_div_count = default_names.values().filter(|m| m.len() >= 2).count();
    let legacy_as_count = as_renames.iter().filter(|r| r.4).count();
    let mut symbol_exporters: HashMap<String, Vec<usize>> = HashMap::new();
    for u in 0..n {
        let mut seen: HashSet<&str> = HashSet::new();
        for exp in &parsed_prod[u].exports {
            if exp.is_reexport
                || exp.is_type_only
                || is_generic_export_name(&exp.name)
                || exp.name.len() < 5
            {
                continue;
            }
            if seen.insert(exp.name.as_str()) {
                symbol_exporters
                    .entry(exp.name.clone())
                    .or_default()
                    .push(u);
            }
        }
    }
    let mut parallel_impls: Vec<(String, Vec<usize>)> = symbol_exporters
        .into_iter()
        .filter(|(_, v)| v.len() >= 2)
        .collect();
    parallel_impls.sort_by(|a, b| b.1.len().cmp(&a.1.len()).then_with(|| a.0.cmp(&b.0)));

    // 5. Radius-specific audits (#8 IPC, #9 Env vars, #10 Entry-point isolation, #11 Source-text tests, #12 Native)
    let shared_literals = collect_shared_string_literals(&root, &prod_files);
    let ipc_audit = audit_ipc_channels(&prod_files, &file_signals, &shared_literals);
    let env_audit = audit_env_vars(&root, &prod_files, &file_signals);
    let source_text_tests = audit_source_text_tests(&root, &test_files);

    // Git history signals (#1 Co-change, #2 Churn×Complexity hotspots, #3 Authorship entropy)
    let git_data: GitHistoryData = if no_git {
        GitHistoryData::default()
    } else if let Some(ref repo) = git_repo {
        collect_git_history(repo, &git_ref, max_commits)
    } else if root.join(".git").exists() {
        collect_git_history(&root, &git_ref, max_commits)
    } else {
        GitHistoryData::default()
    };

    let hidden_cochange = if !git_data.commit_file_sets.is_empty() {
        compute_hidden_cochange(&git_data, &resolver.file_set, &direct_edge_paths, 4)
    } else {
        Vec::new()
    };

    // Native Swift / Obj-C++ audit (#12) with git churn lookup
    let native_git_lookup: HashMap<String, (usize, usize)> = git_data
        .files
        .iter()
        .filter(|(k, _)| k.starts_with("radius/native/"))
        .map(|(k, v)| (k.clone(), (v.fix_commits, v.commits_90d)))
        .collect();
    let native_audit = audit_native_sources(&root, &native_git_lookup);

    // Signal #10: Entry-point transitive isolation checks
    struct EntryIsolation {
        path: String,
        loc: usize,
        fan_out: usize,
        reachable_files: usize,
        reachable_loc: usize,
        static_reachable_files: usize,
        static_reachable_loc: usize,
        electron_rt_files: Vec<String>,
        pi_catalog_rt_files: Vec<String>,
        heavy_ui_pkgs: Vec<String>,
    }
    let key_entries = [
        "radius/src/main/index.ts",
        "radius/src/main/radiusd/radiusd.ts",
        "radius/src/preload/index.ts",
        "radius/src/preload/dialog-window.ts",
        "radius/src/preload/contentview-keybindings.ts",
        "radius/src/renderer/main.tsx",
        "radius/src/renderer/internal-pages/chat/boot.ts",
        "radius/src/renderer/internal-pages/chat/main.tsx",
        "radius/src/renderer/internal-pages/files/boot.ts",
        "radius/src/renderer/internal-pages/terminal/boot.ts",
        "radius/src/renderer/internal-pages/diffs/main.tsx",
    ];
    let mut entry_isolations: Vec<EntryIsolation> = Vec::new();
    for ep in key_entries {
        if let Some(&idx) = path_to_idx.get(ep) {
            let vis = reachable_set(idx, &adj_rt);
            let vis_static = reachable_set(idx, &adj_rt_static);
            let static_files = vis_static.iter().filter(|&&b| b).count().saturating_sub(1);
            let static_loc: usize = (0..n)
                .filter(|&u| u != idx && vis_static[u])
                .map(|u| locs[u])
                .sum();
            let mut elec = Vec::new();
            let mut pi_files = Vec::new();
            let mut heavy_pkgs: HashSet<String> = HashSet::new();
            for u in 0..n {
                if !vis[u] {
                    continue;
                }
                if node_imports_electron_rt[u] {
                    elec.push(prod_files[u].clone());
                }
                if prod_files[u].contains("/pi/") || prod_files[u].contains("pi-models") {
                    pi_files.push(prod_files[u].clone());
                }
                for pkg in &node_ext_rt_pkgs[u] {
                    if matches!(
                        pkg.as_str(),
                        "@tiptap/core"
                            | "@tiptap/react"
                            | "framer-motion"
                            | "react-markdown"
                            | "streamdown"
                            | "@pierre/diffs"
                            | "@earendil-works/pi-ai"
                            | "@earendil-works/pi-coding-agent"
                    ) {
                        heavy_pkgs.insert(pkg.clone());
                    }
                }
            }
            elec.sort();
            pi_files.sort();
            let mut hp: Vec<String> = heavy_pkgs.into_iter().collect();
            hp.sort();
            entry_isolations.push(EntryIsolation {
                path: ep.to_string(),
                loc: locs[idx],
                fan_out: fan_out_rt[idx],
                reachable_files: reach_cnt_rt[idx],
                reachable_loc: reach_loc_rt[idx],
                static_reachable_files: static_files,
                static_reachable_loc: static_loc,
                electron_rt_files: elec,
                pi_catalog_rt_files: pi_files,
                heavy_ui_pkgs: hp,
            });
        }
    }

    // LOC Tiers (>1k, >3k, >5k, >8k) & god_score
    let total_loc_all: usize = locs.iter().sum();
    let loc_gini = gini(&locs);
    let tier_files = |thresh: usize| -> Vec<usize> {
        let mut v: Vec<usize> = (0..n).filter(|&i| locs[i] > thresh).collect();
        v.sort_by(|&a, &b| locs[b].cmp(&locs[a]));
        v
    };
    let gt1k = tier_files(1000);
    let gt3k = tier_files(3000);
    let gt5k = tier_files(5000);
    let gt8k = tier_files(8000);

    let pct_rank = |vals: &[f64]| -> Vec<f64> {
        let m = vals.len();
        let mut idx: Vec<usize> = (0..m).collect();
        idx.sort_by(|&a, &b| vals[a].partial_cmp(&vals[b]).unwrap_or(std::cmp::Ordering::Equal));
        let mut out = vec![0.0; m];
        for (pos, &i) in idx.iter().enumerate() {
            out[i] = pos as f64 / (m.max(1) as f64);
        }
        out
    };
    let loc_f: Vec<f64> = locs.iter().map(|&v| v as f64).collect();
    let fi_f: Vec<f64> = fan_in_rt.iter().map(|&v| v as f64).collect();
    let fo_f: Vec<f64> = fan_out_rt.iter().map(|&v| v as f64).collect();
    let r_loc = pct_rank(&loc_f);
    let r_fi = pct_rank(&fi_f);
    let r_fo = pct_rank(&fo_f);
    let god_score: Vec<f64> = (0..n)
        .map(|i| {
            if fan_in_rt[i] == 0 || fan_out_rt[i] == 0 {
                0.0
            } else {
                (r_loc[i] * r_fi[i] * r_fo[i]).cbrt() * (locs[i] as f64).ln().max(1.0)
            }
        })
        .collect();

    // Signal rankings (#2 hotspots, #3 authorship entropy, #4 fn complexity, #5 React density, #6 listener leak risk, #7 type debt)
    let hotspot_score: Vec<f64> = (0..n)
        .map(|u| {
            if let Some(g) = git_data.files.get(&prod_files[u]) {
                (1.0 + locs[u] as f64).ln()
                    * (1.0 + g.commits_90d as f64).ln()
                    * (1.0 + g.fix_commits as f64)
            } else {
                0.0
            }
        })
        .collect();

    let mut hotspots_ranked: Vec<usize> = (0..n).filter(|&u| hotspot_score[u] > 0.0).collect();
    hotspots_ranked.sort_by(|&a, &b| hotspot_score[b].partial_cmp(&hotspot_score[a]).unwrap());

    let mut entropy_ranked: Vec<usize> = (0..n)
        .filter(|&u| {
            git_data
                .files
                .get(&prod_files[u])
                .map(|g| g.commits >= 5 && g.author_commits.len() >= 2)
                .unwrap_or(false)
        })
        .collect();
    entropy_ranked.sort_by(|&a, &b| {
        let ea = git_data.files[&prod_files[a]].authorship_entropy();
        let eb = git_data.files[&prod_files[b]].authorship_entropy();
        eb.partial_cmp(&ea).unwrap()
    });

    let mut max_fn_ranked: Vec<usize> = (0..n)
        .filter(|&u| file_signals[u].max_fn_loc >= 150)
        .collect();
    max_fn_ranked.sort_by(|&a, &b| file_signals[b].max_fn_loc.cmp(&file_signals[a].max_fn_loc));

    let mut react_ranked: Vec<usize> = (0..n)
        .filter(|&u| file_signals[u].react_state_effect_score() >= 10)
        .collect();
    react_ranked.sort_by(|&a, &b| {
        file_signals[b]
            .react_state_effect_score()
            .cmp(&file_signals[a].react_state_effect_score())
    });

    let mut listener_ranked: Vec<usize> = (0..n)
        .filter(|&u| file_signals[u].listener_adds >= 3 && file_signals[u].leak_risk_delta() >= 3)
        .collect();
    listener_ranked.sort_by(|&a, &b| {
        file_signals[b]
            .leak_risk_delta()
            .cmp(&file_signals[a].leak_risk_delta())
    });

    let mut type_debt_ranked: Vec<usize> = (0..n)
        .filter(|&u| file_signals[u].type_debt_total() + file_signals[u].baseline_ts_errors > 0)
        .collect();
    type_debt_ranked.sort_by(|&a, &b| {
        (file_signals[b].type_debt_total() + file_signals[b].baseline_ts_errors)
            .cmp(&(file_signals[a].type_debt_total() + file_signals[a].baseline_ts_errors))
    });

    // Statistical backtest across ALL original + new signals against real bug-fix commits (all files + LOC-controlled <=400 LOC)
    let mut correlations: Vec<(&str, f64, f64, f64)> = Vec::new();
    if !git_data.files.is_empty() {
        let valid_idx: Vec<usize> = (0..n)
            .filter(|&u| git_data.files.contains_key(&prod_files[u]))
            .collect();
        let small_idx: Vec<usize> = valid_idx
            .iter()
            .copied()
            .filter(|&u| locs[u] <= 400)
            .collect();
        let target_fix: Vec<f64> = valid_idx
            .iter()
            .map(|&u| git_data.files[&prod_files[u]].fix_commits as f64)
            .collect();
        let target_fix_small: Vec<f64> = small_idx
            .iter()
            .map(|&u| git_data.files[&prod_files[u]].fix_commits as f64)
            .collect();

        let make_pair = |f: &dyn Fn(usize) -> f64| -> (Vec<f64>, Vec<f64>) {
            (
                valid_idx.iter().map(|&u| f(u)).collect(),
                small_idx.iter().map(|&u| f(u)).collect(),
            )
        };
        let specs: Vec<(&str, (Vec<f64>, Vec<f64>))> = vec![
            ("loc", make_pair(&|u| locs[u] as f64)),
            ("loc_gt_1k", make_pair(&|u| if locs[u] > 1000 { 1.0 } else { 0.0 })),
            ("max_fn_loc", make_pair(&|u| file_signals[u].max_fn_loc as f64)),
            ("cyclomatic", make_pair(&|u| file_signals[u].cyclomatic as f64)),
            ("max_nesting", make_pair(&|u| file_signals[u].max_nesting as f64)),
            ("react_state_effect", make_pair(&|u| file_signals[u].react_state_effect_score() as f64)),
            ("max_effect_deps", make_pair(&|u| file_signals[u].max_effect_deps as f64)),
            ("listener_leak_delta", make_pair(&|u| file_signals[u].leak_risk_delta() as f64)),
            ("type_debt_total", make_pair(&|u| file_signals[u].type_debt_total() as f64)),
            ("baseline_ts_errors", make_pair(&|u| file_signals[u].baseline_ts_errors as f64)),
            ("authorship_entropy", make_pair(&|u| git_data.files[&prod_files[u]].authorship_entropy())),
            ("net_churn_ratio", make_pair(&|u| git_data.files[&prod_files[u]].net_churn_ratio())),
            ("fan_out_rt", make_pair(&|u| fan_out_rt[u] as f64)),
            ("fan_in_rt", make_pair(&|u| fan_in_rt[u] as f64)),
            ("god_score", make_pair(&|u| god_score[u])),
            ("betweenness_rt", make_pair(&|u| betweenness_rt[u])),
            ("transitive_reach_loc", make_pair(&|u| reach_loc_rt[u] as f64)),
            ("in_scc_rt", make_pair(&|u| if in_scc_rt[u] { 1.0 } else { 0.0 })),
            ("boundary_violations", make_pair(&|u| node_boundary_violations[u] as f64)),
            ("unused_exports", make_pair(&|u| node_unused_exports[u] as f64)),
            ("as_renames", make_pair(&|u| node_as_renames[u] as f64)),
        ];
        for (name, (all_v, small_v)) in specs {
            let rho = spearman(&all_v, &target_fix);
            let all_lift = lift_ratio(&all_v, &target_fix);
            let small_lift = lift_ratio(&small_v, &target_fix_small);
            correlations.push((name, rho, all_lift, small_lift));
        }
        correlations.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
    }

    // Aggregate totals for code-shape signals
    let total_fn_gt_150: usize = file_signals.iter().map(|s| s.fn_gt_150).sum();
    let total_fn_gt_300: usize = file_signals.iter().map(|s| s.fn_gt_300).sum();
    let total_fn_gt_600: usize = file_signals.iter().map(|s| s.fn_gt_600).sum();
    let total_as_any: usize = file_signals.iter().map(|s| s.as_any).sum();
    let total_as_unknown_as: usize = file_signals.iter().map(|s| s.as_unknown_as).sum();
    let total_ts_suppressions: usize = file_signals
        .iter()
        .map(|s| s.ts_ignore + s.ts_expect_error)
        .sum();
    let total_eslint_disable: usize = file_signals.iter().map(|s| s.eslint_disable).sum();
    let total_empty_catch: usize = file_signals.iter().map(|s| s.empty_catch).sum();
    let radiusd_electron_rt_count = entry_isolations
        .iter()
        .find(|e| e.path == "radius/src/main/radiusd/radiusd.ts")
        .map(|e| e.electron_rt_files.len())
        .unwrap_or(0);

    let elapsed_ms = t0.elapsed().as_millis();

    // 6. Emit comprehensive JSON report
    let mut out = String::with_capacity(512 * 1024);
    out.push_str("{\n");
    out.push_str(&format!("  \"elapsed_ms\": {},\n", elapsed_ms));
    out.push_str("  \"summary\": {\n");
    out.push_str(&format!("    \"prod_files\": {},\n", n));
    out.push_str(&format!("    \"test_files\": {},\n", test_files.len()));
    out.push_str(&format!("    \"total_loc\": {},\n", total_loc_all));
    out.push_str(&format!(
        "    \"total_code_loc\": {},\n",
        code_locs.iter().sum::<usize>()
    ));
    out.push_str(&format!("    \"loc_gini\": {},\n", fmt_f64(loc_gini)));
    out.push_str(&format!("    \"edges_full\": {},\n", full_edge_set.len()));
    out.push_str(&format!("    \"edges_runtime\": {},\n", rt_edge_set.len()));
    out.push_str(&format!(
        "    \"unresolved_relative_imports\": {},\n",
        unresolved_rel_count
    ));
    out.push_str(&format!(
        "    \"scc_count_runtime\": {},\n",
        nontrivial_sccs_rt.len()
    ));
    out.push_str(&format!("    \"scc_nodes_runtime\": {},\n", nodes_in_scc_rt));
    out.push_str(&format!("    \"scc_loc_runtime\": {},\n", loc_in_scc_rt));
    out.push_str(&format!(
        "    \"cycle_ratio_runtime\": {},\n",
        fmt_f64(nodes_in_scc_rt as f64 / n.max(1) as f64)
    ));
    out.push_str(&format!(
        "    \"largest_scc_runtime\": {},\n",
        nontrivial_sccs_rt.first().map(|c| c.len()).unwrap_or(0)
    ));
    out.push_str(&format!(
        "    \"scc_count_full\": {},\n",
        nontrivial_sccs_full.len()
    ));
    out.push_str(&format!("    \"scc_nodes_full\": {},\n", nodes_in_scc_full));
    out.push_str(&format!("    \"scc_loc_full\": {},\n", loc_in_scc_full));
    out.push_str(&format!(
        "    \"largest_scc_full\": {},\n",
        nontrivial_sccs_full.first().map(|c| c.len()).unwrap_or(0)
    ));
    out.push_str(&format!(
        "    \"condensation_dag_depth_rt\": {},\n",
        dag_depth_rt
    ));
    out.push_str(&format!(
        "    \"condensation_dag_edges_rt\": {},\n",
        dag_edges_rt
    ));
    out.push_str(&format!(
        "    \"condensation_dag_depth_full\": {},\n",
        dag_depth_full
    ));
    out.push_str(&format!(
        "    \"condensation_dag_edges_full\": {},\n",
        dag_edges_full
    ));
    out.push_str(&format!(
        "    \"propagation_cost_rt\": {},\n",
        fmt_f64(prop_cost_rt)
    ));
    out.push_str(&format!(
        "    \"propagation_cost_full\": {},\n",
        fmt_f64(prop_cost_full)
    ));
    out.push_str(&format!(
        "    \"louvain_modularity\": {},\n",
        fmt_f64(modularity)
    ));
    out.push_str(&format!(
        "    \"folder_community_nmi\": {},\n",
        fmt_f64(nmi)
    ));
    out.push_str(&format!(
        "    \"boundary_violations_total\": {},\n",
        violations_total
    ));
    out.push_str(&format!(
        "    \"boundary_violations_hard\": {},\n",
        violations_hard
    ));
    out.push_str(&format!(
        "    \"deep_relative_imports\": {},\n",
        deep_relative_count
    ));
    out.push_str(&format!("    \"sdp_violations\": {},\n", sdp_violations));
    out.push_str(&format!(
        "    \"orphans_strict\": {},\n",
        orphans_strict.len()
    ));
    out.push_str(&format!(
        "    \"orphans_test_only\": {},\n",
        orphans_test_only.len()
    ));
    out.push_str(&format!(
        "    \"unused_exports_total\": {},\n",
        unused_exports_total
    ));
    out.push_str(&format!(
        "    \"default_name_divergences\": {},\n",
        default_div_count
    ));
    out.push_str(&format!("    \"as_renames_total\": {},\n", as_renames.len()));
    out.push_str(&format!(
        "    \"as_renames_legacy_pattern\": {},\n",
        legacy_as_count
    ));
    out.push_str(&format!(
        "    \"parallel_impl_symbols\": {},\n",
        parallel_impls.len()
    ));
    // New 12-signal summary counters
    out.push_str(&format!(
        "    \"hidden_cochange_pairs\": {},\n",
        hidden_cochange.len()
    ));
    out.push_str(&format!("    \"fn_gt_150\": {},\n", total_fn_gt_150));
    out.push_str(&format!("    \"fn_gt_300\": {},\n", total_fn_gt_300));
    out.push_str(&format!("    \"fn_gt_600\": {},\n", total_fn_gt_600));
    out.push_str(&format!(
        "    \"high_react_density_files\": {},\n",
        react_ranked.len()
    ));
    out.push_str(&format!(
        "    \"listener_leak_risk_files\": {},\n",
        listener_ranked.len()
    ));
    out.push_str(&format!("    \"as_any_total\": {},\n", total_as_any));
    out.push_str(&format!(
        "    \"as_unknown_as_total\": {},\n",
        total_as_unknown_as
    ));
    out.push_str(&format!(
        "    \"ts_suppressions_total\": {},\n",
        total_ts_suppressions
    ));
    out.push_str(&format!(
        "    \"eslint_disable_total\": {},\n",
        total_eslint_disable
    ));
    out.push_str(&format!(
        "    \"empty_catch_total\": {},\n",
        total_empty_catch
    ));
    out.push_str(&format!(
        "    \"typecheck_baseline_errors\": {},\n",
        baseline_ts_total
    ));
    out.push_str(&format!(
        "    \"ipc_unique_channels\": {},\n",
        ipc_audit.total_unique_channels
    ));
    out.push_str(&format!(
        "    \"ipc_one_sided_channels\": {},\n",
        ipc_audit.one_sided_channels.len()
    ));
    out.push_str(&format!(
        "    \"ipc_unshared_duplicates\": {},\n",
        ipc_audit.unshared_duplicate_literals.len()
    ));
    out.push_str(&format!(
        "    \"env_prod_vars\": {},\n",
        env_audit.total_unique_prod_vars
    ));
    out.push_str(&format!(
        "    \"env_dormant_vars\": {},\n",
        env_audit.dormant_vars.len()
    ));
    out.push_str(&format!(
        "    \"radiusd_electron_rt_files\": {},\n",
        radiusd_electron_rt_count
    ));
    out.push_str(&format!(
        "    \"source_text_coupled_tests\": {},\n",
        source_text_tests.source_text_tests
    ));
    out.push_str(&format!(
        "    \"source_text_test_ratio\": {},\n",
        fmt_f64(source_text_tests.ratio)
    ));
    out.push_str(&format!(
        "    \"native_files\": {},\n",
        native_audit.total_files
    ));
    out.push_str(&format!(
        "    \"native_loc\": {},\n",
        native_audit.total_loc
    ));
    out.push_str(&format!(
        "    \"native_gt_1k\": {},\n",
        native_audit.gt_1k.len()
    ));
    out.push_str(&format!(
        "    \"native_gt_3k\": {}\n",
        native_audit.gt_3k.len()
    ));
    out.push_str("  },\n");

    // LOC Tiers
    let write_tier = |out: &mut String, name: &str, idxs: &[usize], comma: bool| {
        let sum_loc: usize = idxs.iter().map(|&i| locs[i]).sum();
        out.push_str(&format!(
            "    \"{}\": {{\"count\": {}, \"total_loc\": {}, \"pct_of_loc\": {}, \"files\": [",
            name,
            idxs.len(),
            sum_loc,
            fmt_f64(100.0 * sum_loc as f64 / total_loc_all.max(1) as f64)
        ));
        for (k, &i) in idxs.iter().enumerate() {
            if k > 0 {
                out.push_str(", ");
            }
            let fix_c = git_data
                .files
                .get(&prod_files[i])
                .map(|g| g.fix_commits)
                .unwrap_or(0);
            out.push_str(&format!(
                "{{\"path\": {}, \"loc\": {}, \"max_fn_loc\": {}, \"fan_in\": {}, \"fan_out\": {}, \"in_scc_rt\": {}, \"fix_commits\": {}}}",
                escape_str(&prod_files[i]),
                locs[i],
                file_signals[i].max_fn_loc,
                fan_in_rt[i],
                fan_out_rt[i],
                in_scc_rt[i],
                fix_c
            ));
        }
        out.push_str(if comma { "]},\n" } else { "]}\n" });
    };
    out.push_str("  \"loc_tiers\": {\n");
    write_tier(&mut out, "gt_1k", &gt1k, true);
    write_tier(&mut out, "gt_3k", &gt3k, true);
    write_tier(&mut out, "gt_5k", &gt5k, true);
    write_tier(&mut out, "gt_8k", &gt8k, false);
    out.push_str("  },\n");

    // Runtime SCCs
    out.push_str("  \"sccs_runtime\": [\n");
    for (k, comp) in nontrivial_sccs_rt.iter().take(25).enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        let scc_loc: usize = comp.iter().map(|&i| locs[i]).sum();
        let mut sorted = comp.clone();
        sorted.sort_by(|&a, &b| prod_files[a].cmp(&prod_files[b]));
        let files_json: Vec<String> = sorted.iter().map(|&i| escape_str(&prod_files[i])).collect();
        out.push_str(&format!(
            "    {{\"size\": {}, \"loc\": {}, \"files\": [{}]}}",
            comp.len(),
            scc_loc,
            files_json.join(", ")
        ));
    }
    out.push_str("\n  ],\n");

    // Signal #10: Entry-point isolation
    out.push_str("  \"entry_point_isolation\": [\n");
    for (k, ep) in entry_isolations.iter().enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        let elec_sample: Vec<String> = ep
            .electron_rt_files
            .iter()
            .take(15)
            .map(|s| escape_str(s))
            .collect();
        let pi_sample: Vec<String> = ep
            .pi_catalog_rt_files
            .iter()
            .take(10)
            .map(|s| escape_str(s))
            .collect();
        let hp: Vec<String> = ep.heavy_ui_pkgs.iter().map(|s| escape_str(s)).collect();
        out.push_str(&format!(
            "    {{\"path\": {}, \"loc\": {}, \"fan_out\": {}, \"reachable_files\": {}, \"reachable_loc\": {}, \"static_reachable_files\": {}, \"static_reachable_loc\": {}, \"electron_rt_count\": {}, \"electron_rt_sample\": [{}], \"pi_rt_count\": {}, \"pi_rt_sample\": [{}], \"heavy_pkgs\": [{}]}}",
            escape_str(&ep.path),
            ep.loc,
            ep.fan_out,
            ep.reachable_files,
            ep.reachable_loc,
            ep.static_reachable_files,
            ep.static_reachable_loc,
            ep.electron_rt_files.len(),
            elec_sample.join(", "),
            ep.pi_catalog_rt_files.len(),
            pi_sample.join(", "),
            hp.join(", ")
        ));
    }
    out.push_str("\n  ],\n");

    // Orphans
    out.push_str("  \"orphans_strict_list\": [\n");
    for (k, &u) in orphans_strict.iter().enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        out.push_str(&format!(
            "    {{\"path\": {}, \"loc\": {}}}",
            escape_str(&prod_files[u]),
            locs[u]
        ));
    }
    out.push_str("\n  ],\n");
    out.push_str("  \"orphans_test_only_list\": [\n");
    for (k, &u) in orphans_test_only.iter().enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        out.push_str(&format!(
            "    {{\"path\": {}, \"loc\": {}}}",
            escape_str(&prod_files[u]),
            locs[u]
        ));
    }
    out.push_str("\n  ],\n");

    // Unused & phantom deps
    out.push_str("  \"unused_runtime_deps\": [");
    for (k, d) in unused_runtime_deps.iter().enumerate() {
        if k > 0 {
            out.push_str(", ");
        }
        out.push_str(&escape_str(d));
    }
    out.push_str("],\n  \"phantom_deps\": [");
    for (k, (d, c)) in phantom_deps.iter().take(20).enumerate() {
        if k > 0 {
            out.push_str(", ");
        }
        out.push_str(&format!(
            "{{\"pkg\": {}, \"importers\": {}}}",
            escape_str(d),
            c
        ));
    }
    out.push_str("],\n");

    // Signal #1: Hidden temporal co-change pairs
    out.push_str("  \"hidden_cochange_top\": [\n");
    for (k, p) in hidden_cochange.iter().take(30).enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        out.push_str(&format!(
            "    {{\"file_a\": {}, \"file_b\": {}, \"support\": {}, \"cond_prob\": {}, \"lift\": {}}}",
            escape_str(&p.file_a),
            escape_str(&p.file_b),
            p.support,
            fmt_f64(p.cond_prob),
            fmt_f64(p.lift)
        ));
    }
    out.push_str("\n  ],\n");

    // Signal #2: Churn × Complexity Hotspots
    out.push_str("  \"hotspots_top\": [\n");
    for (k, &u) in hotspots_ranked.iter().take(25).enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        let g = &git_data.files[&prod_files[u]];
        out.push_str(&format!(
            "    {{\"path\": {}, \"loc\": {}, \"commits_30d\": {}, \"commits_90d\": {}, \"fix_commits\": {}, \"revert_commits\": {}, \"fix_ratio\": {}, \"net_churn_ratio\": {}, \"hotspot_score\": {}}}",
            escape_str(&prod_files[u]),
            locs[u],
            g.commits_30d,
            g.commits_90d,
            g.fix_commits,
            g.revert_commits,
            fmt_f64(g.fix_ratio()),
            fmt_f64(g.net_churn_ratio()),
            fmt_f64(hotspot_score[u])
        ));
    }
    out.push_str("\n  ],\n");

    // Signal #3: Authorship entropy
    out.push_str("  \"authorship_entropy_top\": [\n");
    for (k, &u) in entropy_ranked.iter().take(20).enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        let g = &git_data.files[&prod_files[u]];
        out.push_str(&format!(
            "    {{\"path\": {}, \"loc\": {}, \"commits\": {}, \"distinct_authors\": {}, \"authors_60d\": {}, \"entropy_bits\": {}}}",
            escape_str(&prod_files[u]),
            locs[u],
            g.commits,
            g.author_commits.len(),
            g.authors_60d.len(),
            fmt_f64(g.authorship_entropy())
        ));
    }
    out.push_str("\n  ],\n");

    // Signal #4: Function / closure size & nesting
    out.push_str("  \"largest_functions_top\": [\n");
    for (k, &u) in max_fn_ranked.iter().take(25).enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        let s = &file_signals[u];
        out.push_str(&format!(
            "    {{\"path\": {}, \"loc\": {}, \"max_fn_loc\": {}, \"fn_gt_150\": {}, \"fn_gt_300\": {}, \"max_nesting\": {}, \"cyclomatic\": {}}}",
            escape_str(&prod_files[u]),
            locs[u],
            s.max_fn_loc,
            s.fn_gt_150,
            s.fn_gt_300,
            s.max_nesting,
            s.cyclomatic
        ));
    }
    out.push_str("\n  ],\n");

    // Signal #5: React state & effect density
    out.push_str("  \"react_density_top\": [\n");
    for (k, &u) in react_ranked.iter().take(25).enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        let s = &file_signals[u];
        out.push_str(&format!(
            "    {{\"path\": {}, \"loc\": {}, \"use_state\": {}, \"use_ref\": {}, \"use_effect\": {}, \"use_memo\": {}, \"use_callback\": {}, \"max_effect_deps\": {}, \"score\": {}}}",
            escape_str(&prod_files[u]),
            locs[u],
            s.use_state,
            s.use_ref,
            s.use_effect,
            s.use_memo,
            s.use_callback,
            s.max_effect_deps,
            s.react_state_effect_score()
        ));
    }
    out.push_str("\n  ],\n");

    // Signal #6: Listener / timer symmetry
    out.push_str("  \"listener_leak_risk_top\": [\n");
    for (k, &u) in listener_ranked.iter().take(25).enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        let s = &file_signals[u];
        out.push_str(&format!(
            "    {{\"path\": {}, \"adds\": {}, \"removes\": {}, \"delta\": {}}}",
            escape_str(&prod_files[u]),
            s.listener_adds,
            s.listener_removes,
            s.leak_risk_delta()
        ));
    }
    out.push_str("\n  ],\n");

    // Signal #7: Type-safety & baseline TS debt
    out.push_str("  \"type_debt_top\": [\n");
    for (k, &u) in type_debt_ranked.iter().take(25).enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        let s = &file_signals[u];
        out.push_str(&format!(
            "    {{\"path\": {}, \"as_any\": {}, \"as_unknown_as\": {}, \"ts_suppressions\": {}, \"eslint_disable\": {}, \"empty_catch\": {}, \"baseline_ts_errors\": {}}}",
            escape_str(&prod_files[u]),
            s.as_any,
            s.as_unknown_as,
            s.ts_ignore + s.ts_expect_error,
            s.eslint_disable,
            s.empty_catch,
            s.baseline_ts_errors
        ));
    }
    out.push_str("\n  ],\n");

    // Signal #8: IPC Channel audit
    out.push_str("  \"ipc_one_sided_top\": [\n");
    for (k, (chan, reason, files)) in ipc_audit.one_sided_channels.iter().take(30).enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        let fs_j: Vec<String> = files.iter().map(|s| escape_str(s)).collect();
        out.push_str(&format!(
            "    {{\"channel\": {}, \"reason\": {}, \"files\": [{}]}}",
            escape_str(chan),
            escape_str(reason),
            fs_j.join(", ")
        ));
    }
    out.push_str("\n  ],\n  \"ipc_unshared_duplicates_top\": [\n");
    for (k, (chan, files)) in ipc_audit
        .unshared_duplicate_literals
        .iter()
        .take(25)
        .enumerate()
    {
        if k > 0 {
            out.push_str(",\n");
        }
        let fs_j: Vec<String> = files.iter().map(|s| escape_str(s)).collect();
        out.push_str(&format!(
            "    {{\"channel\": {}, \"files\": [{}]}}",
            escape_str(chan),
            fs_j.join(", ")
        ));
    }
    out.push_str("\n  ],\n");

    // Signal #9: Env-var liveness audit
    out.push_str("  \"env_dormant_top\": [\n");
    for (k, (var, files)) in env_audit.dormant_vars.iter().take(35).enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        let fs_j: Vec<String> = files.iter().take(5).map(|s| escape_str(s)).collect();
        out.push_str(&format!(
            "    {{\"var\": {}, \"reader_count\": {}, \"readers\": [{}]}}",
            escape_str(var),
            files.len(),
            fs_j.join(", ")
        ));
    }
    out.push_str("\n  ],\n");

    // Signal #11: Source-text coupled tests
    out.push_str("  \"source_text_tests_top\": [\n");
    for (k, (tp, cnt)) in source_text_tests.examples.iter().take(30).enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        out.push_str(&format!(
            "    {{\"test\": {}, \"reads\": {}}}",
            escape_str(tp),
            cnt
        ));
    }
    out.push_str("\n  ],\n");

    // Signal #12: Native Swift/Obj-C++ monoliths
    out.push_str("  \"native_gt_1k\": [\n");
    for (k, nf) in native_audit.gt_1k.iter().take(30).enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        out.push_str(&format!(
            "    {{\"path\": {}, \"loc\": {}, \"max_fn_loc\": {}, \"fix_commits\": {}, \"commits_90d\": {}}}",
            escape_str(&nf.path),
            nf.loc,
            nf.max_fn_loc,
            nf.fix_commits,
            nf.commits_90d
        ));
    }
    out.push_str("\n  ],\n");

    // Parallel implementations
    out.push_str("  \"parallel_implementations_top\": [\n");
    for (k, (sym, mods)) in parallel_impls.iter().take(25).enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        let ms: Vec<String> = mods.iter().take(6).map(|&i| escape_str(&prod_files[i])).collect();
        out.push_str(&format!(
            "    {{\"symbol\": {}, \"count\": {}, \"modules\": [{}]}}",
            escape_str(sym),
            mods.len(),
            ms.join(", ")
        ));
    }
    out.push_str("\n  ],\n");

    // Statistical backtest correlations (original + all new signals!)
    out.push_str("  \"bug_fix_correlations\": [\n");
    for (k, (name, rho, all_lift, small_lift)) in correlations.iter().enumerate() {
        if k > 0 {
            out.push_str(",\n");
        }
        out.push_str(&format!(
            "    {{\"feature\": {}, \"spearman_fix_count\": {}, \"all_lift\": {}, \"small_file_lift\": {}}}",
            escape_str(name),
            fmt_f64(*rho),
            fmt_f64(*all_lift),
            fmt_f64(*small_lift)
        ));
    }
    out.push_str("\n  ]");

    if export_full_graph {
        out.push_str(",\n  \"files\": {\n");
        for u in 0..n {
            let s = &file_signals[u];
            out.push_str(&format!(
                "    {}: {{\"loc\": {}, \"fi\": {}, \"fo\": {}, \"scc\": {}, \"btwn\": {}, \"max_fn\": {}, \"react\": {}, \"leak_d\": {}, \"type_debt\": {}, \"ts_base\": {}}}{}\n",
                escape_str(&prod_files[u]),
                locs[u],
                fan_in_rt[u],
                fan_out_rt[u],
                in_scc_rt[u],
                fmt_f64(betweenness_rt[u]),
                s.max_fn_loc,
                s.react_state_effect_score(),
                s.leak_risk_delta(),
                s.type_debt_total(),
                s.baseline_ts_errors,
                if u + 1 < n { "," } else { "" }
            ));
        }
        out.push_str("  }");
    }

    out.push_str("\n}\n");
    fs::write(out_json, out).expect("failed to write output json");

    if emit_d2_path.is_some() || emit_dot_path.is_some() || emit_gexf_path.is_some() {
        let empty_scc: Vec<usize> = Vec::new();
        let largest_scc = nontrivial_sccs_rt.first().unwrap_or(&empty_scc);
        let ctx = ExportContext {
            prod_files: &prod_files,
            layers: &layers,
            folders: &folders,
            locs: &locs,
            adj_rt: &adj_rt,
            fan_in_rt: &fan_in_rt,
            fan_out_rt: &fan_out_rt,
            betweenness_rt: &betweenness_rt,
            in_scc_rt: &in_scc_rt,
            largest_scc_nodes: largest_scc,
            comms: &comms,
            file_signals: &file_signals,
            git_data: &git_data,
        };
        if let Some(ref p) = emit_d2_path {
            emit_d2(&ctx, p);
        }
        if let Some(ref p) = emit_dot_path {
            emit_dot(&ctx, p);
        }
        if let Some(ref p) = emit_gexf_path {
            emit_gexf(&ctx, p);
        }
    }

    eprintln!(
        "arch-audit: {} prod files, {} tests, {} native files ({} TS LOC, {} native LOC) in {} ms -> {}",
        n,
        test_files.len(),
        native_audit.total_files,
        total_loc_all,
        native_audit.total_loc,
        elapsed_ms,
        out_json
    );
}
