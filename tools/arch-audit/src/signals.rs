use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

/// Per-file code-shape, React, listener, type-safety, IPC, and env signals (#4, #5, #6, #7, #8, #9)
#[derive(Debug, Clone, Default)]
pub struct FileCodeSignals {
    // #4 Function / closure size & complexity
    pub max_fn_loc: usize,
    pub fn_gt_150: usize,
    pub fn_gt_300: usize,
    pub fn_gt_600: usize,
    pub max_nesting: usize,
    pub cyclomatic: usize,
    // #5 React state & effect density
    pub use_state: usize,
    pub use_ref: usize,
    pub use_effect: usize,
    pub use_memo: usize,
    pub use_callback: usize,
    pub max_effect_deps: usize,
    // #6 Listener / timer symmetry
    pub listener_adds: usize,
    pub listener_removes: usize,
    // #7 Type-safety & suppression debt
    pub as_any: usize,
    pub as_unknown_as: usize,
    pub ts_ignore: usize,
    pub ts_expect_error: usize,
    pub eslint_disable: usize,
    pub empty_catch: usize,
    pub baseline_ts_errors: usize,
    // #8 IPC channels extracted in this file
    pub ipc_events: Vec<IpcChannelRef>,
    // #9 Env vars read in this file
    pub env_reads: Vec<String>,
}

impl FileCodeSignals {
    pub fn leak_risk_delta(&self) -> usize {
        self.listener_adds.saturating_sub(self.listener_removes)
    }

    pub fn type_debt_total(&self) -> usize {
        self.as_any
            + self.as_unknown_as
            + self.ts_ignore
            + self.ts_expect_error
            + self.eslint_disable
            + self.empty_catch
    }

