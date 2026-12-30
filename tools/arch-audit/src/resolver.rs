use std::collections::{HashMap, HashSet};
use std::path::{Component, Path};

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Layer {
    PkgCore,
    PkgChatUi,
    Shared,
    Preload,
    MainRadiusd,
    MainLib,
    MainFeatures,
    MainWindows,
    RendererShared,
    RendererFeatures,
    RendererApp,
}

impl Layer {
    pub fn is_main(&self) -> bool {
        matches!(
            self,
            Layer::MainRadiusd | Layer::MainLib | Layer::MainFeatures | Layer::MainWindows
        )
    }

    pub fn is_renderer(&self) -> bool {
        matches!(
            self,
            Layer::RendererShared | Layer::RendererFeatures | Layer::RendererApp
        )
    }

    pub fn is_pkg(&self) -> bool {
        matches!(self, Layer::PkgCore | Layer::PkgChatUi)
    }
}

pub fn classify_layer(rel_path: &str) -> Layer {
    if rel_path.starts_with("packages/chat-ui/") {
        return Layer::PkgChatUi;
    }
    if rel_path.starts_with("packages/") {
        return Layer::PkgCore;
    }
    if rel_path.starts_with("radius/src/shared/") {
        return Layer::Shared;
    }
    if rel_path.starts_with("radius/src/preload/") {
        return Layer::Preload;
    }
    if rel_path.starts_with("radius/src/main/radiusd/") {
        return Layer::MainRadiusd;
    }
    if rel_path.starts_with("radius/src/main/lib/") {
        return Layer::MainLib;
    }
    if rel_path.starts_with("radius/src/main/features/")
        || rel_path.starts_with("radius/src/main/extensions/")
        || rel_path.starts_with("radius/src/main/browser-runtime/")
    {
        return Layer::MainFeatures;
    }
    if rel_path.starts_with("radius/src/main/") {
        return Layer::MainWindows;
    }
    if rel_path.starts_with("radius/src/renderer/shared/")
        || rel_path.starts_with("radius/src/renderer/lib/")
        || rel_path.starts_with("radius/src/renderer/components/")
        || rel_path.starts_with("radius/src/renderer/assets/")
    {
        return Layer::RendererShared;
    }
    if rel_path.starts_with("radius/src/renderer/features/")
        || rel_path.starts_with("radius/src/renderer/browser-runtime/")
    {
        return Layer::RendererFeatures;
    }
    Layer::RendererApp
}

pub fn folder_group(rel_path: &str) -> String {
    let parts: Vec<&str> = rel_path.split('/').collect();
    if parts.first() == Some(&"packages") && parts.len() >= 2 {
        return format!("packages/{}", parts[1]);
    }
    if parts.len() >= 5 && parts[0] == "radius" && parts[1] == "src" {
        let proc_dir = parts[2];
        let sub = parts[3];
        if (sub == "features" || sub == "lib" || sub == "internal-pages") && parts.len() >= 6 {
            return format!("{}/{}/{}", proc_dir, sub, parts[4]);
        }
        return format!("{}/{}", proc_dir, sub);
    }
    if parts.len() >= 4 && parts[0] == "radius" && parts[1] == "src" {
        return format!("{}/{}", parts[2], parts[3]);
    }
    rel_path.to_string()
}

