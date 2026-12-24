use std::collections::{HashMap, HashSet, VecDeque};

pub fn tarjan_scc(n: usize, adj: &[Vec<usize>]) -> (Vec<Vec<usize>>, Vec<usize>) {
    struct State<'a> {
        adj: &'a [Vec<usize>],
        index: usize,
        indices: Vec<Option<usize>>,
        lowlink: Vec<usize>,
        on_stack: Vec<bool>,
        stack: Vec<usize>,
        sccs: Vec<Vec<usize>>,
        node_to_scc: Vec<usize>,
    }

    fn strongconnect(v: usize, st: &mut State<'_>) {
        st.indices[v] = Some(st.index);
        st.lowlink[v] = st.index;
        st.index += 1;
        st.stack.push(v);
        st.on_stack[v] = true;

        for &w in &st.adj[v] {
            if st.indices[w].is_none() {
                strongconnect(w, st);
                if st.lowlink[w] < st.lowlink[v] {
                    st.lowlink[v] = st.lowlink[w];
                }
            } else if st.on_stack[w] {
                let idx_w = st.indices[w].unwrap();
                if idx_w < st.lowlink[v] {
                    st.lowlink[v] = idx_w;
                }
            }
        }

        if st.lowlink[v] == st.indices[v].unwrap() {
            let scc_id = st.sccs.len();
            let mut comp = Vec::new();
            loop {
                let w = st.stack.pop().unwrap();
                st.on_stack[w] = false;
                st.node_to_scc[w] = scc_id;
                comp.push(w);
                if w == v {
                    break;
                }
            }
            st.sccs.push(comp);
        }
    }

    let mut st = State {
        adj,
        index: 0,
        indices: vec![None; n],
        lowlink: vec![0; n],
        on_stack: vec![false; n],
        stack: Vec::new(),
        sccs: Vec::new(),
        node_to_scc: vec![0; n],
    };

    for v in 0..n {
        if st.indices[v].is_none() {
            strongconnect(v, &mut st);
        }
    }

    (st.sccs, st.node_to_scc)
}

pub fn condensation_dag_stats(
    sccs: &[Vec<usize>],
    node_to_scc: &[usize],
    adj: &[Vec<usize>],
) -> (usize, usize) {
    let m = sccs.len();
    let mut dag_adj: Vec<Vec<usize>> = vec![Vec::new(); m];
    let mut indeg = vec![0usize; m];
    let mut seen: HashSet<(usize, usize)> = HashSet::new();

    for (u, nbrs) in adj.iter().enumerate() {
        let su = node_to_scc[u];
        for &v in nbrs {
            let sv = node_to_scc[v];
            if su != sv && seen.insert((su, sv)) {
                dag_adj[su].push(sv);
                indeg[sv] += 1;
            }
        }
    }

    let mut q = VecDeque::new();
    let mut dist = vec![0usize; m];
    for i in 0..m {
        if indeg[i] == 0 {
            q.push_back(i);
        }
    }
    let mut max_depth = 0usize;
    while let Some(u) = q.pop_front() {
        for &v in &dag_adj[u] {
            if dist[u] + 1 > dist[v] {
                dist[v] = dist[u] + 1;
                if dist[v] > max_depth {
                    max_depth = dist[v];
                }
            }
            indeg[v] -= 1;
            if indeg[v] == 0 {
                q.push_back(v);
            }
        }
    }
    (max_depth, seen.len())
}

pub fn brandes_betweenness(n: usize, adj: &[Vec<usize>]) -> Vec<f64> {
    let mut cb = vec![0.0f64; n];
    if n < 3 {
        return cb;
    }

    let mut stack: Vec<usize> = Vec::with_capacity(n);
    let mut pred: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut sigma = vec![0.0f64; n];
    let mut dist = vec![-1i32; n];
    let mut delta = vec![0.0f64; n];
    let mut queue = VecDeque::with_capacity(n);

    for s in 0..n {
        stack.clear();
        for p in &mut pred {
            p.clear();
        }
        sigma.fill(0.0);
        dist.fill(-1);
        delta.fill(0.0);

        sigma[s] = 1.0;
        dist[s] = 0;
        queue.push_back(s);

        while let Some(v) = queue.pop_front() {
            stack.push(v);
            let dv = dist[v];
            for &w in &adj[v] {
                if dist[w] < 0 {
                    queue.push_back(w);
                    dist[w] = dv + 1;
                }
                if dist[w] == dv + 1 {
                    sigma[w] += sigma[v];
                    pred[w].push(v);
                }
            }
        }

        while let Some(w) = stack.pop() {
            let sw = sigma[w];
            if sw > 0.0 {
                for &v in &pred[w] {
                    delta[v] += (sigma[v] / sw) * (1.0 + delta[w]);
                }
            }
            if w != s {
                cb[w] += delta[w];
            }
        }
    }

    let norm = ((n - 1) * (n - 2)) as f64;
    for v in &mut cb {
        *v /= norm;
    }
    cb
}

