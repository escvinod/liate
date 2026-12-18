pub mod cpp_parser;
pub mod dag;
pub mod ts_parser;
pub mod version;

use serde_json::{Map, Value};
use std::collections::HashMap;

pub use cpp_parser::{CppAstParseError, parse_cpp_class_static};
pub use dag::{ValidatedDagTopology, validate_dag, validate_graph};
pub use ts_parser::{TsAstParseError, parse_ts_class_static};
pub use version::{
    CURRENT_VERSION, SemVerParts, assert_min_version, assert_min_version_against, compare_semver,
    parse_semver, satisfies_version_range,
};

fn unwrap_layer_a_collections(raw_a: &Value) -> Value {
    if let Some(name) = raw_a.as_str() {
        let mut m = Map::new();
        m.insert("name".to_string(), Value::String(name.to_string()));
        return Value::Object(m);
    }

    let mut base = raw_a
        .as_object()
        .cloned()
        .unwrap_or_default();

    if let Some(wf) = base.get("workflow").cloned() {
        let normalized_wf = if let Some(steps) = wf.get("steps").and_then(|s| s.as_array()) {
            Value::Array(steps.clone())
        } else if let Some(arr) = wf.as_array() {
            Value::Array(
                arr.iter()
                    .map(|item| {
                        if let Some(prompt) = item.as_str() {
                            let mut obj = Map::new();
                            obj.insert("type".to_string(), Value::String("agent".to_string()));
                            obj.insert("prompt".to_string(), Value::String(prompt.to_string()));
                            Value::Object(obj)
                        } else {
                            item.clone()
                        }
                    })
                    .collect(),
            )
        } else {
            wf
        };
        base.insert("workflow".to_string(), normalized_wf);
    }

    for key in ["dag", "graph"] {
        if let Some(mut container) = base.get(key).and_then(|v| v.as_object()).cloned() {
            if let Some(nodes_obj) = container.get("nodes").and_then(|n| n.as_object()).cloned() {
                let mut norm_nodes = Map::new();
                for (k, v) in nodes_obj {
                    let mapped = if let Some(prompt) = v.as_str() {
                        let mut m = Map::new();
                        m.insert("id".to_string(), Value::String(k.clone()));
                        m.insert("type".to_string(), Value::String("agent".to_string()));
                        m.insert("prompt".to_string(), Value::String(prompt.to_string()));
                        Value::Object(m)
                    } else if let Some(mut m) = v.as_object().cloned() {
                        m.insert("id".to_string(), Value::String(k.clone()));
                        Value::Object(m)
                    } else {
                        v
                    };
                    norm_nodes.insert(k, mapped);
                }
                container.insert("nodes".to_string(), Value::Object(norm_nodes));
            }
            base.insert(key.to_string(), Value::Object(container));
        }
    }

    Value::Object(base)
}

/// Normalizes L·I·A·T·E properties supporting:
/// 1. Canonical lowercase (`llm`, `integration`, `agent`, `tools`, `environment`)
/// 2. Shorthand (`L`, `I`, `A`, `T`, `E`)
/// 3. Full TitleCase (`LLM`, `Integration`, `Agent`, `Tools`, `Environment`)
pub fn normalize_module(raw_val: Value) -> Value {
    let Some(mut map) = raw_val.as_object().cloned() else {
        return raw_val;
    };

    let l = map
        .get("L")
        .or_else(|| map.get("LLM"))
        .or_else(|| map.get("llm"))
        .cloned();
    let i = map
        .get("I")
        .or_else(|| map.get("Integration"))
        .or_else(|| map.get("integration"))
        .cloned()
        .unwrap_or_else(|| Value::Object(Map::new()));
    let a_raw = map
        .get("A")
        .or_else(|| map.get("Agent"))
        .or_else(|| map.get("agent"))
        .cloned()
        .unwrap_or_else(|| Value::Object(Map::new()));
    let t = map
        .get("T")
        .or_else(|| map.get("Tools"))
        .or_else(|| map.get("tools"))
        .cloned()
        .unwrap_or_else(|| Value::Array(Vec::new()));
    let e = map
        .get("E")
        .or_else(|| map.get("Environment"))
        .or_else(|| map.get("environment"))
        .cloned()
        .unwrap_or_else(|| Value::Object(Map::new()));

    if let Some(l_val) = l {
        map.insert("L".to_string(), l_val);
    }
    map.insert("I".to_string(), i);
    map.insert("A".to_string(), unwrap_layer_a_collections(&a_raw));
    map.insert("T".to_string(), t);
    map.insert("E".to_string(), e);

    Value::Object(map)
}

