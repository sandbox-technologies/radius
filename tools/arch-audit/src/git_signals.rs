use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, Default)]
pub struct GitFileHistory {
    pub last_ts: i64,
    pub first_ts: i64,
    pub commits: usize,
    pub commits_30d: usize,
    pub commits_90d: usize,
    pub fix_commits: usize,
    pub revert_commits: usize,
    pub added_lines: usize,
    pub deleted_lines: usize,
    pub author_commits: HashMap<String, usize>,
    pub authors_60d: HashSet<String>,
}

impl GitFileHistory {
    pub fn churn_lines(&self) -> usize {
        self.added_lines + self.deleted_lines
    }

    /// Rework / thrash ratio: `(added + deleted) / max(|added - deleted|, 1)`.
    pub fn net_churn_ratio(&self) -> f64 {
        let net = (self.added_lines as isize - self.deleted_lines as isize).unsigned_abs().max(1);
        self.churn_lines() as f64 / net as f64
    }

    /// Shannon entropy of commit authorship in bits (higher = more fragmented ownership).
    pub fn authorship_entropy(&self) -> f64 {
        if self.commits <= 1 {
            return 0.0;
        }
        let n = self.commits as f64;
        let mut h = 0.0;
        for &c in self.author_commits.values() {
            let p = c as f64 / n;
            if p > 0.0 {
                h -= p * p.log2();
            }
        }
        h
    }

    pub fn fix_ratio(&self) -> f64 {
        if self.commits == 0 {
            0.0
        } else {
            self.fix_commits as f64 / self.commits as f64
        }
    }
}

#[derive(Debug, Clone)]
pub struct CoChangePair {
    pub file_a: String,
    pub file_b: String,
    pub support: usize,
    pub cond_prob: f64,
    pub lift: f64,
}

#[derive(Debug, Clone, Default)]
pub struct GitHistoryData {
    pub now_ts: i64,
    pub total_commits: usize,
    pub files: HashMap<String, GitFileHistory>,
    pub commit_file_sets: Vec<Vec<String>>,
}

fn is_fix_subject(subj_lower: &str) -> bool {
    subj_lower.starts_with("fix:")
        || subj_lower.starts_with("fix(")
        || subj_lower.starts_with("fix ")
        || subj_lower.starts_with("revert ")
        || subj_lower.starts_with("revert:")
        || subj_lower.contains(" fix ")
        || subj_lower.contains("bugfix")
        || subj_lower.contains("hotfix")
}

/// Extract git history directly via `git log` for a given repository & ref (max_commits caps CI runtime cleanly).
pub fn collect_git_history(repo_root: &Path, git_ref: &str, max_commits: usize) -> GitHistoryData {
    let mut data = GitHistoryData::default();

    // Determine reference timestamp
    if let Ok(out) = Command::new("git")
        .args(["-C", &repo_root.to_string_lossy(), "log", "-1", "--format=%ct", git_ref])
        .output()
    {
        if out.status.success() {
            let s = String::from_utf8_lossy(&out.stdout);
            if let Ok(ts) = s.trim().parse::<i64>() {
                data.now_ts = ts;
            }
        }
    }
    if data.now_ts == 0 {
        return data;
    }

    let mut args = vec![
        "-C".to_string(),
        repo_root.to_string_lossy().to_string(),
        "log".to_string(),
        git_ref.to_string(),
        "--no-merges".to_string(),
        "--numstat".to_string(),
        "--format=COMMIT\t%ct\t%ae\t%s".to_string(),
    ];
    if max_commits > 0 {
        args.push(format!("-n{}", max_commits));
    }

    let Ok(out) = Command::new("git").args(&args).output() else {
        return data;
    };
    if !out.status.success() {
        return data;
    }

    let text = String::from_utf8_lossy(&out.stdout);
    let ts_30d = data.now_ts - 30 * 86400;
    let ts_60d = data.now_ts - 60 * 86400;
    let ts_90d = data.now_ts - 90 * 86400;

    let mut cur_ts = 0i64;
    let mut cur_author = String::new();
    let mut cur_fix = false;
    let mut cur_revert = false;
    let mut cur_files: Vec<String> = Vec::new();

    let flush_commit = |cur_files: &mut Vec<String>, sets: &mut Vec<Vec<String>>| {
        // Ignore bulk sweeps/reformats (>30 files) so co-change measures real logical coupling
        if cur_files.len() >= 2 && cur_files.len() <= 30 {
            cur_files.sort();
            cur_files.dedup();
            sets.push(std::mem::take(cur_files));
        } else {
            cur_files.clear();
        }
    };

    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("COMMIT\t") {
            flush_commit(&mut cur_files, &mut data.commit_file_sets);
            data.total_commits += 1;
            let mut parts = rest.splitn(3, '\t');
            cur_ts = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
            cur_author = parts.next().unwrap_or("").to_lowercase();
            let subj = parts.next().unwrap_or("").to_lowercase();
            cur_fix = is_fix_subject(&subj);
            cur_revert = subj.starts_with("revert");
            continue;
        }
        let mut cols = line.split('\t');
        let (Some(a_s), Some(d_s), Some(f_raw)) = (cols.next(), cols.next(), cols.next()) else {
            continue;
        };
        if f_raw.is_empty() {
            continue;
        }
        // Normalize rename syntax `{a => b}` best-effort by skipping complex rename paths for co-change
        let f = f_raw.to_string();
        let add = a_s.parse::<usize>().unwrap_or(0);
        let del = d_s.parse::<usize>().unwrap_or(0);

        let entry = data.files.entry(f.clone()).or_default();
        if entry.last_ts == 0 || cur_ts > entry.last_ts {
            entry.last_ts = cur_ts;
        }
        if entry.first_ts == 0 || cur_ts < entry.first_ts {
            entry.first_ts = cur_ts;
        }
        entry.commits += 1;
        if cur_ts >= ts_30d {
            entry.commits_30d += 1;
        }
        if cur_ts >= ts_90d {
            entry.commits_90d += 1;
        }
        if cur_fix {
            entry.fix_commits += 1;
        }
        if cur_revert {
            entry.revert_commits += 1;
        }
        entry.added_lines += add;
        entry.deleted_lines += del;
        if !cur_author.is_empty() {
            *entry.author_commits.entry(cur_author.clone()).or_insert(0) += 1;
            if cur_ts >= ts_60d {
                entry.authors_60d.insert(cur_author.clone());
            }
        }
        cur_files.push(f);
    }
    flush_commit(&mut cur_files, &mut data.commit_file_sets);

    data
}

