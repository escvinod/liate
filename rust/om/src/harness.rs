use liate_aum::{parse_module_value, resolve_environment};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedRunPlan {
    pub module: Value,
    pub agent_name: String,
    pub agent_version: String,
    pub model: Option<String>,
    pub max_steps: u32,
    pub resolved_env: HashMap<String, String>,
    pub secret_values: Vec<String>,
}

pub fn resolve_model_tag(l_val: &Value, tag: Option<&str>) -> Result<Option<String>, String> {
    if l_val.is_null() {
        return Ok(None);
    }
    if let Some(s) = l_val.as_str() {
        return Ok(Some(s.to_string()));
    }
    let Some(obj) = l_val.as_object() else {
        return Err("[Liate OM Error]: Invalid Layer [L] specification.".to_string());
    };

    if let Some(model) = obj.get("model").and_then(|v| v.as_str()) {
        let full = match obj.get("provider").and_then(|v| v.as_str()) {
            Some(p) if !p.is_empty() && !model.contains('/') => format!("{p}/{model}"),
            _ => model.to_string(),
        };
        return Ok(Some(full));
    }

    // MultiModelMap
    let selected = tag
        .and_then(|t| obj.get(t))
        .or_else(|| obj.get("default"))
        .or_else(|| obj.values().next())
        .ok_or_else(|| "[Liate Error]: MultiModelMap has no model entries in Layer [L].".to_string())?;

    resolve_model_tag(selected, None)
}

/// Validates and prepares an execution plan from any raw AUM spec via `liate-aum`,
/// resolving environment variables, model tags, step bounds, and secret redaction list.
pub fn prepare_run_plan(
    raw_spec: Value,
    env_vars: &HashMap<String, String>,
    model_tag: Option<&str>,
) -> Result<PreparedRunPlan, String> {
    let parsed = parse_module_value(raw_spec)?;
    let resolved_module = resolve_environment(parsed, env_vars);

    let a_obj = resolved_module
        .get("A")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "[Liate OM Error]: Missing normalized Layer [A]".to_string())?;

    let agent_name = a_obj
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "[Liate OM Error]: Missing required [A.name] agent identifier.".to_string())?
        .to_string();
    let agent_version = a_obj
        .get("version")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "[Liate OM Error]: Missing normalized [A.version].".to_string())?
        .to_string();
    let max_steps = a_obj
        .get("maxSteps")
        .and_then(|v| v.as_u64())
        .map(|n| n.clamp(1, 100) as u32)
        .unwrap_or(10);

    let model = match resolved_module.get("L") {
        Some(l_val) => resolve_model_tag(l_val, model_tag)?,
        None => None,
    };

    let mut resolved_env = HashMap::new();
    let mut secret_values = Vec::new();
    if let Some(e_obj) = resolved_module.get("E").and_then(|v| v.as_object()) {
        for (k, v) in e_obj {
            if let Some(s) = v.as_str() {
                resolved_env.insert(k.clone(), s.to_string());
                if s.len() >= 6 {
                    secret_values.push(s.to_string());
                }
            }
        }
    }

    Ok(PreparedRunPlan {
        module: resolved_module,
        agent_name,
        agent_version,
        model,
        max_steps,
        resolved_env,
        secret_values,
    })
}