pub fn feature_owner(rel_path: &str) -> Option<(String, String, bool)> {
    let rest = if let Some(r) = rel_path.strip_prefix("radius/src/main/features/") {
        ("main", r)
    } else if let Some(r) = rel_path.strip_prefix("radius/src/renderer/features/") {
        ("renderer", r)
    } else {
        return None;
    };
    let mut parts = rest.1.split('/');
    let feat = parts.next()?.to_string();
    let tail: Vec<&str> = parts.collect();
    let is_barrel = tail.len() == 1
        && matches!(
            tail[0],
            "index.ts" | "index.tsx" | "index.js" | "index.mjs"
        );
    Some((rest.0.to_string(), feat, is_barrel))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BoundaryViolationKind {
    RendererToMain,
    RendererToPreload,
    PreloadToMain,
    PreloadToRenderer,
    MainToRenderer,
    SharedToProcess,
    PkgToApp,
    RadiusdToElectronUi,
    UpwardLayer,
    CrossFeatureInternal,
    DeepPackageSrc,
}

impl BoundaryViolationKind {
    pub fn is_hard(&self) -> bool {
        matches!(
            self,
            Self::RendererToMain
                | Self::RendererToPreload
                | Self::PreloadToMain
                | Self::PreloadToRenderer
                | Self::MainToRenderer
                | Self::SharedToProcess
                | Self::PkgToApp
                | Self::RadiusdToElectronUi
        )
    }
}

pub fn check_boundary(
    from_path: &str,
    from_layer: &Layer,
    to_path: &str,
    to_layer: &Layer,
    raw_specifier: &str,
) -> Option<BoundaryViolationKind> {
    if from_layer.is_renderer() && to_layer.is_main() {
        return Some(BoundaryViolationKind::RendererToMain);
    }
    if from_layer.is_renderer() && *to_layer == Layer::Preload {
        return Some(BoundaryViolationKind::RendererToPreload);
    }
    if *from_layer == Layer::Preload && to_layer.is_main() {
        return Some(BoundaryViolationKind::PreloadToMain);
    }
    if *from_layer == Layer::Preload && to_layer.is_renderer() {
        return Some(BoundaryViolationKind::PreloadToRenderer);
    }
    if from_layer.is_main() && to_layer.is_renderer() {
        return Some(BoundaryViolationKind::MainToRenderer);
    }
    if *from_layer == Layer::Shared
        && (to_layer.is_main() || to_layer.is_renderer() || *to_layer == Layer::Preload)
    {
        return Some(BoundaryViolationKind::SharedToProcess);
    }
    if from_layer.is_pkg() && !to_layer.is_pkg() {
        return Some(BoundaryViolationKind::PkgToApp);
    }
    if *from_layer == Layer::MainRadiusd && *to_layer == Layer::MainWindows {
        return Some(BoundaryViolationKind::RadiusdToElectronUi);
    }
    if raw_specifier.starts_with("@inspector/") && raw_specifier.contains("/src/") {
        return Some(BoundaryViolationKind::DeepPackageSrc);
    }

    match (from_layer, to_layer) {
        (Layer::MainLib, Layer::MainFeatures | Layer::MainWindows) => {
            return Some(BoundaryViolationKind::UpwardLayer);
        }
        (Layer::MainFeatures, Layer::MainWindows) => {
            return Some(BoundaryViolationKind::UpwardLayer);
        }
        (Layer::RendererShared, Layer::RendererFeatures | Layer::RendererApp) => {
            return Some(BoundaryViolationKind::UpwardLayer);
        }
        (Layer::RendererFeatures, Layer::RendererApp) => {
            return Some(BoundaryViolationKind::UpwardLayer);
        }
        _ => {}
    }

    if let (Some((p1, f1, _)), Some((p2, f2, is_barrel))) =
        (feature_owner(from_path), feature_owner(to_path))
    {
        if p1 == p2 && f1 != f2 && !is_barrel {
            return Some(BoundaryViolationKind::CrossFeatureInternal);
        }
    }

    None
}

pub fn count_parent_hops(specifier: &str) -> usize {
    let mut hops = 0usize;
    for part in specifier.split('/') {
        if part == ".." {
            hops += 1;
        } else {
            break;
        }
    }
    hops
}

pub struct Resolver {
    pub file_set: HashSet<String>,
    exact_aliases: HashMap<String, String>,
    prefix_aliases: Vec<(String, String)>,
}

fn normalize_rel(p: &Path) -> String {
    let mut parts: Vec<String> = Vec::new();
    for comp in p.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                parts.pop();
            }
            Component::Normal(os) => {
                parts.push(os.to_string_lossy().to_string());
            }
            _ => {}
        }
    }
    parts.join("/")
}

pub enum ResolveResult {
    Internal(String),
    External(String),
    Builtin,
    Asset,
    UnresolvedRelative,
}

