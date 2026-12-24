use std::collections::{HashMap, HashSet};
use std::fs;

use crate::git_signals::GitHistoryData;
use crate::resolver::Layer;
use crate::signals::FileCodeSignals;

pub struct ExportContext<'a> {
    pub prod_files: &'a [String],
    pub layers: &'a [Layer],
    pub folders: &'a [String],
    pub locs: &'a [usize],
    pub adj_rt: &'a [Vec<usize>],
    pub fan_in_rt: &'a [usize],
    pub fan_out_rt: &'a [usize],
    pub betweenness_rt: &'a [f64],
    pub in_scc_rt: &'a [bool],
    pub largest_scc_nodes: &'a [usize],
    pub comms: &'a [usize],
    pub file_signals: &'a [FileCodeSignals],
    pub git_data: &'a GitHistoryData,
}

fn layer_key(l: &Layer) -> &'static str {
    match l {
        Layer::PkgCore => "pkg_core",
        Layer::PkgChatUi => "pkg_chat_ui",
        Layer::Shared => "shared",
        Layer::Preload => "preload",
        Layer::MainRadiusd => "main_radiusd",
        Layer::MainLib => "main_lib",
        Layer::MainFeatures => "main_features",
        Layer::MainWindows => "main_windows",
        Layer::RendererShared => "renderer_shared",
        Layer::RendererFeatures => "renderer_features",
        Layer::RendererApp => "renderer_app",
    }
}

fn layer_label(l: &Layer) -> &'static str {
    match l {
        Layer::PkgCore => "packages/core",
        Layer::PkgChatUi => "packages/chat-ui",
        Layer::Shared => "src/shared",
        Layer::Preload => "src/preload",
        Layer::MainRadiusd => "src/main/radiusd",
        Layer::MainLib => "src/main/lib",
        Layer::MainFeatures => "src/main/features",
        Layer::MainWindows => "src/main/windows",
        Layer::RendererShared => "src/renderer/shared",
        Layer::RendererFeatures => "src/renderer/features",
        Layer::RendererApp => "src/renderer/app+pages",
    }
}

fn layer_rgb(l: &Layer) -> (u8, u8, u8, &'static str) {
    match l {
        Layer::MainRadiusd => (244, 114, 48, "#f47230"),
        Layer::MainWindows => (37, 125, 224, "#257de0"),
        Layer::MainFeatures => (51, 140, 237, "#338ced"),
        Layer::MainLib => (106, 171, 241, "#6aabf1"),
        Layer::RendererApp => (0, 184, 148, "#00b894"),
        Layer::RendererFeatures => (0, 168, 136, "#00a888"),
        Layer::RendererShared => (82, 196, 176, "#52c4b0"),
        Layer::Preload => (242, 166, 0, "#f2a600"),
        Layer::Shared => (152, 135, 239, "#9887ef"),
        Layer::PkgChatUi => (226, 77, 139, "#e24d8b"),
        Layer::PkgCore => (124, 111, 214, "#7c6fd6"),
    }
}