    pub fn react_state_effect_score(&self) -> usize {
        self.use_state + self.use_ref + (self.use_effect * 2)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IpcRole {
    MainHandle,   // ipcMain.handle / ipcMain.on / ipcMain.once
    MainSend,     // webContents.send
    ClientInvoke, // ipcRenderer.invoke / send / sendSync
    ClientListen, // ipcRenderer.on / once
}

#[derive(Debug, Clone)]
pub struct IpcChannelRef {
    pub channel: String,
    pub role: IpcRole,
    pub is_literal: bool,
}

/// Strip comments & string contents (preserving newlines) for accurate structural/complexity scanning.
fn strip_comments_and_strings(src: &str) -> String {
    let bytes = src.as_bytes();
    let n = bytes.len();
    let mut out = String::with_capacity(n);
    let mut i = 0;
    while i < n {
        let b = bytes[i];
        if b == b'/' && i + 1 < n && bytes[i + 1] == b'/' {
            i += 2;
            while i < n && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if b == b'/' && i + 1 < n && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < n && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                if bytes[i] == b'\n' {
                    out.push('\n');
                }
                i += 1;
            }
            i = (i + 2).min(n);
            continue;
        }
        if b == b'\'' || b == b'"' || b == b'`' {
            let q = b;
            out.push(' ');
            i += 1;
            while i < n {
                if bytes[i] == b'\\' && i + 1 < n {
                    i += 2;
                    continue;
                }
                if bytes[i] == b'\n' {
                    out.push('\n');
                }
                if bytes[i] == q {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        if let Some(ch) = src[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            i += 1;
        }
    }
    out
}

fn count_word_occurrences(haystack: &str, needle: &str) -> usize {
    let hb = haystack.as_bytes();
    let nb = needle.as_bytes();
    if nb.is_empty() || hb.len() < nb.len() {
        return 0;
    }
    let mut count = 0;
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(needle) {
        let abs = start + pos;
        let before_ok = abs == 0
            || !(hb[abs - 1].is_ascii_alphanumeric() || hb[abs - 1] == b'_' || hb[abs - 1] == b'$');
        let after = abs + nb.len();
        let after_ok = after >= hb.len()
            || !(hb[after].is_ascii_alphanumeric() || hb[after] == b'_' || hb[after] == b'$');
        if before_ok && after_ok {
            count += 1;
        }
        start = abs + nb.len();
    }
    count
}

fn count_call_occurrences(haystack: &str, name: &str) -> usize {
    let needle = format!("{}(", name);
    let hb = haystack.as_bytes();
    let nb = needle.as_bytes();
    let mut count = 0;
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(&needle) {
        let abs = start + pos;
        let before_ok = abs == 0
            || !(hb[abs - 1].is_ascii_alphanumeric() || hb[abs - 1] == b'_' || hb[abs - 1] == b'$');
        if before_ok {
            count += 1;
        }
        start = abs + nb.len();
    }
    count
}

fn count_method_call(haystack: &str, method: &str) -> usize {
    let needle = format!(".{}(", method);
    haystack.matches(&needle).count()
}

/// Extract string literal OR constant/property identifier first arg in IPC calls like
/// `ipcMain.handle('chan', ...)` or `ipcRenderer.invoke(SPACES_LIST_CHANNEL, ...)`.
fn extract_ipc_calls(src: &str) -> Vec<IpcChannelRef> {
    let patterns: &[(&str, IpcRole)] = &[
        ("ipcMain.handle(", IpcRole::MainHandle),
        ("ipcMain.handleOnce(", IpcRole::MainHandle),
        ("ipcMain.on(", IpcRole::MainHandle),
        ("ipcMain.once(", IpcRole::MainHandle),
        ("webContents.send(", IpcRole::MainSend),
        ("ipcRenderer.invoke(", IpcRole::ClientInvoke),
        ("ipcRenderer.send(", IpcRole::ClientInvoke),
        ("ipcRenderer.sendSync(", IpcRole::ClientInvoke),
        ("ipcRenderer.on(", IpcRole::ClientListen),
        ("ipcRenderer.once(", IpcRole::ClientListen),
    ];
    let mut out = Vec::new();
    for &(pat, role) in patterns {
        let mut start = 0;
        while let Some(pos) = src[start..].find(pat) {
            let after = start + pos + pat.len();
            let rest = src[after..].trim_start();
            if let Some(q) = rest.bytes().next().filter(|&b| b == b'\'' || b == b'"') {
                let inner = &rest[1..];
                if let Some(end_q) = inner.find(q as char) {
                    let chan = &inner[..end_q];
                    if !chan.is_empty() && chan.len() <= 120 && !chan.contains('\n') {
                        out.push(IpcChannelRef {
                            channel: chan.to_string(),
                            role,
                            is_literal: true,
                        });
                    }
                }
            } else {
                // Capture constant identifier or dotted property e.g. SPACES_LIST_CHANNEL or CHANNELS.foo
                let bytes = rest.as_bytes();
                let mut end = 0;
                while end < bytes.len()
                    && (bytes[end].is_ascii_alphanumeric()
                        || bytes[end] == b'_'
                        || bytes[end] == b'.')
                {
                    end += 1;
                }
                let sym = &rest[..end];
                let is_generic_var = matches!(
                    sym,
                    "" | "channel" | "chan" | "event" | "eventName" | "name" | "key" | "id" | "topic" | "ch"
                );
                let looks_like_const = sym.contains('_')
                    || sym.contains('.')
                    || sym.ends_with("Channel")
                    || sym.ends_with("Event");
                if !is_generic_var && looks_like_const && sym.len() >= 4 && sym.len() <= 120 {
                    out.push(IpcChannelRef {
                        channel: sym.to_string(),
                        role,
                        is_literal: false,
                    });
                }
            }
            start = after;
        }
    }
    out
}

/// Extract `process.env.FOO`, `process.env['FOO']`, `import.meta.env.FOO`.
pub fn extract_env_vars(src: &str) -> Vec<String> {
    let mut found = HashSet::new();
    for prefix in ["process.env.", "import.meta.env."] {
        let mut start = 0;
        while let Some(pos) = src[start..].find(prefix) {
            let after = start + pos + prefix.len();
            let bytes = src.as_bytes();
            let mut end = after;
            while end < bytes.len()
                && (bytes[end].is_ascii_uppercase()
                    || bytes[end].is_ascii_digit()
                    || bytes[end] == b'_')
            {
                end += 1;
            }
            let name = &src[after..end];
            if name.len() >= 3 && name.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_') {
                // Must have at least one letter
                if name.bytes().any(|b| b.is_ascii_uppercase()) {
                    found.insert(name.to_string());
                }
            }
            start = after;
        }
    }
    for prefix in ["process.env['", "process.env[\""] {
        let quote = prefix.as_bytes()[prefix.len() - 1] as char;
        let mut start = 0;
        while let Some(pos) = src[start..].find(prefix) {
            let after = start + pos + prefix.len();
            if let Some(end) = src[after..].find(quote) {
                let name = &src[after..after + end];
                if name.len() >= 3
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
                {
                    found.insert(name.to_string());
                }
            }
            start = after;
        }
    }
    let mut v: Vec<String> = found.into_iter().collect();
    v.sort();
    v
}

/// Estimate max dependency array size for `useEffect(..., [a, b, c])` calls.
fn max_use_effect_deps(clean: &str) -> usize {
    let mut max_deps = 0usize;
    let bytes = clean.as_bytes();
    let n = bytes.len();
    for needle in ["useEffect(", "useLayoutEffect("] {
        let mut start = 0;
        while let Some(pos) = clean[start..].find(needle) {
            let mut i = start + pos + needle.len();
            let mut paren = 1i32;
            let mut brace = 0i32;
            let mut bracket_start: Option<usize> = None;
            let mut last_top_bracket: Option<(usize, usize)> = None;
            while i < n && paren > 0 {
                match bytes[i] {
                    b'(' => paren += 1,
                    b')' => {
                        paren -= 1;
                        if paren == 0 {
                            break;
                        }
                    }
                    b'{' => brace += 1,
                    b'}' => brace = (brace - 1).max(0),
                    b'[' if paren == 1 && brace == 0 => {
                        bracket_start = Some(i + 1);
                    }
                    b']' if paren == 1 && brace == 0 => {
                        if let Some(bs) = bracket_start.take() {
                            last_top_bracket = Some((bs, i));
                        }
                    }
                    _ => {}
                }
                i += 1;
            }
            if let Some((bs, be)) = last_top_bracket {
                let inner = clean[bs..be].trim();
                if !inner.is_empty() {
                    let count = inner
                        .split(',')
                        .filter(|s| !s.trim().is_empty())
                        .count();
                    if count > max_deps {
                        max_deps = count;
                    }
                }
            }
            start = start + pos + needle.len();
        }
    }
    max_deps
}

/// Count empty catch blocks `catch (...) { }` or `catch { }` on comment-stripped source.
fn count_empty_catches(clean: &str) -> usize {
    let bytes = clean.as_bytes();
    let n = bytes.len();
    let mut count = 0;
    let mut start = 0;
    while let Some(pos) = clean[start..].find("catch") {
        let abs = start + pos;
        let before_ok = abs == 0
            || !(bytes[abs - 1].is_ascii_alphanumeric() || bytes[abs - 1] == b'_');
        let mut i = abs + 5;
        let after_ok = i < n && !(bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_');
        if before_ok && after_ok {
            while i < n && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < n && bytes[i] == b'(' {
                let mut p = 1;
                i += 1;
                while i < n && p > 0 {
                    if bytes[i] == b'(' {
                        p += 1;
                    } else if bytes[i] == b')' {
                        p -= 1;
                    }
                    i += 1;
                }
                while i < n && bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
            }
            if i < n && bytes[i] == b'{' {
                let mut j = i + 1;
                while j < n && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                if j < n && bytes[j] == b'}' {
                    count += 1;
                }
            }
        }
        start = abs + 5;
    }
    count
}

/// Brace-based function/closure length & max nesting scanner.
fn analyze_functions_and_nesting(clean: &str) -> (usize, usize, usize, usize, usize) {
    let mut max_fn_loc = 0usize;
    let mut fn_gt_150 = 0usize;
    let mut fn_gt_300 = 0usize;
    let mut fn_gt_600 = 0usize;
    let mut max_nesting = 0usize;

    let mut depth = 0usize;
    // Stack of (entry_depth_after_open_brace, start_line_idx) for function/hook bodies
    let mut fn_stack: Vec<(usize, usize)> = Vec::new();
    let mut pending_fn_brace = false;

    for (line_idx, line) in clean.lines().enumerate() {
        let trimmed = line.trim();
        // Heuristic: line introduces a function / arrow-function / React hook / Swift func body
        if trimmed.contains("function ")
            || trimmed.contains("function(")
            || trimmed.contains("=>")
            || trimmed.starts_with("func ")
            || trimmed.contains(" func ")
        {
            pending_fn_brace = true;
        }
        for b in line.bytes() {
            if b == b'{' {
                depth += 1;
                if depth > max_nesting {
                    max_nesting = depth;
                }
                if pending_fn_brace {
                    fn_stack.push((depth, line_idx));
                    pending_fn_brace = false;
                }
            } else if b == b'}' {
                if let Some(&(fn_d, start_line)) = fn_stack.last() {
                    if depth == fn_d {
                        fn_stack.pop();
                        let len = line_idx.saturating_sub(start_line) + 1;
                        if len > max_fn_loc {
                            max_fn_loc = len;
                        }
                        if len > 150 {
                            fn_gt_150 += 1;
                        }
                        if len > 300 {
                            fn_gt_300 += 1;
                        }
                        if len > 600 {
                            fn_gt_600 += 1;
                        }
                    }
                }
                depth = depth.saturating_sub(1);
            } else if b == b';' {
                pending_fn_brace = false;
            }
        }
    }

    (max_fn_loc, fn_gt_150, fn_gt_300, fn_gt_600, max_nesting)
}

pub fn analyze_file_signals(src: &str) -> FileCodeSignals {
    let clean = strip_comments_and_strings(src);
    let (max_fn_loc, fn_gt_150, fn_gt_300, fn_gt_600, max_nesting) =
        analyze_functions_and_nesting(&clean);

    let cyclomatic = 1
        + count_word_occurrences(&clean, "if")
        + count_word_occurrences(&clean, "for")
        + count_word_occurrences(&clean, "while")
        + count_word_occurrences(&clean, "case")
        + count_word_occurrences(&clean, "catch")
        + clean.matches("&&").count()
        + clean.matches("||").count()
        + clean.matches("??").count();

    let use_state = count_call_occurrences(&clean, "useState")
        + count_call_occurrences(&clean, "useReducer");
    let use_ref = count_call_occurrences(&clean, "useRef");
    let use_effect = count_call_occurrences(&clean, "useEffect")
        + count_call_occurrences(&clean, "useLayoutEffect");
    let use_memo = count_call_occurrences(&clean, "useMemo");
    let use_callback = count_call_occurrences(&clean, "useCallback");
    let max_effect_deps = if use_effect > 0 {
        max_use_effect_deps(&clean)
    } else {
        0
    };

    let listener_adds = count_method_call(&clean, "addEventListener")
        + count_method_call(&clean, "addListener")
        + count_method_call(&clean, "on")
        + count_call_occurrences(&clean, "setInterval");
    let listener_removes = count_method_call(&clean, "removeEventListener")
        + count_method_call(&clean, "removeListener")
        + count_method_call(&clean, "removeAllListeners")
        + count_method_call(&clean, "off")
        + count_call_occurrences(&clean, "clearInterval");

    let as_any = clean.matches(" as any").count();
    let as_unknown_as = clean.matches(" as unknown as ").count();
    let ts_ignore = src.matches("@ts-ignore").count();
    let ts_expect_error = src.matches("@ts-expect-error").count();
    let eslint_disable = src.matches("eslint-disable").count();
    let empty_catch = count_empty_catches(&clean);

    let ipc_events = extract_ipc_calls(src);
    let env_reads = extract_env_vars(src);

    FileCodeSignals {
        max_fn_loc,
        fn_gt_150,
        fn_gt_300,
        fn_gt_600,
        max_nesting,
        cyclomatic,
        use_state,
        use_ref,
        use_effect,
        use_memo,
        use_callback,
        max_effect_deps,
        listener_adds,
        listener_removes,
        as_any,
        as_unknown_as,
        ts_ignore,
        ts_expect_error,
        eslint_disable,
        empty_catch,
        baseline_ts_errors: 0,
        ipc_events,
        env_reads,
    }
}

/// Signal #7: Parse `radius/typecheck-baseline.json` into per-repo-path baseline TS error counts.
pub fn parse_typecheck_baseline(root: &Path) -> (usize, HashMap<String, usize>) {
    let path = root.join("radius/typecheck-baseline.json");
    let Ok(text) = fs::read_to_string(&path) else {
        return (0, HashMap::new());
    };
    let mut total = 0usize;
    let mut per_file: HashMap<String, usize> = HashMap::new();
    for line in text.lines() {
        let t = line.trim();
        if !t.starts_with('"') || !t.contains("\\tTS") {
            continue;
        }
        // Format: "<path>\tTSxxxx\t<msg>": <count>,
        if let Some(tab_pos) = t[1..].find("\\t") {
            let raw_path = &t[1..1 + tab_pos];
            if let Some(colon_pos) = t.rfind(':') {
                let num_str = t[colon_pos + 1..].trim().trim_end_matches(',');
                if let Ok(cnt) = num_str.parse::<usize>() {
                    let norm = if let Some(rest) = raw_path.strip_prefix("../") {
                        rest.to_string()
                    } else if raw_path.starts_with("src/") {
                        format!("radius/{}", raw_path)
                    } else {
                        format!("radius/{}", raw_path)
                    };
                    total += cnt;
                    *per_file.entry(norm).or_insert(0) += cnt;
                }
            }
        }
    }
    (total, per_file)
}

/// Signal #8: Aggregate IPC channel graph across all files and detect one-sided / unshared inline channels.
#[derive(Debug, Clone)]
pub struct IpcAuditSummary {
    pub total_unique_channels: usize,
    pub one_sided_channels: Vec<(String, String, Vec<String>)>, // (channel, missing_side, files)
    pub unshared_duplicate_literals: Vec<(String, Vec<String>)>,
}

pub fn audit_ipc_channels(
    prod_files: &[String],
    file_signals: &[FileCodeSignals],
    shared_channel_literals: &HashSet<String>,
) -> IpcAuditSummary {
    #[derive(Default)]
    struct ChanEntry {
        has_main_handle: bool,
        has_main_send: bool,
        has_client_invoke: bool,
        has_client_listen: bool,
        has_literal: bool,
        files: HashSet<String>,
    }
    let mut map: HashMap<String, ChanEntry> = HashMap::new();
    for (path, sig) in prod_files.iter().zip(file_signals.iter()) {
        for r in &sig.ipc_events {
            let e = map.entry(r.channel.clone()).or_default();
            match r.role {
                IpcRole::MainHandle => e.has_main_handle = true,
                IpcRole::MainSend => e.has_main_send = true,
                IpcRole::ClientInvoke => e.has_client_invoke = true,
                IpcRole::ClientListen => e.has_client_listen = true,
            }
            if r.is_literal {
                e.has_literal = true;
            }
            e.files.insert(path.clone());
        }
    }

    let mut one_sided = Vec::new();
    let mut unshared_dups = Vec::new();
    for (chan, e) in &map {
        let mut files: Vec<String> = e.files.iter().cloned().collect();
        files.sort();
        if e.has_main_handle && !e.has_client_invoke && !e.has_client_listen {
            one_sided.push((chan.clone(), "no-client-invoke".to_string(), files.clone()));
        } else if e.has_client_invoke && !e.has_main_handle {
            one_sided.push((chan.clone(), "no-main-handler".to_string(), files.clone()));
        } else if e.has_main_send && !e.has_client_listen {
            one_sided.push((chan.clone(), "no-client-listener".to_string(), files.clone()));
        } else if e.has_client_listen && !e.has_main_send && !e.has_main_handle {
            one_sided.push((chan.clone(), "no-main-sender".to_string(), files.clone()));
        }
        if e.has_literal && files.len() >= 2 && !shared_channel_literals.contains(chan) {
            let has_main = files.iter().any(|f| f.starts_with("radius/src/main/"));
            let has_other = files
                .iter()
                .any(|f| f.starts_with("radius/src/preload/") || f.starts_with("radius/src/renderer/"));
            if has_main && has_other {
                unshared_dups.push((chan.clone(), files));
            }
        }
    }
    one_sided.sort_by(|a, b| a.0.cmp(&b.0));
    unshared_dups.sort_by(|a, b| b.1.len().cmp(&a.1.len()).then_with(|| a.0.cmp(&b.0)));

    IpcAuditSummary {
        total_unique_channels: map.len(),
        one_sided_channels: one_sided,
        unshared_duplicate_literals: unshared_dups,
    }
}

/// Collect string literals declared in `radius/src/shared/` to tell whether an IPC channel lives in shared contracts.
pub fn collect_shared_string_literals(root: &Path, prod_files: &[String]) -> HashSet<String> {
    let mut set = HashSet::new();
    for rel in prod_files {
        if !rel.starts_with("radius/src/shared/") {
            continue;
        }
        if let Ok(src) = fs::read_to_string(root.join(rel)) {
            let bytes = src.as_bytes();
            let mut i = 0;
            while i < bytes.len() {
                if bytes[i] == b'\'' || bytes[i] == b'"' {
                    let q = bytes[i];
                    let start = i + 1;
                    i += 1;
                    while i < bytes.len() && bytes[i] != q && bytes[i] != b'\n' {
                        if bytes[i] == b'\\' {
                            i += 2;
                            continue;
                        }
                        i += 1;
                    }
                    if i < bytes.len() && bytes[i] == q {
                        let s = &src[start..i];
                        if s.len() >= 3 && s.len() <= 120 && (s.contains(':') || s.contains('-') || s.contains('.')) {
                            set.insert(s.to_string());
                        }
                    }
                }
                i += 1;
            }
        }
    }
    set
}

/// Signal #9: Env-var & feature-flag liveness audit.
#[derive(Debug, Clone)]
pub struct EnvVarAudit {
    pub total_unique_prod_vars: usize,
    pub dormant_vars: Vec<(String, Vec<String>)>, // read in prod, never referenced in scripts/docs/workflows/env-examples/native
}

fn is_standard_os_or_tool_env(name: &str) -> bool {
    matches!(
        name,
        "PATH"
            | "HOME"
            | "USER"
            | "USERNAME"
            | "LOGNAME"
            | "SHELL"
            | "TERM"
            | "TMPDIR"
            | "TEMP"
            | "TMP"
            | "PWD"
            | "OLDPWD"
            | "SHLVL"
            | "LANG"
            | "LC_ALL"
            | "LC_CTYPE"
            | "TZ"
            | "DISPLAY"
            | "WAYLAND_DISPLAY"
            | "NODE_ENV"
            | "NODE_OPTIONS"
            | "CI"
            | "DEBUG"
            | "EDITOR"
            | "VISUAL"
            | "PAGER"
            | "HOMEBREW_PREFIX"
            | "APPDATA"
            | "LOCALAPPDATA"
            | "USERPROFILE"
            | "SYSTEMROOT"
            | "WINDIR"
            | "COMSPEC"
            | "PROGRAMFILES"
            | "PROGRAMFILES(X86)"
            | "PROGRAMDATA"
            | "PROCESSOR_ARCHITECTURE"
            | "PATHEXT"
            | "HTTP_PROXY"
            | "HTTPS_PROXY"
            | "NO_PROXY"
            | "ALL_PROXY"
            | "SSL_CERT_FILE"
            | "SSL_CERT_DIR"
            | "GITHUB_ACTIONS"
            | "GITHUB_TOKEN"
            | "ANTHROPIC_API_KEY"
            | "OPENAI_API_KEY"
            | "AZURE_OPENAI_API_KEY"
            | "CODEX_HOME"
            | "CLAUDE_CONFIG_DIR"
            | "ELECTRON_RUN_AS_NODE"
            | "ELECTRON_DISABLE_SANDBOX"
            | "ELECTRON_RENDERER_URL"
            | "ELECTRON_ENABLE_LOGGING"
    ) || name.starts_with("XDG_")
        || name.starts_with("npm_")
        || name.starts_with("PNPM_")
        || name.starts_with("VITEST")
        || name.starts_with("JEST_")
        || name.starts_with("MAIN_VITE_")
        || name.starts_with("RENDERER_VITE_")
        || name.starts_with("VITE_")
}

fn collect_all_uppercase_tokens_in_dir(dir: &Path, out: &mut HashSet<String>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for e in entries.flatten() {
        let p = e.path();
        let name = e.file_name();
        let ns = name.to_string_lossy();
        if matches!(
            ns.as_ref(),
            "node_modules" | "dist" | "out" | ".git" | ".build" | "target" | "coverage"
        ) {
            continue;
        }
        if p.is_dir() {
            collect_all_uppercase_tokens_in_dir(&p, out);
        } else if let Ok(meta) = p.metadata() {
            if meta.len() > 2 * 1024 * 1024 {
                continue;
            }
            if let Ok(text) = fs::read_to_string(&p) {
                let bytes = text.as_bytes();
                let mut i = 0;
                while i < bytes.len() {
                    if bytes[i].is_ascii_uppercase() {
                        let start = i;
                        while i < bytes.len()
                            && (bytes[i].is_ascii_uppercase()
                                || bytes[i].is_ascii_digit()
                                || bytes[i] == b'_')
                        {
                            i += 1;
                        }
                        if i - start >= 4 && text[start..i].contains('_') {
                            out.insert(text[start..i].to_string());
                        }
                    } else {
                        i += 1;
                    }
                }
            }
        }
    }
}

pub fn audit_env_vars(
    root: &Path,
    prod_files: &[String],
    file_signals: &[FileCodeSignals],
) -> EnvVarAudit {
    let mut var_readers: HashMap<String, Vec<String>> = HashMap::new();
    for (path, sig) in prod_files.iter().zip(file_signals.iter()) {
        for v in &sig.env_reads {
            if !is_standard_os_or_tool_env(v) {
                var_readers.entry(v.clone()).or_default().push(path.clone());
            }
        }
    }

    // Collect every uppercase underscore token appearing in scripts, docs, workflows, native, Makefile, .env*
    let mut external_refs: HashSet<String> = HashSet::new();
    for sub in [
        "radius/scripts",
        "docs",
        ".github/workflows",
        "radius/native",
    ] {
        collect_all_uppercase_tokens_in_dir(&root.join(sub), &mut external_refs);
    }
    for single in [
        "Makefile",
        "package.json",
        "radius/package.json",
        "radius/.env.example",
        "DEVELOPMENT.md",
        "AGENTS.md",
        "README.md",
    ] {
        if let Ok(text) = fs::read_to_string(root.join(single)) {
            let bytes = text.as_bytes();
            let mut i = 0;
            while i < bytes.len() {
                if bytes[i].is_ascii_uppercase() {
                    let start = i;
                    while i < bytes.len()
                        && (bytes[i].is_ascii_uppercase()
                            || bytes[i].is_ascii_digit()
                            || bytes[i] == b'_')
                    {
                        i += 1;
                    }
                    if i - start >= 4 && text[start..i].contains('_') {
                        external_refs.insert(text[start..i].to_string());
                    }
                } else {
                    i += 1;
                }
            }
        }
    }

    let mut dormant: Vec<(String, Vec<String>)> = var_readers
        .iter()
        .filter(|(k, _)| !external_refs.contains(*k))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    dormant.sort_by(|a, b| b.1.len().cmp(&a.1.len()).then_with(|| a.0.cmp(&b.0)));

    EnvVarAudit {
        total_unique_prod_vars: var_readers.len(),
        dormant_vars: dormant,
    }
}

/// Signal #11: Source-text / regex test coupling ratio.
#[derive(Debug, Clone)]
pub struct SourceTextTestSummary {
    pub source_text_tests: usize,
    pub ratio: f64,
    pub examples: Vec<(String, usize)>, // (test_path, read_count)
}

pub fn audit_source_text_tests(root: &Path, test_files: &[String]) -> SourceTextTestSummary {
    let mut coupled = Vec::new();
    for rel in test_files {
        let Ok(src) = fs::read_to_string(root.join(rel)) else {
            continue;
        };
        let has_read = src.contains("readFileSync(") || src.contains("readFile(");
        if !has_read {
            continue;
        }
        // Check if it reads production TS/TSX source files (rather than JSON fixtures or temp files)
        let reads_prod_src = (src.contains("src/main")
            || src.contains("src/renderer")
            || src.contains("src/preload")
            || src.contains("src/shared")
            || src.contains("'src'")
            || src.contains("\"src\""))
            && (src.contains(".ts'")
                || src.contains(".ts\"")
                || src.contains(".tsx'")
                || src.contains(".tsx\"")
                || src.contains(".includes(")
                || src.contains(".match("));
        if reads_prod_src {
            let cnt = src.matches("readFileSync(").count() + src.matches("readFile(").count();
            coupled.push((rel.clone(), cnt));
        }
    }
    coupled.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let total = test_files.len();
    let ratio = if total == 0 {
        0.0
    } else {
        coupled.len() as f64 / total as f64
    };
    SourceTextTestSummary {
        source_text_tests: coupled.len(),
        ratio,
        examples: coupled,
    }
}

/// Signal #12: Native (radius/native/) Swift / Obj-C++ / C++ LOC tiers & churn parity.
#[derive(Debug, Clone)]
pub struct NativeFileStat {
    pub path: String,
    pub loc: usize,
    pub max_fn_loc: usize,
    pub fix_commits: usize,
    pub commits_90d: usize,
}

#[derive(Debug, Clone)]
pub struct NativeAuditSummary {
    pub total_files: usize,
    pub total_loc: usize,
    pub gt_1k: Vec<NativeFileStat>,
    pub gt_3k: Vec<NativeFileStat>,
}

fn walk_native(root: &Path, dir: &Path, out: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for e in entries.flatten() {
        let p = e.path();
        let ns = e.file_name().to_string_lossy().to_string();
        if matches!(
            ns.as_str(),
            "Tests" | "tests" | "test" | ".build" | "build" | "node_modules" | "DerivedData"
        ) {
            continue;
        }
        if p.is_dir() {
            walk_native(root, &p, out);
        } else if matches!(
            p.extension().and_then(|x| x.to_str()),
            Some("swift" | "mm" | "m" | "cc" | "cpp" | "h" | "hpp")
        ) {
            if let Ok(rel) = p.strip_prefix(root) {
                out.push(rel.to_string_lossy().replace('\\', "/"));
            }
        }
    }
}

pub fn audit_native_sources(
    root: &Path,
    fix_lookup: &HashMap<String, (usize, usize)>,
) -> NativeAuditSummary {
    let native_dir = root.join("radius/native");
    let mut files = Vec::new();
    if native_dir.is_dir() {
        walk_native(root, &native_dir, &mut files);
    }
    files.sort();
    let mut total_loc = 0usize;
    let mut gt_1k = Vec::new();
    let mut gt_3k = Vec::new();

    for rel in &files {
        let src = fs::read_to_string(root.join(rel)).unwrap_or_default();
        let loc = src.lines().count();
        total_loc += loc;
        if loc > 1000 {
            let clean = strip_comments_and_strings(&src);
            let (max_fn, _, _, _, _) = analyze_functions_and_nesting(&clean);
            let &(fix_commits, commits_90d) = fix_lookup.get(rel).unwrap_or(&(0, 0));
            let rec = NativeFileStat {
                path: rel.clone(),
                loc,
                max_fn_loc: max_fn,
                fix_commits,
                commits_90d,
            };
            if loc > 3000 {
                gt_3k.push(rec.clone());
            }
            gt_1k.push(rec);
        }
    }
    gt_1k.sort_by(|a, b| b.loc.cmp(&a.loc));
    gt_3k.sort_by(|a, b| b.loc.cmp(&a.loc));

    NativeAuditSummary {
        total_files: files.len(),
        total_loc,
        gt_1k,
        gt_3k,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_hooks_listeners_ipc_and_type_debt() {
        let src = r#"
import { ipcMain } from 'electron'
export function useThing() {
  const [a, setA] = useState(0)
  const r = useRef(null)
  useEffect(() => {
    window.addEventListener('resize', () => {})
    ipcMain.handle('demo:ping', () => {})
    try { doX() } catch (e) {}
  }, [a, r, setA])
  const x = process.env.RADIUS_FAKE_FLAG as any
  // @ts-expect-error legacy
  return x
}
"#;
        let s = analyze_file_signals(src);
        assert_eq!(s.use_state, 1);
        assert_eq!(s.use_ref, 1);
        assert_eq!(s.use_effect, 1);
        assert_eq!(s.max_effect_deps, 3);
        assert_eq!(s.listener_adds, 1);
        assert_eq!(s.listener_removes, 0);
        assert_eq!(s.as_any, 1);
        assert_eq!(s.ts_expect_error, 1);
        assert_eq!(s.empty_catch, 1);
        assert_eq!(s.ipc_events.len(), 1);
        assert_eq!(s.ipc_events[0].channel, "demo:ping");
        assert!(s.env_reads.contains(&"RADIUS_FAKE_FLAG".to_string()));
    }
}