impl Resolver {
    pub fn new(files: &[String]) -> Self {
        let file_set: HashSet<String> = files.iter().cloned().collect();
        let mut exact = HashMap::new();
        let exact_pairs = [
            ("@inspector/brand-icons/glyphs", "packages/brand-icons/src/glyphs.ts"),
            ("@inspector/brand-icons/file-icons", "packages/brand-icons/src/file-icons/index.mts"),
            ("@inspector/brand-icons", "packages/brand-icons/src/index.tsx"),
            ("@inspector/brand/assets", "packages/brand/src/assets.ts"),
            ("@inspector/brand/asset-library", "packages/brand/src/assets.ts"),
            ("@inspector/brand/tokens", "packages/brand/src/tokens.ts"),
            ("@inspector/brand", "packages/brand/src/index.ts"),
            ("@inspector/browser-runtime/contracts", "packages/browser-runtime/src/contracts.ts"),
            ("@inspector/browser-runtime/session", "packages/browser-runtime/src/session.ts"),
            ("@inspector/browser-runtime/client", "packages/browser-runtime/src/client.ts"),
            ("@inspector/browser-runtime/electron", "packages/browser-runtime/src/electron-driver.ts"),
            ("@inspector/browser-runtime/react", "packages/browser-runtime/src/react.ts"),
            ("@inspector/browser-runtime", "packages/browser-runtime/src/index.ts"),
            ("@inspector/contracts/cloud-agents", "packages/contracts/src/cloud-agents.ts"),
            ("@inspector/contracts/browser-sync", "packages/contracts/src/browser-sync.ts"),
            ("@inspector/contracts", "packages/contracts/src/index.ts"),
            ("@inspector/ghostty-terminal", "packages/ghostty-terminal/src/index.ts"),
            ("@inspector/observability", "packages/observability/src/index.ts"),
            ("@inspector/profile-extractor", "packages/profile-extractor/src/index.ts"),
            ("@sandbox-technologies/radius-cli/protocol", "packages/radius-cli/src/protocol.ts"),
            ("@sandbox-technologies/radius-cli/machines", "packages/radius-cli/src/machines-api.ts"),
            ("@inspector/chat-agents", "packages/chat-agents/src/index.ts"),
            ("@inspector/chat-core/agent/browser-harness", "packages/chat-core/src/agent/browser-harness.ts"),
            ("@inspector/chat-core/agent/canonical-event-grammar", "packages/chat-core/src/agent/canonical-event-grammar.ts"),
            ("@inspector/chat-core/agent/canonical-radius-events", "packages/chat-core/src/agent/canonical-radius-events.ts"),
            ("@inspector/chat-core/agent/mcp", "packages/chat-core/src/agent/mcp.ts"),
            ("@inspector/chat-core/agent/shell-command-summary", "packages/chat-core/src/agent/shell-command-summary.ts"),
            ("@inspector/chat-core/composer-keybindings", "packages/chat-core/src/composerKeybindings.ts"),
            ("@inspector/chat-core/model-picker", "packages/chat-core/src/modelPickerResolver.ts"),
            ("@inspector/chat-core/thinking-level-indicator", "packages/chat-core/src/thinkingLevelIndicator.ts"),
            ("@inspector/chat-core/visualization", "packages/chat-core/src/visualization.ts"),
            ("@inspector/chat-core/agent-error", "packages/chat-core/src/agent-error.ts"),
            ("@inspector/chat-core", "packages/chat-core/src/index.ts"),
            ("@inspector/chat-ui/tools", "packages/chat-ui/src/tools/index.ts"),
            ("@inspector/chat-ui/contexts", "packages/chat-ui/src/contexts/index.ts"),
            ("@inspector/chat-ui/hooks", "packages/chat-ui/src/hooks/index.ts"),
            ("@inspector/chat-ui/helpers", "packages/chat-ui/src/helpers/index.ts"),
            ("@inspector/chat-ui/styles", "packages/chat-ui/src/styles/index.ts"),
            ("@inspector/chat-ui/components", "packages/chat-ui/src/components/index.ts"),
            ("@inspector/chat-ui/composer", "packages/chat-ui/src/composer/index.ts"),
            ("@inspector/chat-ui/markdown", "packages/chat-ui/src/markdown/index.ts"),
            ("@inspector/chat-ui/agent-items/seti-file-icon", "packages/chat-ui/src/agent-items/setiFileIcon.tsx"),
            ("@inspector/chat-ui/agent-items", "packages/chat-ui/src/agent-items/index.ts"),
            ("@inspector/chat-ui/radius", "packages/chat-ui/src/radius/index.ts"),
            ("@inspector/chat-ui/shells", "packages/chat-ui/src/shells/index.ts"),
            ("@inspector/chat-ui/UserMessage", "packages/chat-ui/src/UserMessage/index.ts"),
            ("@inspector/chat-ui", "packages/chat-ui/src/index.ts"),
        ];
        for (k, v) in exact_pairs {
            exact.insert(k.to_string(), v.to_string());
        }

        let prefix_aliases = vec![
            ("@main/".to_string(), "radius/src/main/".to_string()),
            ("@preload/".to_string(), "radius/src/preload/".to_string()),
            ("@renderer/".to_string(), "radius/src/renderer/".to_string()),
            ("@shared/".to_string(), "radius/src/shared/".to_string()),
            ("@inspector/chat-ui/src/".to_string(), "packages/chat-ui/src/".to_string()),
            ("@inspector/profile-extractor/src/".to_string(), "packages/profile-extractor/src/".to_string()),
            ("@inspector/chat-core/src/".to_string(), "packages/chat-core/src/".to_string()),
        ];

        Resolver {
            file_set,
            exact_aliases: exact,
            prefix_aliases,
        }
    }