fn is_upward_layer(a: &Layer, b: &Layer) -> bool {
    matches!(
        (a, b),
        (Layer::MainLib, Layer::MainFeatures | Layer::MainWindows)
            | (Layer::MainFeatures, Layer::MainWindows)
            | (
                Layer::RendererShared,
                Layer::RendererFeatures | Layer::RendererApp
            )
            | (Layer::RendererFeatures, Layer::RendererApp)
    )
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn d2_ident(path: &str) -> String {
    let mut s = String::with_capacity(path.len());
    for ch in path.chars() {
        if ch.is_ascii_alphanumeric() {
            s.push(ch);
        } else {
            s.push('_');
        }
    }
    s
}

/// Emit a clean layered architecture + giant SCC / radiusd D2 diagram (designed for `d2 --layout=elk`).
pub fn emit_d2(ctx: &ExportContext<'_>, out_path: &str) {
    let n = ctx.prod_files.len();
    let mut layer_stats: HashMap<&Layer, (usize, usize)> = HashMap::new();
    let mut layer_edges: HashMap<(&Layer, &Layer), usize> = HashMap::new();

    for u in 0..n {
        let e = layer_stats.entry(&ctx.layers[u]).or_insert((0, 0));
        e.0 += 1;
        e.1 += ctx.locs[u];
        for &v in &ctx.adj_rt[u] {
            if ctx.layers[u] != ctx.layers[v] {
                *layer_edges.entry((&ctx.layers[u], &ctx.layers[v])).or_insert(0) += 1;
            }
        }
    }

    let mut out = String::with_capacity(16 * 1024);
    out.push_str("direction: right\n\n");
    out.push_str("arch_layers: \"Architectural Layer Runtime Import Flow\" {\n");

    let write_group = |out: &mut String, id: &str, title: &str, items: &[Layer]| {
        out.push_str(&format!("  {}: \"{}\" {{\n", id, title));
        for l in items {
            if let Some(&(cnt, loc)) = layer_stats.get(l) {
                let (_, _, _, hex) = layer_rgb(l);
                out.push_str(&format!(
                    "    {}: \"{}\\n{} files | {:.1}k LOC\" {{\n      style.stroke: \"{}\"\n      style.stroke-width: 2\n      style.border-radius: 8\n    }}\n",
                    layer_key(l),
                    layer_label(l),
                    cnt,
                    loc as f64 / 1000.0,
                    hex
                ));
            }
        }
        out.push_str("  }\n");
    };

    write_group(
        &mut out,
        "renderer",
        "Renderer Process",
        &[
            Layer::RendererApp,
            Layer::RendererFeatures,
            Layer::RendererShared,
        ],
    );
    write_group(
        &mut out,
        "contracts",
        "Preload, Shared & Workspace Packages",
        &[
            Layer::Preload,
            Layer::Shared,
            Layer::PkgChatUi,
            Layer::PkgCore,
        ],
    );
    write_group(
        &mut out,
        "main_proc",
        "Main Process & Detached Daemon",
        &[
            Layer::MainWindows,
            Layer::MainFeatures,
            Layer::MainLib,
            Layer::MainRadiusd,
        ],
    );

    let group_of = |l: &Layer| -> &'static str {
        match l {
            Layer::RendererApp | Layer::RendererFeatures | Layer::RendererShared => "renderer",
            Layer::Preload | Layer::Shared | Layer::PkgChatUi | Layer::PkgCore => "contracts",
            Layer::MainWindows | Layer::MainFeatures | Layer::MainLib | Layer::MainRadiusd => {
                "main_proc"
            }
        }
    };

    let mut edges_sorted: Vec<((&Layer, &Layer), usize)> = layer_edges.into_iter().collect();
    edges_sorted.sort_by(|a, b| b.1.cmp(&a.1));
    for ((a, b), w) in edges_sorted {
        if w < 3 && *a != Layer::MainRadiusd && *b != Layer::MainRadiusd {
            continue;
        }
        let up = is_upward_layer(a, b);
        let style = if up {
            "style.stroke: \"#dc3c3d\"\n    style.stroke-width: 2\n    style.stroke-dash: 4"
        } else if *a == Layer::MainRadiusd || *b == Layer::MainRadiusd {
            "style.stroke: \"#f47230\"\n    style.stroke-width: 2"
        } else {
            "style.opacity: 0.75"
        };
        out.push_str(&format!(
            "  {}.{} -> {}.{}: \"{}\" {{\n    {}\n  }}\n",
            group_of(a),
            layer_key(a),
            group_of(b),
            layer_key(b),
            w,
            style
        ));
    }
    out.push_str("}\n\n");

    // Second panel: Giant Runtime SCC + radiusd knot (focused on highest-degree nodes + all radiusd nodes)
    let scc_set: HashSet<usize> = ctx.largest_scc_nodes.iter().copied().collect();
    let mut focus: Vec<usize> = (0..n)
        .filter(|&u| ctx.layers[u] == Layer::MainRadiusd)
        .collect();
    let mut scc_non_rd: Vec<usize> = ctx
        .largest_scc_nodes
        .iter()
        .copied()
        .filter(|&u| ctx.layers[u] != Layer::MainRadiusd)
        .collect();
    scc_non_rd.sort_by(|&a, &b| {
        (ctx.fan_in_rt[b] + ctx.fan_out_rt[b]).cmp(&(ctx.fan_in_rt[a] + ctx.fan_out_rt[a]))
    });
    focus.extend(scc_non_rd.into_iter().take(16));
    focus.sort();
    focus.dedup();
    let focus_set: HashSet<usize> = focus.iter().copied().collect();

    if !focus.is_empty() {
        out.push_str(&format!(
            "scc_knot: \"Giant Runtime Cycle Knot ({} total files — top hubs + radiusd)\" {{\n",
            ctx.largest_scc_nodes.len()
        ));
        for &u in &focus {
            let id = d2_ident(&ctx.prod_files[u]);
            let short = ctx.prod_files[u]
                .split('/')
                .rev()
                .take(2)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("/");
            let stroke = if ctx.layers[u] == Layer::MainRadiusd {
                "#f47230"
            } else if scc_set.contains(&u) {
                "#dc3c3d"
            } else {
                "#338ced"
            };
            let fill_note = if ctx.layers[u] == Layer::MainRadiusd && scc_set.contains(&u) {
                " [radiusd + SCC]"
            } else if ctx.layers[u] == Layer::MainRadiusd {
                " [radiusd]"
            } else {
                ""
            };
            out.push_str(&format!(
                "  {}: \"{}\\n{} LOC | fi:{} fo:{}{}\" {{\n    style.stroke: \"{}\"\n    style.stroke-width: 2\n    style.border-radius: 6\n  }}\n",
                id, short, ctx.locs[u], ctx.fan_in_rt[u], ctx.fan_out_rt[u], fill_note, stroke
            ));
        }
        for &u in &focus {
            for &v in &ctx.adj_rt[u] {
                if focus_set.contains(&v) {
                    let is_rd = ctx.layers[u] == Layer::MainRadiusd
                        || ctx.layers[v] == Layer::MainRadiusd;
                    let stroke = if is_rd { "#f47230" } else { "#dc3c3d" };
                    out.push_str(&format!(
                        "  {} -> {} {{\n    style.stroke: \"{}\"\n    style.opacity: {}\n  }}\n",
                        d2_ident(&ctx.prod_files[u]),
                        d2_ident(&ctx.prod_files[v]),
                        stroke,
                        if is_rd { "0.95" } else { "0.55" }
                    ));
                }
            }
        }
        out.push_str("}\n");
    }

    fs::write(out_path, out).expect("failed to write d2 file");
}

