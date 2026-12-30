#[derive(Debug, Clone)]
pub struct NamedBinding {
    pub imported: String,
    pub local: String,
    pub is_type: bool,
}

#[derive(Debug, Clone)]
pub struct ImportEdge {
    pub specifier: String,
    pub is_type_only: bool,
    pub is_dynamic: bool,
    pub is_reexport: bool,
    pub is_star_reexport: bool,
    pub default_name: Option<String>,
    pub namespace_name: Option<String>,
    pub named: Vec<NamedBinding>,
}

#[derive(Debug, Clone)]
pub struct ExportDecl {
    pub name: String,
    pub is_type_only: bool,
    pub is_reexport: bool,
}

#[derive(Debug, Clone)]
pub struct ParsedFile {
    pub total_loc: usize,
    pub code_loc: usize,
    pub imports: Vec<ImportEdge>,
    pub exports: Vec<ExportDecl>,
}

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Ident(String),
    Str(String),
    Punct(char),
}

fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b == b'$' || b >= 0x80
}

fn is_ident_cont(b: u8) -> bool {
    is_ident_start(b) || b.is_ascii_digit()
}

fn can_precede_regex(prev: Option<&Tok>) -> bool {
    match prev {
        None => true,
        Some(Tok::Punct(c)) => matches!(
            c,
            '(' | '['
                | '{'
                | ','
                | ';'
                | ':'
                | '='
                | '!'
                | '&'
                | '|'
                | '?'
                | '+'
                | '-'
                | '*'
                | '%'
                | '^'
                | '~'
                | '<'
                | '>'
        ),
        Some(Tok::Ident(s)) => matches!(
            s.as_str(),
            "return"
                | "case"
                | "throw"
                | "in"
                | "of"
                | "typeof"
                | "void"
                | "delete"
                | "new"
                | "await"
                | "yield"
                | "else"
                | "do"
        ),
        Some(Tok::Str(_)) => false,
    }
}

fn tokenize(src: &str) -> Vec<Tok> {
    let bytes = src.as_bytes();
    let n = bytes.len();
    let mut i = 0usize;
    let mut tokens = Vec::with_capacity(n / 8);
    let mut tmpl_brace_stack: Vec<usize> = Vec::new();
    let mut brace_depth: usize = 0;

    while i < n {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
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
                i += 1;
            }
            i = (i + 2).min(n);
            continue;
        }
        if b == b'/' && can_precede_regex(tokens.last()) {
            let is_jsx_close = matches!(tokens.last(), Some(Tok::Punct('<')));
            if !is_jsx_close {
                let start = i;
                i += 1;
                let mut in_class = false;
                let mut ok = false;
                while i < n {
                    let c = bytes[i];
                    if c == b'\n' || c == b'\r' {
                        break;
                    }
                    if c == b'\\' {
                        i += 2;
                        continue;
                    }
                    if c == b'[' {
                        in_class = true;
                    } else if c == b']' {
                        in_class = false;
                    } else if c == b'/' && !in_class {
                        i += 1;
                        while i < n && bytes[i].is_ascii_alphabetic() {
                            i += 1;
                        }
                        ok = true;
                        break;
                    }
                    i += 1;
                }
                if ok {
                    tokens.push(Tok::Str(String::new()));
                    continue;
                } else {
                    i = start;
                }
            }
        }
        if b == b'\'' || b == b'"' {
            let quote = b;
            i += 1;
            let mut s = String::new();
            while i < n {
                let c = bytes[i];
                if c == b'\\' && i + 1 < n {
                    let next = bytes[i + 1];
                    s.push(next as char);
                    i += 2;
                    continue;
                }
                if c == quote {
                    i += 1;
                    break;
                }
                if c == b'\n' {
                    break;
                }
                if let Some(ch) = src[i..].chars().next() {
                    s.push(ch);
                    i += ch.len_utf8();
                } else {
                    i += 1;
                }
            }
            tokens.push(Tok::Str(s));
            continue;
        }
        if b == b'`' {
            i += 1;
            let mut s = String::new();
            let mut has_expr = false;
            while i < n {
                let c = bytes[i];
                if c == b'\\' && i + 1 < n {
                    i += 2;
                    continue;
                }
                if c == b'$' && i + 1 < n && bytes[i + 1] == b'{' {
                    i += 2;
                    brace_depth += 1;
                    tmpl_brace_stack.push(brace_depth);
                    has_expr = true;
                    break;
                }
                if c == b'`' {
                    i += 1;
                    break;
                }
                if let Some(ch) = src[i..].chars().next() {
                    if !has_expr {
                        s.push(ch);
                    }
                    i += ch.len_utf8();
                } else {
                    i += 1;
                }
            }
            tokens.push(Tok::Str(if has_expr { String::new() } else { s }));
            continue;
        }
        if b == b'}' {
            if let Some(&target_depth) = tmpl_brace_stack.last() {
                if brace_depth == target_depth {
                    tmpl_brace_stack.pop();
                    brace_depth = brace_depth.saturating_sub(1);
                    i += 1;
                    while i < n {
                        let c = bytes[i];
                        if c == b'\\' && i + 1 < n {
                            i += 2;
                            continue;
                        }
                        if c == b'$' && i + 1 < n && bytes[i + 1] == b'{' {
                            i += 2;
                            brace_depth += 1;
                            tmpl_brace_stack.push(brace_depth);
                            break;
                        }
                        if c == b'`' {
                            i += 1;
                            break;
                        }
                        i += 1;
                    }
                    continue;
                }
            }
            brace_depth = brace_depth.saturating_sub(1);
            tokens.push(Tok::Punct('}'));
            i += 1;
            continue;
        }
        if b == b'{' {
            brace_depth += 1;
            tokens.push(Tok::Punct('{'));
            i += 1;
            continue;
        }
        if is_ident_start(b) {
            let start = i;
            while i < n && is_ident_cont(bytes[i]) {
                i += 1;
            }
            tokens.push(Tok::Ident(src[start..i].to_string()));
            continue;
        }
        if b.is_ascii_digit() {
            while i < n
                && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'.')
            {
                i += 1;
            }
            continue;
        }
        if let Some(ch) = src[i..].chars().next() {
            tokens.push(Tok::Punct(ch));
            i += ch.len_utf8();
        } else {
            i += 1;
        }
    }

    tokens
}