    fn try_probe(&self, base: &str) -> Option<String> {
        if self.file_set.contains(base) {
            return Some(base.to_string());
        }
        if let Some(stem) = base
            .strip_suffix(".js")
            .or_else(|| base.strip_suffix(".mjs"))
            .or_else(|| base.strip_suffix(".cjs"))
            .or_else(|| base.strip_suffix(".jsx"))
        {
            for ext in [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx"] {
                let cand = format!("{}{}", stem, ext);
                if self.file_set.contains(&cand) {
                    return Some(cand);
                }
            }
        }
        for ext in [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs"] {
            let cand = format!("{}{}", base, ext);
            if self.file_set.contains(&cand) {
                return Some(cand);
            }
        }
        for idx in [
            "/index.ts",
            "/index.tsx",
            "/index.mts",
            "/index.js",
            "/index.jsx",
            "/index.mjs",
        ] {
            let cand = format!("{}{}", base.trim_end_matches('/'), idx);
            if self.file_set.contains(&cand) {
                return Some(cand);
            }
        }
        None
    }

    pub fn resolve(&self, from_rel: &str, raw_spec: &str) -> ResolveResult {
        let spec = raw_spec.split('?').next().unwrap_or(raw_spec);
        for asset_ext in [
            ".css", ".scss", ".less", ".svg", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico",
            ".woff", ".woff2", ".ttf", ".otf", ".wasm", ".html", ".json", ".txt", ".md", ".mp3",
            ".wav", ".node",
        ] {
            if spec.ends_with(asset_ext) {
                return ResolveResult::Asset;
            }
        }

        if spec == "@inspector/ui" {
            if from_rel.starts_with("radius/src/renderer/") {
                if let Some(p) = self.try_probe("radius/src/renderer/shared/inspector-stubs/ui.tsx") {
                    return ResolveResult::Internal(p);
                }
            }
            if let Some(p) = self.try_probe("packages/ui/src/index.ts") {
                return ResolveResult::Internal(p);
            }
        }
        if spec == "@inspector/logger" {
            if from_rel.starts_with("radius/src/renderer/") {
                if let Some(p) = self.try_probe("radius/src/renderer/shared/inspector-stubs/logger.ts") {
                    return ResolveResult::Internal(p);
                }
            }
            if let Some(p) = self.try_probe("packages/logger/src/index.ts") {
                return ResolveResult::Internal(p);
            }
        }

        if let Some(target) = self.exact_aliases.get(spec) {
            if let Some(p) = self.try_probe(target) {
                return ResolveResult::Internal(p);
            }
        }

        for (prefix, repl) in &self.prefix_aliases {
            if let Some(rest) = spec.strip_prefix(prefix.as_str()) {
                let cand = format!("{}{}", repl, rest);
                if let Some(p) = self.try_probe(&cand) {
                    return ResolveResult::Internal(p);
                }
            }
        }

        if spec.starts_with("./") || spec.starts_with("../") || spec == "." || spec == ".." {
            let parent = Path::new(from_rel).parent().unwrap_or_else(|| Path::new(""));
            let joined = normalize_rel(&parent.join(spec));
            if let Some(p) = self.try_probe(&joined) {
                return ResolveResult::Internal(p);
            }
            return ResolveResult::UnresolvedRelative;
        }

        if spec.starts_with("node:") || is_node_builtin(spec) {
            return ResolveResult::Builtin;
        }
        ResolveResult::External(extract_pkg_name(spec))
    }
}

fn extract_pkg_name(spec: &str) -> String {
    if spec.starts_with('@') {
        let mut parts = spec.split('/');
        if let (Some(a), Some(b)) = (parts.next(), parts.next()) {
            return format!("{}/{}", a, b);
        }
    }
    spec.split('/').next().unwrap_or(spec).to_string()
}

fn is_node_builtin(spec: &str) -> bool {
    let base = spec.split('/').next().unwrap_or(spec);
    matches!(
        base,
        "assert"
            | "async_hooks"
            | "buffer"
            | "child_process"
            | "cluster"
            | "console"
            | "constants"
            | "crypto"
            | "dgram"
            | "diagnostics_channel"
            | "dns"
            | "domain"
            | "events"
            | "fs"
            | "http"
            | "http2"
            | "https"
            | "inspector"
            | "module"
            | "net"
            | "os"
            | "path"
            | "perf_hooks"
            | "process"
            | "punycode"
            | "querystring"
            | "readline"
            | "repl"
            | "sqlite"
            | "stream"
            | "string_decoder"
            | "timers"
            | "tls"
            | "trace_events"
            | "tty"
            | "url"
            | "util"
            | "v8"
            | "vm"
            | "wasi"
            | "worker_threads"
            | "zlib"
    )
}
