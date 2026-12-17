use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub const GRAPH_END: &str = "__end__";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ValidatedDagTopology {
    pub order: Vec<String>,
    pub waves: Vec<Vec<String>>,
    pub parents: HashMap<String, Vec<String>>,
    pub children: HashMap<String, Vec<String>>,
    pub terminals: Vec<String>,
}

pub fn validate_dag(spec: &Value) -> Result<ValidatedDagTopology, String> {
    let nodes_map = spec
        .get("nodes")
        .and_then(|v| v.as_object())
        .filter(|m| !m.is_empty())
        .ok_or_else(|| "[Liate DAG Error]: DAG must define at least one node in 'nodes'.".to_string())?;

    let node_ids: Vec<String> = nodes_map.keys().cloned().collect();
    let node_set: HashSet<String> = node_ids.iter().cloned().collect();

    let mut parents: HashMap<String, Vec<String>> = HashMap::new();
    let mut children: HashMap<String, Vec<String>> = HashMap::new();
    let mut in_degree: HashMap<String, usize> = HashMap::new();

    for id in &node_ids {
        parents.insert(id.clone(), Vec::new());
        children.insert(id.clone(), Vec::new());
        in_degree.insert(id.clone(), 0);
    }

    let mut add_dep = |from: &str, to: &str| -> Result<(), String> {
        if !node_set.contains(from) {
            return Err(format!(
                "[Liate DAG Error]: Node '{to}' references missing dependency '{from}'."
            ));
        }
        if !node_set.contains(to) {
            return Err(format!(
                "[Liate DAG Error]: Edge targets missing node '{to}'."
            ));
        }
        if from == to {
            return Err(format!(
                "[Liate DAG Error]: Self-loop detected on node '{to}'. Use Graph for cyclic loops."
            ));
        }
        let parent_list = parents.get_mut(to).unwrap();
        if !parent_list.iter().any(|p| p == from) {
            parent_list.push(from.to_string());
            children.get_mut(from).unwrap().push(to.to_string());
            *in_degree.get_mut(to).unwrap() += 1;
        }
        Ok(())
    };

    for id in &node_ids {
        if let Some(deps) = nodes_map.get(id).and_then(|v| v.get("dependsOn")).and_then(|d| d.as_array()) {
            let mut seen_deps = HashSet::new();
            for dep in deps {
                let d_str = dep
                    .as_str()
                    .map(|s| s.trim().to_string())
                    .unwrap_or_else(|| dep.to_string());
                if !d_str.is_empty() && seen_deps.insert(d_str.clone()) {
                    add_dep(&d_str, id)?;
                }
            }
        }
    }

    if let Some(edges) = spec.get("edges").and_then(|v| v.as_array()) {
        for edge in edges {
            let from = edge.get("from").and_then(|v| v.as_str()).unwrap_or("");
            let to = edge.get("to").and_then(|v| v.as_str()).unwrap_or("");
            add_dep(from, to)?;
        }
    }

    let mut frontier: Vec<String> = node_ids
        .iter()
        .filter(|id| *in_degree.get(*id).unwrap_or(&0) == 0)
        .cloned()
        .collect();
    let mut waves: Vec<Vec<String>> = Vec::new();
    let mut order: Vec<String> = Vec::new();

    while !frontier.is_empty() {
        waves.push(frontier.clone());
        let mut next_frontier = Vec::new();
        for u in &frontier {
            order.push(u.clone());
            if let Some(kids) = children.get(u) {
                for v in kids {
                    let deg = in_degree.get_mut(v).unwrap();
                    *deg -= 1;
                    if *deg == 0 {
                        next_frontier.push(v.clone());
                    }
                }
            }
        }
        frontier = next_frontier;
    }

    if order.len() != node_ids.len() {
        let order_set: HashSet<&String> = order.iter().collect();
        let cycle_nodes: Vec<String> = node_ids
            .iter()
            .filter(|id| !order_set.contains(id))
            .cloned()
            .collect();
        return Err(format!(
            "[Liate DAG Error]: Cycle detected involving node(s): {}. Use Graph for cyclic flows.",
            cycle_nodes.join(", ")
        ));
    }

    let terminals: Vec<String> = node_ids
        .iter()
        .filter(|id| children.get(*id).is_none_or(|c| c.is_empty()))
        .cloned()
        .collect();

    Ok(ValidatedDagTopology {
        order,
        waves,
        parents,
        children,
        terminals,
    })
}

pub fn validate_graph(spec: &Value) -> Result<(), String> {
    let nodes = spec
        .get("nodes")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "Invalid AUM Module: [A.graph.nodes] Graph must define 'nodes'.".to_string())?;

    let entry = spec.get("entry").and_then(|v| v.as_str()).unwrap_or("");
    if entry.is_empty() || !nodes.contains_key(entry) {
        let shown = if entry.is_empty() { "(none)" } else { entry };
        return Err(format!(
            "Invalid AUM Module: [A.graph.entry] Entry node '{shown}' must exist in A.graph.nodes."
        ));
    }

    if let Some(edges) = spec.get("edges").and_then(|v| v.as_array()) {
        for edge in edges {
            let from = edge.get("from").and_then(|v| v.as_str()).unwrap_or("");
            if !nodes.contains_key(from) {
                return Err(format!(
                    "Invalid AUM Module: [A.graph.edges] Source node '{from}' does not exist."
                ));
            }
            if let Some(to) = edge.get("to").and_then(|v| v.as_str())
                && to != GRAPH_END
                && !nodes.contains_key(to)
            {
                return Err(format!(
                    "Invalid AUM Module: [A.graph.edges] Target node '{to}' does not exist."
                ));
            }
            if let Some(def) = edge.get("defaultTarget").and_then(|v| v.as_str())
                && def != GRAPH_END
                && !nodes.contains_key(def)
            {
                return Err(format!(
                    "Invalid AUM Module: [A.graph.edges] Default target '{def}' does not exist."
                ));
            }
            if let Some(routes) = edge.get("routes").and_then(|v| v.as_object()) {
                for (k, target) in routes {
                    let t_str = target.as_str().unwrap_or("");
                    if t_str != GRAPH_END && !nodes.contains_key(t_str) {
                        return Err(format!(
                            "Invalid AUM Module: [A.graph.edges] Route '{k}' -> '{t_str}' does not exist."
                        ));
                    }
                }
            }
        }
    }

    Ok(())
}