fn is_ident(tok: Option<&Tok>, expected: &str) -> bool {
    matches!(tok, Some(Tok::Ident(s)) if s == expected)
}

fn is_punct(tok: Option<&Tok>, expected: char) -> bool {
    matches!(tok, Some(Tok::Punct(c)) if *c == expected)
}

fn parse_braced_specifiers(tokens: &[Tok], mut i: usize) -> (Vec<NamedBinding>, usize) {
    let mut out = Vec::new();
    if !is_punct(tokens.get(i), '{') {
        return (out, i);
    }
    i += 1;
    let n = tokens.len();
    while i < n && !is_punct(tokens.get(i), '}') {
        if is_punct(tokens.get(i), ',') {
            i += 1;
            continue;
        }
        let mut is_type = false;
        if is_ident(tokens.get(i), "type")
            && matches!(tokens.get(i + 1), Some(Tok::Ident(next)) if next != "as")
        {
            is_type = true;
            i += 1;
        }
        let imported = match tokens.get(i) {
            Some(Tok::Ident(s)) | Some(Tok::Str(s)) => {
                i += 1;
                s.clone()
            }
            _ => {
                i += 1;
                continue;
            }
        };
        let mut local = imported.clone();
        if is_ident(tokens.get(i), "as") {
            i += 1;
            if let Some(Tok::Ident(s)) | Some(Tok::Str(s)) = tokens.get(i) {
                local = s.clone();
                i += 1;
            }
        }
        out.push(NamedBinding {
            imported,
            local,
            is_type,
        });
        if is_punct(tokens.get(i), ',') {
            i += 1;
        }
    }
    if is_punct(tokens.get(i), '}') {
        i += 1;
    }
    (out, i)
}