/// Emit a full-repo Graphviz DOT graph styled for `sfdp -Tsvg` / `sfdp -Tpng`.
pub fn emit_dot(ctx: &ExportContext<'_>, out_path: &str) {
    let n = ctx.prod_files.len();
    let scc0: HashSet<usize> = ctx.largest_scc_nodes.iter().copied().collect();

    let mut out = String::with_capacity(256 * 1024);
    out.push_str("digraph RadiusImportGraph {\n");
    out.push_str("  graph [layout=sfdp, overlap=prism, splines=false, outputorder=edgesfirst, bgcolor=\"#0d1016\", pad=\"0.5\", K=0.55];\n");
    out.push_str("  node [shape=circle, style=filled, fontname=\"Helvetica\", fontcolor=\"#f3f4f6\", fontsize=10, fixedsize=true, label=\"\"];\n");
    out.push_str("  edge [arrowsize=0.35, penwidth=0.5];\n");

    // Only emit connected nodes (degree >= 1) or giant monoliths so layout stays compact & informative
    let mut keep = vec![false; n];
    for u in 0..n {
        if ctx.fan_in_rt[u] + ctx.fan_out_rt[u] > 0 || ctx.locs[u] > 1000 {
            keep[u] = true;
        }
    }

    for u in 0..n {
        if !keep[u] {
            continue;
        }
        let (_, _, _, hex) = layer_rgb(&ctx.layers[u]);
        let size = (0.10 + (1.0 + ctx.locs[u] as f64).ln() * 0.048).min(0.62);
        let in_big_scc = scc0.contains(&u);
        let is_rd = ctx.layers[u] == Layer::MainRadiusd;
        let show_label = is_rd || ctx.locs[u] >= 3000 || ctx.fan_out_rt[u] >= 55 || ctx.fan_in_rt[u] >= 80;
        let fname = ctx.prod_files[u].rsplit('/').next().unwrap_or(&ctx.prod_files[u]);
        let border = if in_big_scc { "#ff4d4f" } else { hex };
        let penw = if in_big_scc || is_rd { 2.0 } else { 0.4 };
        let xlabel_attr = if show_label {
            format!(", xlabel=\"{}\"", fname)
        } else {
            String::new()
        };
        out.push_str(&format!(
            "  n{} [width={:.3}, height={:.3}, fillcolor=\"{}\", color=\"{}\", penwidth={:.1}{}, tooltip=\"{} ({} LOC, fi={}, fo={})\"];\n",
            u, size, size, hex, border, penw, xlabel_attr, ctx.prod_files[u], ctx.locs[u], ctx.fan_in_rt[u], ctx.fan_out_rt[u]
        ));
    }

    for u in 0..n {
        if !keep[u] {
            continue;
        }
        for &v in &ctx.adj_rt[u] {
            if !keep[v] {
                continue;
            }
            let color = if ctx.layers[u] == Layer::MainRadiusd || ctx.layers[v] == Layer::MainRadiusd {
                "#f47230cc"
            } else if scc0.contains(&u) && scc0.contains(&v) {
                "#ff4d4f88"
            } else {
                "#94a3b820"
            };
            let pw = if ctx.layers[u] == Layer::MainRadiusd || ctx.layers[v] == Layer::MainRadiusd {
                1.2
            } else if scc0.contains(&u) && scc0.contains(&v) {
                0.9
            } else {
                0.4
            };
            out.push_str(&format!("  n{} -> n{} [color=\"{}\", penwidth={:.1}];\n", u, v, color, pw));
        }
    }

    out.push_str("}\n");
    fs::write(out_path, out).expect("failed to write dot file");
}