pub fn reachability_and_propagation(
    n: usize,
    adj: &[Vec<usize>],
    locs: &[usize],
) -> (Vec<usize>, Vec<usize>, f64) {
    let mut reach_count = vec![0usize; n];
    let mut reach_loc = vec![0usize; n];
    if n == 0 {
        return (reach_count, reach_loc, 0.0);
    }

    let mut visited = vec![0u32; n];
    let mut stamp = 0u32;
    let mut queue = VecDeque::with_capacity(n);
    let mut sum_reach = 0usize;

    for s in 0..n {
        stamp += 1;
        visited[s] = stamp;
        queue.push_back(s);
        let mut cnt = 0usize;
        let mut loc_sum = 0usize;
        while let Some(u) = queue.pop_front() {
            cnt += 1;
            loc_sum += locs[u];
            for &v in &adj[u] {
                if visited[v] != stamp {
                    visited[v] = stamp;
                    queue.push_back(v);
                }
            }
        }
        reach_count[s] = cnt - 1;
        reach_loc[s] = loc_sum - locs[s];
        sum_reach += cnt;
    }

    let prop_cost = (sum_reach as f64) / ((n as f64) * (n as f64));
    (reach_count, reach_loc, prop_cost)
}

pub fn louvain_communities(n: usize, adj: &[Vec<usize>]) -> (Vec<usize>, f64) {
    let mut uadj: Vec<HashMap<usize, f64>> = vec![HashMap::new(); n];
    let mut deg = vec![0.0f64; n];
    let mut two_m = 0.0f64;

    for (u, nbrs) in adj.iter().enumerate() {
        for &v in nbrs {
            if u == v {
                continue;
            }
            *uadj[u].entry(v).or_insert(0.0) += 1.0;
            *uadj[v].entry(u).or_insert(0.0) += 1.0;
            deg[u] += 1.0;
            deg[v] += 1.0;
            two_m += 2.0;
        }
    }

    let mut comm: Vec<usize> = (0..n).collect();
    if two_m == 0.0 {
        return (comm, 0.0);
    }

    let mut tot_deg: Vec<f64> = deg.clone();
    let mut nbr_weights: HashMap<usize, f64> = HashMap::new();

    for _iter in 0..30 {
        let mut moved = false;
        for u in 0..n {
            let ku = deg[u];
            if ku == 0.0 {
                continue;
            }
            let cur_c = comm[u];
            nbr_weights.clear();
            for (&v, &w) in &uadj[u] {
                *nbr_weights.entry(comm[v]).or_insert(0.0) += w;
            }

            tot_deg[cur_c] -= ku;
            let k_u_in_cur = *nbr_weights.get(&cur_c).unwrap_or(&0.0);
            let mut best_c = cur_c;
            let mut best_gain = k_u_in_cur - (tot_deg[cur_c] * ku) / two_m;

            for (&c, &w_uc) in &nbr_weights {
                if c == cur_c {
                    continue;
                }
                let gain = w_uc - (tot_deg[c] * ku) / two_m;
                if gain > best_gain + 1e-12 {
                    best_gain = gain;
                    best_c = c;
                }
            }

            comm[u] = best_c;
            tot_deg[best_c] += ku;
            if best_c != cur_c {
                moved = true;
            }
        }
        if !moved {
            break;
        }
    }

    let mut remap: HashMap<usize, usize> = HashMap::new();
    for c in &mut comm {
        let next_id = remap.len();
        let id = *remap.entry(*c).or_insert(next_id);
        *c = id;
    }

    let mut q = 0.0f64;
    let mut sum_in: HashMap<usize, f64> = HashMap::new();
    let mut sum_tot: HashMap<usize, f64> = HashMap::new();
    for u in 0..n {
        let cu = comm[u];
        *sum_tot.entry(cu).or_insert(0.0) += deg[u];
        for (&v, &w) in &uadj[u] {
            if comm[v] == cu {
                *sum_in.entry(cu).or_insert(0.0) += w;
            }
        }
    }
    for (c, &tot) in &sum_tot {
        let inside = *sum_in.get(c).unwrap_or(&0.0);
        q += (inside / two_m) - (tot / two_m).powi(2);
    }

    (comm, q)
}