pub fn parse_source(src: &str) -> ParsedFile {
    let mut total_loc = 0usize;
    let mut code_loc = 0usize;
    for line in src.lines() {
        total_loc += 1;
        let t = line.trim();
        if !t.is_empty() && !t.starts_with("//") {
            code_loc += 1;
        }
    }

    let tokens = tokenize(src);
    let n = tokens.len();
    let mut imports = Vec::new();
    let mut exports = Vec::new();
    let mut brace_depth: usize = 0;
    let mut i = 0usize;

    while i < n {
        if is_punct(tokens.get(i), '{') {
            brace_depth += 1;
            i += 1;
            continue;
        }
        if is_punct(tokens.get(i), '}') {
            brace_depth = brace_depth.saturating_sub(1);
            i += 1;
            continue;
        }

        // Dynamic import('...')
        if is_ident(tokens.get(i), "import")
            && is_punct(tokens.get(i + 1), '(')
            && !is_punct(i.checked_sub(1).and_then(|k| tokens.get(k)), '.')
        {
            if let Some(Tok::Str(spec)) = tokens.get(i + 2) {
                if !spec.is_empty() {
                    imports.push(ImportEdge {
                        specifier: spec.clone(),
                        is_type_only: false,
                        is_dynamic: true,
                        is_reexport: false,
                        is_star_reexport: false,
                        default_name: None,
                        namespace_name: None,
                        named: Vec::new(),
                    });
                }
            }
            i += 2;
            continue;
        }

        // CJS require('...')
        if is_ident(tokens.get(i), "require")
            && is_punct(tokens.get(i + 1), '(')
            && !is_punct(i.checked_sub(1).and_then(|k| tokens.get(k)), '.')
        {
            if let Some(Tok::Str(spec)) = tokens.get(i + 2) {
                if is_punct(tokens.get(i + 3), ')') && !spec.is_empty() {
                    imports.push(ImportEdge {
                        specifier: spec.clone(),
                        is_type_only: false,
                        is_dynamic: true,
                        is_reexport: false,
                        is_star_reexport: false,
                        default_name: None,
                        namespace_name: None,
                        named: Vec::new(),
                    });
                }
            }
            i += 2;
            continue;
        }

        // new URL('./worker.ts', import.meta.url)
        if is_ident(tokens.get(i), "URL")
            && is_punct(tokens.get(i + 1), '(')
            && matches!(tokens.get(i + 2), Some(Tok::Str(_)))
            && is_punct(tokens.get(i + 3), ',')
            && is_ident(tokens.get(i + 4), "import")
        {
            if let Some(Tok::Str(spec)) = tokens.get(i + 2) {
                if spec.starts_with('.') {
                    imports.push(ImportEdge {
                        specifier: spec.clone(),
                        is_type_only: false,
                        is_dynamic: true,
                        is_reexport: false,
                        is_star_reexport: false,
                        default_name: None,
                        namespace_name: None,
                        named: Vec::new(),
                    });
                }
            }
            i += 4;
            continue;
        }

        // Top-level static import
        if brace_depth == 0
            && is_ident(tokens.get(i), "import")
            && !is_punct(i.checked_sub(1).and_then(|k| tokens.get(k)), '.')
            && !is_punct(tokens.get(i + 1), '.')
            && !is_punct(tokens.get(i + 1), '(')
        {
            let mut j = i + 1;
            if let Some(Tok::Str(spec)) = tokens.get(j) {
                imports.push(ImportEdge {
                    specifier: spec.clone(),
                    is_type_only: false,
                    is_dynamic: false,
                    is_reexport: false,
                    is_star_reexport: false,
                    default_name: None,
                    namespace_name: None,
                    named: Vec::new(),
                });
                i = j + 1;
                continue;
            }

            let mut is_type_only = false;
            if is_ident(tokens.get(j), "type")
                && !is_ident(tokens.get(j + 1), "from")
                && !is_punct(tokens.get(j + 1), ',')
            {
                is_type_only = true;
                j += 1;
            }

            let mut default_name = None;
            let mut namespace_name = None;
            let mut named = Vec::new();

            if is_punct(tokens.get(j), '*') {
                j += 1;
                if is_ident(tokens.get(j), "as") {
                    j += 1;
                    if let Some(Tok::Ident(ns)) = tokens.get(j) {
                        namespace_name = Some(ns.clone());
                        j += 1;
                    }
                }
            } else if is_punct(tokens.get(j), '{') {
                let (b, next_j) = parse_braced_specifiers(&tokens, j);
                named = b;
                j = next_j;
            } else if let Some(Tok::Ident(def)) = tokens.get(j) {
                default_name = Some(def.clone());
                j += 1;
                if is_punct(tokens.get(j), ',') {
                    j += 1;
                    if is_punct(tokens.get(j), '{') {
                        let (b, next_j) = parse_braced_specifiers(&tokens, j);
                        named = b;
                        j = next_j;
                    } else if is_punct(tokens.get(j), '*') {
                        j += 1;
                        if is_ident(tokens.get(j), "as") {
                            j += 1;
                            if let Some(Tok::Ident(ns)) = tokens.get(j) {
                                namespace_name = Some(ns.clone());
                                j += 1;
                            }
                        }
                    }
                }
            }

            if is_ident(tokens.get(j), "from") {
                j += 1;
                if let Some(Tok::Str(spec)) = tokens.get(j) {
                    let effective_type_only = is_type_only
                        || (default_name.is_none()
                            && namespace_name.is_none()
                            && !named.is_empty()
                            && named.iter().all(|b| b.is_type));
                    imports.push(ImportEdge {
                        specifier: spec.clone(),
                        is_type_only: effective_type_only,
                        is_dynamic: false,
                        is_reexport: false,
                        is_star_reexport: false,
                        default_name,
                        namespace_name,
                        named,
                    });
                    i = j + 1;
                    continue;
                }
            }
            i += 1;
            continue;
        }

        // Top-level export
        if brace_depth == 0
            && is_ident(tokens.get(i), "export")
            && !is_punct(i.checked_sub(1).and_then(|k| tokens.get(k)), '.')
        {
            let mut j = i + 1;
            let mut is_type_stmt = false;
            if is_ident(tokens.get(j), "type")
                && (is_punct(tokens.get(j + 1), '{') || is_punct(tokens.get(j + 1), '*'))
            {
                is_type_stmt = true;
                j += 1;
            }

            if is_punct(tokens.get(j), '*') {
                j += 1;
                let mut ns_export = None;
                if is_ident(tokens.get(j), "as") {
                    j += 1;
                    if let Some(Tok::Ident(ns)) = tokens.get(j) {
                        ns_export = Some(ns.clone());
                        j += 1;
                    }
                }
                if is_ident(tokens.get(j), "from") {
                    j += 1;
                    if let Some(Tok::Str(spec)) = tokens.get(j) {
                        if let Some(ns) = &ns_export {
                            exports.push(ExportDecl {
                                name: ns.clone(),
                                is_type_only: is_type_stmt,
                                is_reexport: true,
                            });
                        }
                        imports.push(ImportEdge {
                            specifier: spec.clone(),
                            is_type_only: is_type_stmt,
                            is_dynamic: false,
                            is_reexport: true,
                            is_star_reexport: ns_export.is_none(),
                            default_name: None,
                            namespace_name: ns_export,
                            named: Vec::new(),
                        });
                        i = j + 1;
                        continue;
                    }
                }
                i += 1;
                continue;
            }

            if is_punct(tokens.get(j), '{') {
                let (bindings, next_j) = parse_braced_specifiers(&tokens, j);
                j = next_j;
                if is_ident(tokens.get(j), "from") {
                    j += 1;
                    if let Some(Tok::Str(spec)) = tokens.get(j) {
                        let effective_type_only = is_type_stmt
                            || (!bindings.is_empty() && bindings.iter().all(|b| b.is_type));
                        for b in &bindings {
                            exports.push(ExportDecl {
                                name: b.local.clone(),
                                is_type_only: is_type_stmt || b.is_type,
                                is_reexport: true,
                            });
                        }
                        imports.push(ImportEdge {
                            specifier: spec.clone(),
                            is_type_only: effective_type_only,
                            is_dynamic: false,
                            is_reexport: true,
                            is_star_reexport: false,
                            default_name: None,
                            namespace_name: None,
                            named: bindings,
                        });
                        i = j + 1;
                        continue;
                    }
                } else {
                    for b in &bindings {
                        exports.push(ExportDecl {
                            name: b.local.clone(),
                            is_type_only: is_type_stmt || b.is_type,
                            is_reexport: false,
                        });
                    }
                    i = j;
                    continue;
                }
            }

            if is_ident(tokens.get(j), "default") {
                exports.push(ExportDecl {
                    name: "default".to_string(),
                    is_type_only: false,
                    is_reexport: false,
                });
                i = j + 1;
                continue;
            }

            if is_ident(tokens.get(j), "declare") {
                j += 1;
            }
            if is_ident(tokens.get(j), "async") || is_ident(tokens.get(j), "abstract") {
                j += 1;
            }

            if is_ident(tokens.get(j), "type") || is_ident(tokens.get(j), "interface") {
                if let Some(Tok::Ident(name)) = tokens.get(j + 1) {
                    exports.push(ExportDecl {
                        name: name.clone(),
                        is_type_only: true,
                        is_reexport: false,
                    });
                    i = j + 2;
                    continue;
                }
            }

            if is_ident(tokens.get(j), "const") && is_ident(tokens.get(j + 1), "enum") {
                if let Some(Tok::Ident(name)) = tokens.get(j + 2) {
                    exports.push(ExportDecl {
                        name: name.clone(),
                        is_type_only: false,
                        is_reexport: false,
                    });
                    i = j + 3;
                    continue;
                }
            }
            if is_ident(tokens.get(j), "function")
                || is_ident(tokens.get(j), "class")
                || is_ident(tokens.get(j), "enum")
                || is_ident(tokens.get(j), "namespace")
            {
                let mut k = j + 1;
                if is_punct(tokens.get(k), '*') {
                    k += 1;
                }
                if let Some(Tok::Ident(name)) = tokens.get(k) {
                    exports.push(ExportDecl {
                        name: name.clone(),
                        is_type_only: false,
                        is_reexport: false,
                    });
                    i = k + 1;
                    continue;
                }
            }

            if is_ident(tokens.get(j), "const")
                || is_ident(tokens.get(j), "let")
                || is_ident(tokens.get(j), "var")
            {
                let k = j + 1;
                if let Some(Tok::Ident(name)) = tokens.get(k) {
                    exports.push(ExportDecl {
                        name: name.clone(),
                        is_type_only: false,
                        is_reexport: false,
                    });
                    i = k + 1;
                    continue;
                } else if is_punct(tokens.get(k), '{') {
                    let mut p = k + 1;
                    while p < n && !is_punct(tokens.get(p), '}') {
                        if let Some(Tok::Ident(a)) = tokens.get(p) {
                            if is_punct(tokens.get(p + 1), ':') {
                                if let Some(Tok::Ident(b)) = tokens.get(p + 2) {
                                    exports.push(ExportDecl {
                                        name: b.clone(),
                                        is_type_only: false,
                                        is_reexport: false,
                                    });
                                    p += 3;
                                    continue;
                                }
                            } else {
                                exports.push(ExportDecl {
                                    name: a.clone(),
                                    is_type_only: false,
                                    is_reexport: false,
                                });
                            }
                        }
                        p += 1;
                    }
                    i = (p + 1).min(n);
                    continue;
                }
            }

            i += 1;
            continue;
        }

        i += 1;
    }

    ParsedFile {
        total_loc,
        code_loc,
        imports,
        exports,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_static_dynamic_and_type_imports() {
        let src = r#"
import type { Foo } from './types'
import Bar, { a as b, type C } from './bar'
import * as ns from '../util'
export { x } from './re'
export type MyType = string
export function hello() {
  const m = import('./lazy')
  const s = `import { fake } from './not-real'`
  return m
}
"#;
        let p = parse_source(src);
        assert_eq!(p.imports.len(), 5);
        assert!(p.imports[0].is_type_only);
        assert!(!p.imports[1].is_type_only);
        assert_eq!(p.imports[1].default_name.as_deref(), Some("Bar"));
        assert_eq!(p.imports[1].named.len(), 2);
        assert_eq!(p.imports[1].named[0].local, "b");
        assert!(p.imports[4].is_dynamic);
        assert_eq!(p.imports[4].specifier, "./lazy");
        assert!(p.exports.iter().any(|e| e.name == "MyType" && e.is_type_only));
        assert!(p.exports.iter().any(|e| e.name == "hello" && !e.is_type_only));
    }
}