/// Emit GEXF 1.3 XML with typed node attributes + viz:color/viz:size for Gephi & Gephi Lite.
pub fn emit_gexf(ctx: &ExportContext<'_>, out_path: &str) {
    let n = ctx.prod_files.len();
    let mut out = String::with_capacity(512 * 1024);
    out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    out.push_str("<gexf xmlns=\"http://gexf.net/1.3\" xmlns:viz=\"http://gexf.net/1.3/viz\" version=\"1.3\">\n");
    out.push_str("  <meta><creator>radius-arch-audit</creator><description>Radius Runtime Import Graph</description></meta>\n");
    out.push_str("  <graph mode=\"static\" defaultedgetype=\"directed\">\n");
    out.push_str("    <attributes class=\"node\">\n");
    out.push_str("      <attribute id=\"0\" title=\"layer\" type=\"string\"/>\n");
    out.push_str("      <attribute id=\"1\" title=\"folder\" type=\"string\"/>\n");
    out.push_str("      <attribute id=\"2\" title=\"loc\" type=\"integer\"/>\n");
    out.push_str("      <attribute id=\"3\" title=\"fan_in\" type=\"integer\"/>\n");
    out.push_str("      <attribute id=\"4\" title=\"fan_out\" type=\"integer\"/>\n");
    out.push_str("      <attribute id=\"5\" title=\"betweenness\" type=\"double\"/>\n");
    out.push_str("      <attribute id=\"6\" title=\"in_scc\" type=\"boolean\"/>\n");
    out.push_str("      <attribute id=\"7\" title=\"max_fn_loc\" type=\"integer\"/>\n");
    out.push_str("      <attribute id=\"8\" title=\"react_score\" type=\"integer\"/>\n");
    out.push_str("      <attribute id=\"9\" title=\"leak_delta\" type=\"integer\"/>\n");
    out.push_str("      <attribute id=\"10\" title=\"type_debt\" type=\"integer\"/>\n");
    out.push_str("      <attribute id=\"11\" title=\"baseline_ts_errors\" type=\"integer\"/>\n");
    out.push_str("      <attribute id=\"12\" title=\"fix_commits\" type=\"integer\"/>\n");
    out.push_str("      <attribute id=\"13\" title=\"authorship_entropy\" type=\"double\"/>\n");
    out.push_str("      <attribute id=\"14\" title=\"community\" type=\"integer\"/>\n");
    out.push_str("    </attributes>\n");
    out.push_str("    <nodes>\n");

    for u in 0..n {
        let (r, g, b, _) = layer_rgb(&ctx.layers[u]);
        let sz = (4.0 + (ctx.locs[u] as f64).sqrt() * 0.45).min(60.0);
        let s = &ctx.file_signals[u];
        let (fixes, entropy) = ctx
            .git_data
            .files
            .get(&ctx.prod_files[u])
            .map(|h| (h.fix_commits, h.authorship_entropy()))
            .unwrap_or((0, 0.0));
        out.push_str(&format!(
            "      <node id=\"{}\" label=\"{}\">\n",
            u,
            xml_escape(&ctx.prod_files[u])
        ));
        out.push_str(&format!(
            "        <viz:color r=\"{}\" g=\"{}\" b=\"{}\"/>\n        <viz:size value=\"{:.2}\"/>\n",
            r, g, b, sz
        ));
        out.push_str("        <attvalues>\n");
        out.push_str(&format!(
            "          <attvalue for=\"0\" value=\"{}\"/>\n",
            layer_label(&ctx.layers[u])
        ));
        out.push_str(&format!(
            "          <attvalue for=\"1\" value=\"{}\"/>\n",
            xml_escape(&ctx.folders[u])
        ));
        out.push_str(&format!("          <attvalue for=\"2\" value=\"{}\"/>\n", ctx.locs[u]));
        out.push_str(&format!("          <attvalue for=\"3\" value=\"{}\"/>\n", ctx.fan_in_rt[u]));
        out.push_str(&format!("          <attvalue for=\"4\" value=\"{}\"/>\n", ctx.fan_out_rt[u]));
        out.push_str(&format!(
            "          <attvalue for=\"5\" value=\"{:.6}\"/>\n",
            ctx.betweenness_rt[u]
        ));
        out.push_str(&format!("          <attvalue for=\"6\" value=\"{}\"/>\n", ctx.in_scc_rt[u]));
        out.push_str(&format!("          <attvalue for=\"7\" value=\"{}\"/>\n", s.max_fn_loc));
        out.push_str(&format!(
            "          <attvalue for=\"8\" value=\"{}\"/>\n",
            s.react_state_effect_score()
        ));
        out.push_str(&format!(
            "          <attvalue for=\"9\" value=\"{}\"/>\n",
            s.leak_risk_delta()
        ));
        out.push_str(&format!(
            "          <attvalue for=\"10\" value=\"{}\"/>\n",
            s.type_debt_total()
        ));
        out.push_str(&format!(
            "          <attvalue for=\"11\" value=\"{}\"/>\n",
            s.baseline_ts_errors
        ));
        out.push_str(&format!("          <attvalue for=\"12\" value=\"{}\"/>\n", fixes));
        out.push_str(&format!(
            "          <attvalue for=\"13\" value=\"{:.4}\"/>\n",
            entropy
        ));
        out.push_str(&format!("          <attvalue for=\"14\" value=\"{}\"/>\n", ctx.comms[u]));
        out.push_str("        </attvalues>\n      </node>\n");
    }

    out.push_str("    </nodes>\n    <edges>\n");
    let mut eid = 0usize;
    for u in 0..n {
        for &v in &ctx.adj_rt[u] {
            out.push_str(&format!(
                "      <edge id=\"{}\" source=\"{}\" target=\"{}\"/>\n",
                eid, u, v
            ));
            eid += 1;
        }
    }
    out.push_str("    </edges>\n  </graph>\n</gexf>\n");
    fs::write(out_path, out).expect("failed to write gexf file");
}