fn stem_key(path: &str) -> String {
    let fname = path.rsplit('/').next().unwrap_or(path);
    fname
        .trim_end_matches(".test.ts")
        .trim_end_matches(".test.tsx")
        .trim_end_matches(".spec.ts")
        .trim_end_matches(".spec.tsx")
        .trim_end_matches(".ts")
        .trim_end_matches(".tsx")
        .to_string()
}

/// Signal #1: Hidden temporal co-change pairs with NO static import edge between them.
pub fn compute_hidden_cochange(
    git: &GitHistoryData,
    prod_set: &HashSet<String>,
    direct_edges: &HashSet<(String, String)>,
    min_support: usize,
) -> Vec<CoChangePair> {
    let total = git.commit_file_sets.len().max(1) as f64;
    let mut file_freq: HashMap<&str, usize> = HashMap::new();
    let mut pair_freq: HashMap<(&str, &str), usize> = HashMap::new();

    for files in &git.commit_file_sets {
        let prod_in_commit: Vec<&str> = files
            .iter()
            .filter(|f| prod_set.contains(f.as_str()))
            .map(|s| s.as_str())
            .collect();
        if prod_in_commit.len() < 2 {
            continue;
        }
        for &f in &prod_in_commit {
            *file_freq.entry(f).or_insert(0) += 1;
        }
        for i in 0..prod_in_commit.len() {
            for j in (i + 1)..prod_in_commit.len() {
                let (a, b) = (prod_in_commit[i], prod_in_commit[j]);
                *pair_freq.entry((a, b)).or_insert(0) += 1;
            }
        }
    }

    let mut pairs = Vec::new();
    for ((a, b), sup) in pair_freq {
        if sup < min_support {
            continue;
        }
        // Filter out pairs that already have a static import edge in either direction
        if direct_edges.contains(&(a.to_string(), b.to_string()))
            || direct_edges.contains(&(b.to_string(), a.to_string()))
        {
            continue;
        }
        // Filter out same-stem pairs (e.g. foo.ts + foo.css / foo.test.ts)
        if stem_key(a) == stem_key(b) {
            continue;
        }
        let fa = *file_freq.get(a).unwrap_or(&1) as f64;
        let fb = *file_freq.get(b).unwrap_or(&1) as f64;
        let cond = (sup as f64 / fa).max(sup as f64 / fb);
        let lift = (sup as f64 * total) / (fa * fb);
        if cond >= 0.40 && lift >= 2.0 {
            pairs.push(CoChangePair {
                file_a: a.to_string(),
                file_b: b.to_string(),
                support: sup,
                cond_prob: cond,
                lift,
            });
        }
    }

    pairs.sort_by(|a, b| {
        b.support
            .cmp(&a.support)
            .then_with(|| b.cond_prob.partial_cmp(&a.cond_prob).unwrap())
    });
    pairs
}