pub fn normalized_mutual_info(folders: &[String], comms: &[usize]) -> f64 {
    let n = folders.len() as f64;
    if n <= 1.0 {
        return 0.0;
    }
    let mut f_counts: HashMap<&str, usize> = HashMap::new();
    let mut c_counts: HashMap<usize, usize> = HashMap::new();
    let mut joint: HashMap<(&str, usize), usize> = HashMap::new();
    for (f, &c) in folders.iter().zip(comms.iter()) {
        *f_counts.entry(f.as_str()).or_insert(0) += 1;
        *c_counts.entry(c).or_insert(0) += 1;
        *joint.entry((f.as_str(), c)).or_insert(0) += 1;
    }
    let h_f: f64 = f_counts
        .values()
        .map(|&v| {
            let p = v as f64 / n;
            -p * p.ln()
        })
        .sum();
    let h_c: f64 = c_counts
        .values()
        .map(|&v| {
            let p = v as f64 / n;
            -p * p.ln()
        })
        .sum();
    let mut mi = 0.0f64;
    for (&(f, c), &v) in &joint {
        let p_fc = v as f64 / n;
        let p_f = f_counts[f] as f64 / n;
        let p_c = c_counts[&c] as f64 / n;
        mi += p_fc * (p_fc / (p_f * p_c)).ln();
    }
    if h_f + h_c <= 0.0 {
        0.0
    } else {
        (2.0 * mi) / (h_f + h_c)
    }
}

pub fn gini(vals: &[usize]) -> f64 {
    if vals.is_empty() {
        return 0.0;
    }
    let mut sorted: Vec<f64> = vals.iter().map(|&v| v as f64).collect();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let sum: f64 = sorted.iter().sum();
    if sum == 0.0 {
        return 0.0;
    }
    let n = sorted.len() as f64;
    let weighted: f64 = sorted
        .iter()
        .enumerate()
        .map(|(i, &x)| ((i + 1) as f64) * x)
        .sum();
    (2.0 * weighted) / (n * sum) - (n + 1.0) / n
}

fn average_ranks(xs: &[f64]) -> Vec<f64> {
    let n = xs.len();
    let mut idx: Vec<usize> = (0..n).collect();
    idx.sort_by(|&a, &b| xs[a].partial_cmp(&xs[b]).unwrap_or(std::cmp::Ordering::Equal));
    let mut ranks = vec![0.0f64; n];
    let mut i = 0;
    while i < n {
        let mut j = i + 1;
        while j < n && (xs[idx[j]] - xs[idx[i]]).abs() < 1e-12 {
            j += 1;
        }
        let avg_rank = ((i + 1) + j) as f64 / 2.0;
        for k in i..j {
            ranks[idx[k]] = avg_rank;
        }
        i = j;
    }
    ranks
}

pub fn spearman(x: &[f64], y: &[f64]) -> f64 {
    let n = x.len();
    if n < 3 || n != y.len() {
        return 0.0;
    }
    let rx = average_ranks(x);
    let ry = average_ranks(y);
    let mx: f64 = rx.iter().sum::<f64>() / n as f64;
    let my: f64 = ry.iter().sum::<f64>() / n as f64;
    let mut num = 0.0;
    let mut dx2 = 0.0;
    let mut dy2 = 0.0;
    for i in 0..n {
        let a = rx[i] - mx;
        let b = ry[i] - my;
        num += a * b;
        dx2 += a * a;
        dy2 += b * b;
    }
    if dx2 <= 0.0 || dy2 <= 0.0 {
        0.0
    } else {
        num / (dx2 * dy2).sqrt()
    }
}

pub fn lift_ratio(feature: &[f64], target: &[f64]) -> f64 {
    let n = feature.len();
    if n == 0 {
        return 0.0;
    }
    let overall: f64 = target.iter().sum::<f64>() / n as f64;
    if overall <= 0.0 {
        return 0.0;
    }
    let is_binary = feature.iter().all(|&v| v == 0.0 || v == 1.0);
    if is_binary {
        let mut pos_sum = 0.0;
        let mut pos_cnt = 0usize;
        for i in 0..n {
            if feature[i] > 0.0 {
                pos_sum += target[i];
                pos_cnt += 1;
            }
        }
        if pos_cnt == 0 {
            return 0.0;
        }
        return (pos_sum / pos_cnt as f64) / overall;
    }
    let mut idx: Vec<usize> = (0..n).collect();
    idx.sort_by(|&a, &b| feature[b].partial_cmp(&feature[a]).unwrap_or(std::cmp::Ordering::Equal));
    let k = (n / 10).max(1);
    let top_mean: f64 = idx[..k].iter().map(|&i| target[i]).sum::<f64>() / k as f64;
    top_mean / overall
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_tarjan_scc_and_betweenness() {
        // 0 -> 1 -> 2 -> 1 (cycle {1,2}), 2 -> 3
        let adj = vec![vec![1], vec![2], vec![1, 3], vec![]];
        let (sccs, _) = tarjan_scc(4, &adj);
        let nontrivial: Vec<_> = sccs.iter().filter(|c| c.len() > 1).collect();
        assert_eq!(nontrivial.len(), 1);
        assert_eq!(nontrivial[0].len(), 2);
        let btwn = brandes_betweenness(4, &adj);
        assert!(btwn[1] > 0.0 && btwn[2] > 0.0);
        assert_eq!(btwn[0], 0.0);
    }
}