fn validate_layer_l(l_val: &Value) -> Result<(), String> {
    match l_val {
        Value::String(s) => {
            if s.is_empty() {
                return Err("[L] Model definition cannot be empty".to_string());
            }
            Ok(())
        }
        Value::Object(obj) => {
            if obj.contains_key("model") {
                if !obj.get("model").is_some_and(|v| v.is_string()) {
                    return Err("[L.model] Expected string model identifier".to_string());
                }
                return Ok(());
            }
            // MultiModelMap: values must be string or { model: string }
            for (tag, entry) in obj {
                match entry {
                    Value::String(_) => {}
                    Value::Object(m) if m.get("model").is_some_and(|v| v.is_string()) => {}
                    _ => {
                        return Err(format!(
                            "[L.{tag}] MultiModelMap entries must be a model string or object with 'model'"
                        ));
                    }
                }
            }
            Ok(())
        }
        _ => Err("[L] Invalid LLM specification".to_string()),
    }
}

pub fn parse_module_value(raw_val: Value) -> Result<Value, String> {
    let mut normalized = normalize_module(raw_val);
    let obj = normalized
        .as_object_mut()
        .ok_or_else(|| "Invalid AUM Module: Expected JSON object".to_string())?;

    let l_hint = if obj.get("L").is_none() {
        " Declare 'llm' (or shorthand 'L') with an explicit '<provider>/<model>'."
    } else {
        ""
    };

    // Validate Layer [A]
    let a_obj = obj
        .get_mut("A")
        .and_then(|v| v.as_object_mut())
        .ok_or_else(|| "Invalid AUM Module: [A] Agent layer object is required".to_string())?;

    let agent_name = a_obj
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Invalid AUM Module: [A.name] Agent name is required{l_hint}"))?
        .to_string();

    if !a_obj.contains_key("version") {
        a_obj.insert("version".to_string(), Value::String("0.0.1".to_string()));
    }
    if !a_obj.contains_key("maxSteps") {
        a_obj.insert("maxSteps".to_string(), Value::Number(10.into()));
    }
    if let Some(strat) = a_obj.get("strategy").and_then(|v| v.as_str()).map(|s| s.trim().to_ascii_lowercase()) {
        if !matches!(strat.as_str(), "react" | "codeact" | "auto") {
            return Err(format!(
                "Invalid AUM Module: [A.strategy] Unsupported strategy '{strat}' (use 'react', 'codeact', or 'auto')"
            ));
        }
        a_obj.insert("strategy".to_string(), Value::String(strat));
    }

    let has_framework = a_obj.contains_key("framework") && !a_obj.get("framework").is_some_and(Value::is_null);
    let min_version = a_obj
        .get("minLiateVersion")
        .or_else(|| a_obj.get("min_liate_version"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let dag_spec = a_obj.get("dag").filter(|v| v.is_object()).cloned();
    let graph_spec = a_obj.get("graph").filter(|v| v.is_object()).cloned();

    // Validate Layer [L]
    match obj.get("L") {
        None if !has_framework => {
            return Err("Invalid AUM Module: [L] Required — declare 'llm' (or shorthand 'L') with an explicit '<provider>/<model>', or attach 'agent.framework'.".to_string());
        }
        Some(l_val) => {
            if let Err(err) = validate_layer_l(l_val) {
                return Err(format!("Invalid AUM Module: {err}"));
            }
        }
        None => {}
    }

    if let Some(min_v) = min_version {
        assert_min_version(&min_v, &format!("Agent '{agent_name}'"))?;
    }

    if let Some(d) = dag_spec {
        validate_dag(&d).map_err(|e| format!("Invalid AUM Module: [A.dag] {e}"))?;
    }

    if let Some(g) = graph_spec {
        validate_graph(&g)?;
    }

    Ok(Value::Object(obj.clone()))
}

pub fn parse_module_str(input: &str) -> Result<Value, String> {
    let trimmed = input.trim();
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        let val: Value = serde_json::from_str(input)
            .map_err(|e| format!("Failed to parse AUM module JSON: {e}"))?;
        return parse_module_value(val);
    }

    if trimmed.contains("public liate::Agent")
        || trimmed.contains("public Agent")
        || ((trimmed.contains("#include \"liate/") || trimmed.contains("#include \"liate.hpp\"")) && trimmed.contains("class "))
    {
        let raw_obj = parse_cpp_class_static(input).map_err(|e| match e {
            CppAstParseError::Syntax(s) => format!("Failed to parse agent C++ definition: {s}"),
            CppAstParseError::NoAgentClassFound => {
                "Failed to parse agent C++ definition: no class inheriting liate::Agent found".to_string()
            }
        })?;
        return parse_module_value(raw_obj);
    }

    if trimmed.contains("class ") || trimmed.contains("extends liate") || trimmed.contains("export ") {
        let raw_obj = parse_ts_class_static(input).map_err(|e| match e {
            TsAstParseError::Syntax(s) => format!("Failed to parse agent TypeScript/JavaScript definition: {s}"),
            TsAstParseError::DynamicRuntimeRequired(r) => format!("DYNAMIC_FALLBACK_REQUIRED: {r}"),
            TsAstParseError::NoAgentClassFound => "Failed to parse agent TypeScript/JavaScript definition: no class found".to_string(),
        })?;
        return parse_module_value(raw_obj);
    }

    let val: Value = serde_json::from_str(input)
        .map_err(|e| format!("Failed to parse AUM module: {e}"))?;
    parse_module_value(val)
}

pub fn resolve_environment(mut module: Value, custom_env: &HashMap<String, String>) -> Value {
    let Some(obj) = module.as_object_mut() else {
        return module;
    };
    let mut resolved = Map::new();
    if let Some(e_obj) = obj.get("E").and_then(|v| v.as_object()) {
        for (key, val) in e_obj {
            if key == "logs" && !val.is_string() {
                continue;
            }
            if let Some(s) = val.as_str() {
                if let Some(var_name) = s.strip_prefix('$') {
                    let v = custom_env.get(var_name).cloned().unwrap_or_default();
                    resolved.insert(key.clone(), Value::String(v));
                } else {
                    resolved.insert(key.clone(), Value::String(s.to_string()));
                }
            } else {
                resolved.insert(key.clone(), Value::String(val.to_string()));
            }
        }
    }
    obj.insert("E".to_string(), Value::Object(resolved));
    Value::Object(obj.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalizes_all_liate_authoring_styles() {
        let parsed = parse_module_value(json!({
            "llm": "sarvam/sarvam-m",
            "integration": { "state": { "tier": "pro" } },
            "agent": { "name": "LowerAgent", "maxSteps": 5 },
            "tools": ["builtin:math"],
            "environment": { "API_KEY": "$SARVAM_API_KEY" }
        }))
        .unwrap();

        assert_eq!(parsed["L"], "sarvam/sarvam-m");
        assert_eq!(parsed["A"]["name"], "LowerAgent");
        assert_eq!(parsed["A"]["maxSteps"], 5);
        assert_eq!(parsed["I"]["state"]["tier"], "pro");
    }

    #[test]
    fn parses_ts_oop_class_statically_with_oxc() {
        let src = r#"
          import { liate } from "@openliate/liate";
          export class DemoAgent extends liate {
            public L: string = "cloudflare/@cf/google/gemma-4-26b-a4b-it";
            A = { name: "DemoClassAgent", intent: "OOP test" };
            T = ["mcp:agentmail"];
          }
        "#;
        let mod_val = parse_module_str(src).unwrap();
        assert_eq!(mod_val["L"], "cloudflare/@cf/google/gemma-4-26b-a4b-it");
        assert_eq!(mod_val["A"]["name"], "DemoClassAgent");
        assert_eq!(mod_val["T"][0], "mcp:agentmail");
    }

    #[test]
    fn detects_dag_cycles_and_computes_waves() {
        let good = json!({
            "nodes": {
                "a": { "prompt": "step a" },
                "b": { "prompt": "step b", "dependsOn": ["a"] },
                "c": { "prompt": "step c", "dependsOn": ["a"] },
                "d": { "prompt": "step d", "dependsOn": ["b", "c"] }
            }
        });
        let topo = validate_dag(&good).unwrap();
        assert_eq!(topo.waves.len(), 3);
        assert_eq!(topo.terminals, vec!["d".to_string()]);

        let cyclic = json!({
            "nodes": {
                "a": { "dependsOn": ["b"] },
                "b": { "dependsOn": ["a"] }
            }
        });
        let err = validate_dag(&cyclic).unwrap_err();
        assert!(err.contains("Cycle detected"));
    }

    #[test]
    fn resolves_env_references() {
        let m = parse_module_value(json!({
            "L": "sarvam/sarvam-105b",
            "A": { "name": "EnvAgent" },
            "E": { "SARVAM_API_KEY": "$TEST_KEY", "STATIC": "ok" }
        }))
        .unwrap();
        let mut env = HashMap::new();
        env.insert("TEST_KEY".to_string(), "sk_test_12345".to_string());
        let resolved = resolve_environment(m, &env);
        assert_eq!(resolved["E"]["SARVAM_API_KEY"], "sk_test_12345");
        assert_eq!(resolved["E"]["STATIC"], "ok");
    }
}
