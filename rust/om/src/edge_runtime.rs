use crate::checkpoint::{CheckpointSnapshot, CheckpointStatus, ToolCallRecord};
use crate::edge_vm::{EdgeHostBridge, EdgeToolFuture, EdgeVmSession};
use crate::harness::prepare_run_plan;
use crate::redact::redact_value;
use crate::structured::extract_json_payload;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::pin::Pin;

pub type EdgeAsyncFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T, String>> + 'a>>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeLlmToolCall {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, Default)]
pub struct EdgeLlmResponse {
    pub text: String,
    pub model: String,
    pub tool_calls: Vec<EdgeLlmToolCall>,
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeStepResult {
    pub tool_call_id: String,
    pub tool_name: String,
    pub result: String,
    pub is_error: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeStepRecord {
    pub step: u32,
    pub thought: String,
    pub tool_calls: Vec<EdgeLlmToolCall>,
    pub tool_results: Vec<EdgeStepResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeRunOptions {
    pub model_tag: Option<String>,
    pub strategy: Option<String>,
    pub api_key: Option<String>,
    pub base_url: Option<String>,
    pub max_steps: Option<u32>,
    pub extract_structured_json: bool,
    pub require_approval_all: bool,
    pub require_approval_tools: Vec<String>,
    pub now_iso: String,
}

impl Default for EdgeRunOptions {
    fn default() -> Self {
        Self {
            model_tag: None,
            strategy: None,
            api_key: None,
            base_url: None,
            max_steps: None,
            extract_structured_json: false,
            require_approval_all: false,
            require_approval_tools: Vec::new(),
            now_iso: "2026-12-18T00:00:00Z".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeRunResult {
    pub ok: bool,
    pub text: String,
    pub structured_data: Option<Value>,
    pub agent_name: String,
    pub model: String,
    pub strategy: String,
    pub paused: bool,
    pub checkpoint: Option<CheckpointSnapshot>,
    pub steps: Vec<EdgeStepRecord>,
    pub steps_count: usize,
    pub total_prompt_tokens: u64,
    pub total_completion_tokens: u64,
}

#[derive(Debug, Clone)]
pub struct ResolvedProviderHttp {
    pub provider: String,
    pub model: String,
    pub url: String,
    pub headers: HashMap<String, String>,
}

fn clean_url(raw: &str) -> String {
    raw.trim().trim_end_matches('/').to_string()
}

fn ensure_v1(raw: &str) -> String {
    let c = clean_url(raw);
    if c.ends_with("/v1") { c } else { format!("{c}/v1") }
}

fn lookup_env_first(env: &HashMap<String, String>, keys: &[&str]) -> String {
    for k in keys {
        if let Some(v) = env.get(*k) {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    String::new()
}

pub fn resolve_edge_provider(
    model_spec: &str,
    env: &HashMap<String, String>,
    api_key_override: Option<&str>,
    base_url_override: Option<&str>,
) -> Result<ResolvedProviderHttp, String> {
    let trimmed = model_spec.trim();
    if trimmed.is_empty() {
        return Err("Missing Layer [L] model identifier".into());
    }
    let (provider_raw, model_name) = match trimmed.split_once('/') {
        Some((p, m)) if !p.is_empty() && !m.is_empty() => (p.to_ascii_lowercase(), m.to_string()),
        _ => {
            let lower = trimmed.to_ascii_lowercase();
            let inferred = if lower.starts_with("sarvam") {
                "sarvam"
            } else if lower.starts_with("@cf/") || lower.starts_with("@hf/") {
                "cloudflare"
            } else if lower.starts_with("gemini") {
                "gemini"
            } else {
                "openai"
            };
            (inferred.to_string(), trimmed.to_string())
        }
    };

    let mut headers = HashMap::new();
    headers.insert("Content-Type".into(), "application/json".into());

    let explicit_key = api_key_override.map(str::trim).filter(|s| !s.is_empty());
    let (base_url, api_key) = match provider_raw.as_str() {
        "sarvam" => {
            let key = explicit_key
                .map(ToString::to_string)
                .unwrap_or_else(|| lookup_env_first(env, &["SARVAM_API_KEY"]));
            if !key.is_empty() {
                headers.insert("api-subscription-key".into(), key.clone());
            }
            let base = env
                .get("SARVAM_BASE_URL")
                .map(|s| clean_url(s))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "https://api.sarvam.ai/v2".into());
            (base, key)
        }
        "openrouter" => {
            let key = explicit_key
                .map(ToString::to_string)
                .unwrap_or_else(|| lookup_env_first(env, &["OPENROUTER_API_KEY"]));
            headers.insert("HTTP-Referer".into(), "https://liate.dev".into());
            headers.insert("X-Title".into(), "Liate Edge".into());
            let base = env
                .get("OPENROUTER_BASE_URL")
                .map(|s| ensure_v1(s))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "https://openrouter.ai/api/v1".into());
            (base, key)
        }
        "groq" => {
            let key = explicit_key
                .map(ToString::to_string)
                .unwrap_or_else(|| lookup_env_first(env, &["GROQ_API_KEY"]));
            (
                env.get("GROQ_BASE_URL")
                    .map(|s| ensure_v1(s))
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "https://api.groq.com/openai/v1".into()),
                key,
            )
        }
        "neon" => {
            let key = explicit_key
                .map(ToString::to_string)
                .unwrap_or_else(|| lookup_env_first(env, &["NEON_AI_GATEWAY_TOKEN", "NEON_API_KEY"]));
            (
                env.get("NEON_AI_GATEWAY_BASE_URL")
                    .map(|s| ensure_v1(s))
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "https://api.ai.neon.tech/v1".into()),
                key,
            )
        }
        "vercel" => {
            let key = explicit_key
                .map(ToString::to_string)
                .unwrap_or_else(|| lookup_env_first(env, &["AI_GATEWAY_API_KEY", "VERCEL_AI_GATEWAY_API_KEY"]));
            (
                env.get("VERCEL_AI_GATEWAY_BASE_URL")
                    .or_else(|| env.get("AI_GATEWAY_BASE_URL"))
                    .map(|s| ensure_v1(s))
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "https://ai-gateway.vercel.sh/v1".into()),
                key,
            )
        }
        "cloudflare" => {
            let key = explicit_key
                .map(ToString::to_string)
                .unwrap_or_else(|| lookup_env_first(env, &["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_API_KEY", "CF_AIG_TOKEN"]));
            let base = if let Some(b) = env.get("CLOUDFLARE_BASE_URL").filter(|s| !s.trim().is_empty()) {
                clean_url(b)
            } else {
                let acct = lookup_env_first(env, &["CLOUDFLARE_ACCOUNT_ID"]);
                let gw = lookup_env_first(env, &["CLOUDFLARE_AI_GATEWAY_ID"]);
                if !acct.is_empty() && !gw.is_empty() {
                    format!("https://gateway.ai.cloudflare.com/v1/{acct}/{gw}/compat")
                } else if !acct.is_empty() {
                    format!("https://api.cloudflare.com/client/v4/accounts/{acct}/ai/v1")
                } else {
                    String::new()
                }
            };
            (base, key)
        }
        "gemini" | "google" => {
            let key = explicit_key
                .map(ToString::to_string)
                .unwrap_or_else(|| lookup_env_first(env, &["GEMINI_API_KEY", "GOOGLE_API_KEY"]));
            ("https://generativelanguage.googleapis.com/v1beta/openai".into(), key)
        }
        _ => {
            let key = explicit_key
                .map(ToString::to_string)
                .unwrap_or_else(|| lookup_env_first(env, &["OPENAI_API_KEY"]));
            (
                env.get("OPENAI_BASE_URL")
                    .map(|s| ensure_v1(s))
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "https://api.openai.com/v1".into()),
                key,
            )
        }
    };

    let final_base = base_url_override
        .map(clean_url)
        .filter(|s| !s.is_empty())
        .unwrap_or(base_url);

    if !api_key.is_empty() {
        headers.insert("Authorization".into(), format!("Bearer {api_key}"));
    }

    let url = if final_base.is_empty() {
        String::new()
    } else if final_base.ends_with("/chat/completions") {
        final_base
    } else {
        format!("{final_base}/chat/completions")
    };

    Ok(ResolvedProviderHttp {
        provider: provider_raw,
        model: model_name,
        url,
        headers,
    })
}

pub fn evaluate_math_expr(expr: &str) -> Result<f64, String> {
    let mut tokens = Vec::new();
    let chars: Vec<char> = expr.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
        if ch.is_ascii_digit() || ch == '.' {
            let start = i;
            while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
                i += 1;
            }
            tokens.push(chars[start..i].iter().collect::<String>());
            continue;
        }
        if "+-*/%^()".contains(ch) {
            tokens.push(ch.to_string());
            i += 1;
            continue;
        }
        return Err(format!("Invalid character '{ch}' in math expression"));
    }
    struct MathP {
        t: Vec<String>,
        pos: usize,
    }
    impl MathP {
        fn peek(&self) -> Option<&str> {
            self.t.get(self.pos).map(String::as_str)
        }
        fn next(&mut self) -> Option<String> {
            if self.pos < self.t.len() {
                let v = self.t[self.pos].clone();
                self.pos += 1;
                Some(v)
            } else {
                None
            }
        }
        fn expr(&mut self) -> Result<f64, String> {
            let mut acc = self.term()?;
            while matches!(self.peek(), Some("+" | "-")) {
                let op = self.next().unwrap();
                let r = self.term()?;
                acc = if op == "+" { acc + r } else { acc - r };
            }
            Ok(acc)
        }
        fn term(&mut self) -> Result<f64, String> {
            let mut acc = self.power()?;
            while matches!(self.peek(), Some("*" | "/" | "%")) {
                let op = self.next().unwrap();
                let r = self.power()?;
                match op.as_str() {
                    "*" => acc *= r,
                    "/" => {
                        if r == 0.0 {
                            return Err("Division by zero".into());
                        }
                        acc /= r;
                    }
                    _ => {
                        if r == 0.0 {
                            return Err("Modulo by zero".into());
                        }
                        acc %= r;
                    }
                }
            }
            Ok(acc)
        }
        fn power(&mut self) -> Result<f64, String> {
            let base = self.factor()?;
            if self.peek() == Some("^") {
                self.next();
                return Ok(base.powf(self.power()?));
            }
            Ok(base)
        }
        fn factor(&mut self) -> Result<f64, String> {
            match self.peek() {
                Some("-") => {
                    self.next();
                    Ok(-self.factor()?)
                }
                Some("+") => {
                    self.next();
                    self.factor()
                }
                Some("(") => {
                    self.next();
                    let v = self.expr()?;
                    if self.next().as_deref() != Some(")") {
                        return Err("Unmatched parenthesis".into());
                    }
                    Ok(v)
                }
                Some(_) => {
                    let tok = self.next().unwrap();
                    tok.parse::<f64>().map_err(|_| format!("Invalid number '{tok}'"))
                }
                None => Err("Unexpected end of math expression".into()),
            }
        }
    }
    let mut p = MathP { t: tokens, pos: 0 };
    let val = p.expr()?;
    if p.pos != p.t.len() {
        return Err(format!("Unexpected trailing token '{}'", p.t[p.pos]));
    }
    Ok(val)
}

#[derive(Debug, Clone)]
pub struct EdgeApiTool {
    pub name: String,
    pub description: String,
    pub method: String,
    pub url: String,
    pub headers: HashMap<String, String>,
    pub parameters: Value,
}

#[derive(Debug, Clone, Default)]
pub struct EdgeToolRegistry {
    pub builtins: Vec<String>,
    pub api_tools: HashMap<String, EdgeApiTool>,
}

impl EdgeToolRegistry {
    pub fn from_layer_t(t_val: &Value) -> Self {
        let mut reg = Self::default();
        let mut add_builtin = |spec: &str| {
            let clean = spec.trim().strip_prefix("builtin:").unwrap_or(spec.trim()).to_ascii_lowercase();
            match clean.as_str() {
                "*" | "all" => {
                    for name in ["math", "datetime"] {
                        if !reg.builtins.contains(&name.to_string()) {
                            reg.builtins.push(name.to_string());
                        }
                    }
                }
                "math" | "datetime" => {
                    if !reg.builtins.contains(&clean) {
                        reg.builtins.push(clean);
                    }
                }
                _ => {}
            }
        };

        if let Some(arr) = t_val.as_array() {
            for item in arr {
                if let Some(s) = item.as_str() {
                    add_builtin(s);
                } else if let Some(obj) = item.as_object() {
                    if let Some(api) = parse_api_tool_obj(None, obj) {
                        reg.api_tools.insert(api.name.clone(), api);
                    }
                }
            }
        } else if let Some(obj) = t_val.as_object() {
            if let Some(arr) = obj.get("builtin").and_then(|v| v.as_array()) {
                for b in arr {
                    if let Some(s) = b.as_str() {
                        add_builtin(s);
                    }
                }
            }
            for (k, v) in obj {
                if k == "builtin" {
                    continue;
                }
                if let Some(tool_obj) = v.as_object() {
                    if let Some(api) = parse_api_tool_obj(Some(k), tool_obj) {
                        reg.api_tools.insert(api.name.clone(), api);
                    }
                }
            }
        }
        reg
    }

    pub fn tool_specs(&self) -> Vec<(String, String, Value)> {
        let mut out = Vec::new();
        for b in &self.builtins {
            if b == "math" {
                out.push((
                    "math".into(),
                    "Evaluate mathematical expressions accurately.".into(),
                    json!({
                        "type": "object",
                        "properties": { "expression": { "type": "string", "description": "Arithmetic expression" } },
                        "required": ["expression"]
                    }),
                ));
            } else if b == "datetime" {
                out.push((
                    "datetime".into(),
                    "Return current UTC ISO-8601 timestamp.".into(),
                    json!({ "type": "object", "properties": {} }),
                ));
            }
        }
        for api in self.api_tools.values() {
            out.push((api.name.clone(), api.description.clone(), api.parameters.clone()));
        }
        out
    }

    pub fn openai_tools(&self) -> Value {
        Value::Array(
            self.tool_specs()
                .into_iter()
                .map(|(name, description, parameters)| {
                    json!({
                        "type": "function",
                        "function": { "name": name, "description": description, "parameters": parameters }
                    })
                })
                .collect(),
        )
    }

    pub fn doc_lookup(&self, target: &str) -> String {
        let specs = self.tool_specs();
        if target.is_empty() {
            if specs.is_empty() {
                return "No external tools registered; use standard CodeAct helpers and return_result(val).".into();
            }
            let mut s = String::from("Available Liate Layer [T] methods on `self` / `tools`:\n");
            for (name, desc, _) in &specs {
                s.push_str(&format!("- self.{name}(**args) / self.call_tool(\"{name}\", args): {desc}\n"));
            }
            s.push_str("Helpers: doc(name), return_result(value).");
            return s;
        }
        if let Some((name, desc, params)) = specs.into_iter().find(|(n, _, _)| n == target) {
            return format!(
                "Tool `{name}`\nDescription: {desc}\nParameters Schema: {}",
                serde_json::to_string_pretty(&params).unwrap_or_else(|_| params.to_string())
            );
        }
        format!("Unknown tool '{target}'. Call doc() to list tools.")
    }
}

fn parse_api_tool_obj(fallback_name: Option<&str>, obj: &Map<String, Value>) -> Option<EdgeApiTool> {
    let url = obj.get("url").and_then(|v| v.as_str())?.trim().to_string();
    let name = obj
        .get("name")
        .and_then(|v| v.as_str())
        .or(fallback_name)
        .unwrap_or("api_call")
        .to_string();
    let description = obj
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("Execute HTTP API tool")
        .to_string();
    let method = obj
        .get("method")
        .and_then(|v| v.as_str())
        .unwrap_or("GET")
        .to_ascii_uppercase();
    let headers = obj
        .get("headers")
        .and_then(|v| v.as_object())
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                .collect()
        })
        .unwrap_or_default();
    let parameters = obj
        .get("parameters")
        .cloned()
        .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
    Some(EdgeApiTool {
        name,
        description,
        method,
        url,
        headers,
        parameters,
    })
}

pub fn build_a2a_agent_card(spec: &Value, base_url: &str) -> Value {
    let a = spec.get("A").or_else(|| spec.get("agent")).and_then(|v| v.as_object());
    let name = a
        .and_then(|m| m.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or("LiateAgent");
    let desc = a
        .and_then(|m| m.get("intent"))
        .and_then(|v| v.as_str())
        .unwrap_or("Object-Oriented AI Agent powered by Liate");
    let version = a
        .and_then(|m| m.get("version"))
        .and_then(|v| v.as_str())
        .unwrap_or("0.6.0");
    let reg = spec
        .get("T")
        .or_else(|| spec.get("tools"))
        .map(EdgeToolRegistry::from_layer_t)
        .unwrap_or_default();
    let skills: Vec<Value> = reg
        .tool_specs()
        .into_iter()
        .map(|(id, description, _)| json!({ "id": id, "name": id, "description": description }))
        .collect();
    json!({
        "name": name,
        "description": desc,
        "url": clean_url(base_url),
        "version": version,
        "protocolVersion": "1.0",
        "capabilities": { "streaming": false, "pushNotifications": false, "stateTransitionHistory": true },
        "defaultInputModes": ["text"],
        "defaultOutputModes": ["text"],
        "skills": skills
    })
}

#[derive(Debug, PartialEq, Eq)]
enum GuardVerdict {
    Allow,
    Nudge(String),
    Stop(String),
}

struct EdgeLoopGuard {
    window: usize,
    call_idx: usize,
    history: VecDeque<(String, String, bool)>,
    warned_fail: HashMap<String, usize>,
    warned_repeat: HashMap<(String, String), usize>,
}

impl EdgeLoopGuard {
    fn new(window: usize) -> Self {
        Self {
            window: window.max(1),
            call_idx: 0,
            history: VecDeque::with_capacity(window.max(1)),
            warned_fail: HashMap::new(),
            warned_repeat: HashMap::new(),
        }
    }

    fn fp(action: &str, args: &Value) -> String {
        let code = args.get("code").and_then(|v| v.as_str()).map(|s| {
            s.lines()
                .map(str::trim)
                .filter(|l| !l.is_empty() && !l.starts_with('#'))
                .collect::<Vec<_>>()
                .join("\n")
        });
        let norm = code.unwrap_or_else(|| args.to_string());
        format!("{action}:{norm}")
    }

    fn before(&mut self, fp: &str) -> GuardVerdict {
        let recent = |idx: usize, cur: usize, w: usize| cur >= idx && (cur - idx) <= w;
        if let Some(&widx) = self.warned_fail.get(fp) {
            if recent(widx, self.call_idx, self.window) {
                return GuardVerdict::Stop("CodeAct LoopGuard: repeated failing action after warning".into());
            }
        }
        let fails = self
            .history
            .iter()
            .rev()
            .take_while(|(a, _, f)| a == fp && *f)
            .count();
        if fails >= 2 {
            self.warned_fail.insert(fp.to_string(), self.call_idx);
            return GuardVerdict::Nudge("LoopGuard warning: identical code failed twice. Change approach.".into());
        }
        if let Some((last_a, last_o, false)) = self.history.back() {
            if last_a == fp {
                let reps = self
                    .history
                    .iter()
                    .rev()
                    .take_while(|(a, o, _)| a == fp && o == last_o)
                    .count();
                if reps >= 2 {
                    let key = (fp.to_string(), last_o.clone());
                    if let Some(&widx) = self.warned_repeat.get(&key) {
                        if recent(widx, self.call_idx, self.window) {
                            return GuardVerdict::Stop("CodeAct LoopGuard: repeated identical action without progress".into());
                        }
                    }
                    self.warned_repeat.insert(key, self.call_idx);
                    return GuardVerdict::Nudge("LoopGuard warning: identical action repeated. Call return_result or advance.".into());
                }
            }
        }
        GuardVerdict::Allow
    }

    fn record(&mut self, fp: String, outcome: String, failed: bool) {
        self.call_idx += 1;
        self.history.push_back((fp, outcome, failed));
        while self.history.len() > self.window {
            self.history.pop_front();
        }
    }
}

fn validate_codeact_source(code: &str) -> Vec<String> {
    if code.trim().is_empty() {
        return vec!["Generated code cannot be empty.".into()];
    }
    let blocked = ["os.system(", "subprocess.Popen(", "ctypes.CDLL", "shutil.rmtree('/'"];
    let mut errs = Vec::new();
    for pat in blocked {
        if code.contains(pat) {
            errs.push(format!("Blocked construct '{pat}' disallowed in Edge CodeAct VM."));
        }
    }
    errs
}

fn codeact_openai_tools() -> Value {
    json!([
        {
            "type": "function",
            "function": {
                "name": "execute_code",
                "description": "Execute Pythonic code in persistent CodeAct VM with access to `self` tools, `doc()`, and `return_result()`.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "code": { "type": "string", "description": "Code cell to execute" }
                    },
                    "required": ["code"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "return_result",
                "description": "Return final CodeAct answer immediately.",
                "parameters": {
                    "type": "object",
                    "properties": { "result": { "description": "Final answer" } },
                    "required": ["result"]
                }
            }
        }
    ])
}

async fn execute_registered_tool<FHttp>(
    reg: &EdgeToolRegistry,
    name: &str,
    args: Value,
    now_iso: &str,
    http_tool_fn: &FHttp,
) -> Result<String, String>
where
    FHttp: for<'t> Fn(&'t EdgeApiTool, Value) -> EdgeAsyncFuture<'t, String>,
{
    if name == "math" {
        let expr = args.get("expression").and_then(|v| v.as_str()).unwrap_or("");
        if expr.trim().is_empty() {
            return Err("math tool requires non-empty 'expression' string".into());
        }
        let val = evaluate_math_expr(expr)?;
        let out = if val.fract() == 0.0 && val >= (i64::MIN as f64) && val <= (i64::MAX as f64) {
            json!({ "expression": expr, "result": val as i64 })
        } else {
            json!({ "expression": expr, "result": val })
        };
        return Ok(out.to_string());
    }
    if name == "datetime" {
        return Ok(json!({ "iso": now_iso, "timezone": "UTC" }).to_string());
    }
    if let Some(api) = reg.api_tools.get(name) {
        return http_tool_fn(api, args).await;
    }
    Err(format!("Unknown tool '{name}'"))
}

fn needs_hitl(calls: &[EdgeLlmToolCall], opts: &EdgeRunOptions) -> bool {
    if calls.is_empty() {
        return false;
    }
    if opts.require_approval_all {
        return true;
    }
    calls.iter().any(|c| {
        let cl = c.name.to_ascii_lowercase();
        opts.require_approval_tools.iter().any(|r| r.to_ascii_lowercase() == cl)
    })
}

pub async fn run_edge_agent_loop<FLlm, FHttp>(
    raw_spec: Value,
    prompt: &str,
    env_vars: &HashMap<String, String>,
    opts: EdgeRunOptions,
    llm_caller: FLlm,
    http_tool_fn: FHttp,
) -> Result<EdgeRunResult, String>
where
    FLlm: for<'t> Fn(&'t ResolvedProviderHttp, Vec<Value>, Option<Value>) -> EdgeAsyncFuture<'t, EdgeLlmResponse>,
    FHttp: for<'t> Fn(&'t EdgeApiTool, Value) -> EdgeAsyncFuture<'t, String>,
{
    let plan = prepare_run_plan(raw_spec, env_vars, opts.model_tag.as_deref())?;
    let a_obj = plan.module.get("A").and_then(|v| v.as_object());
    let intent = a_obj
        .and_then(|a| a.get("intent"))
        .and_then(|v| v.as_str())
        .unwrap_or("Autonomous AI Agent");
    let spec_strategy = a_obj
        .and_then(|a| a.get("strategy"))
        .and_then(|v| v.as_str())
        .unwrap_or("react");
    let active_strategy = match opts.strategy.as_deref().map(str::to_ascii_lowercase).as_deref() {
        Some("codeact") => "codeact",
        Some("react") => "react",
        _ if spec_strategy == "codeact" => "codeact",
        _ => "react",
    };

    let model_spec = plan
        .model
        .as_deref()
        .ok_or_else(|| "Agent specification missing Layer [L] model".to_string())?;
    let mut merged_env = env_vars.clone();
    for (k, v) in &plan.resolved_env {
        if !v.is_empty() {
            merged_env.insert(k.clone(), v.clone());
        }
    }
    let provider_http = resolve_edge_provider(
        model_spec,
        &merged_env,
        opts.api_key.as_deref(),
        opts.base_url.as_deref(),
    )?;

    let registry = plan
        .module
        .get("T")
        .map(EdgeToolRegistry::from_layer_t)
        .unwrap_or_default();

    let mut sys_prompt = format!("You are {}. {intent}", plan.agent_name);
    if active_strategy == "codeact" {
        sys_prompt.push_str(&format!(
            "\n\n[CodeAct Strategy]\n{}\nAct by calling `execute_code`. State persists across cells.",
            registry.doc_lookup("")
        ));
    }
    let tools_payload = if active_strategy == "codeact" {
        Some(codeact_openai_tools())
    } else {
        let t = registry.openai_tools();
        if t.as_array().is_some_and(|a| !a.is_empty()) { Some(t) } else { None }
    };

    let mut messages = vec![
        json!({ "role": "system", "content": sys_prompt }),
        json!({ "role": "user", "content": prompt }),
    ];

    let max_steps = opts.max_steps.unwrap_or(plan.max_steps).clamp(1, 32);
    let mut steps = Vec::new();
    let mut vm_session = EdgeVmSession::new();
    let mut loop_guard = EdgeLoopGuard::new(6);
    let mut total_prompt_tokens = 0u64;
    let mut total_completion_tokens = 0u64;
    let mut active_model = provider_http.model.clone();

    for step in 1..=max_steps {
        let resp = llm_caller(&provider_http, messages.clone(), tools_payload.clone()).await?;
        if !resp.model.is_empty() {
            active_model = resp.model.clone();
        }
        total_prompt_tokens += resp.prompt_tokens;
        total_completion_tokens += resp.completion_tokens;

        let assistant_tool_calls: Vec<Value> = resp
            .tool_calls
            .iter()
            .map(|tc| {
                json!({
                    "id": tc.id,
                    "type": "function",
                    "function": { "name": tc.name, "arguments": tc.arguments.to_string() }
                })
            })
            .collect();
        let mut assistant_msg = json!({ "role": "assistant", "content": resp.text });
        if !assistant_tool_calls.is_empty() {
            assistant_msg.as_object_mut().unwrap().insert("tool_calls".into(), Value::Array(assistant_tool_calls));
        }
        messages.push(assistant_msg);

        if resp.tool_calls.is_empty() {
            let structured = if opts.extract_structured_json && !resp.text.is_empty() {
                extract_json_payload(&resp.text).ok()
            } else {
                None
            };
            steps.push(EdgeStepRecord {
                step,
                thought: resp.text.clone(),
                tool_calls: Vec::new(),
                tool_results: Vec::new(),
            });
            let text_val = redact_value(&Value::String(resp.text), &plan.secret_values);
            return Ok(EdgeRunResult {
                ok: true,
                text: text_val.as_str().unwrap_or_default().to_string(),
                structured_data: structured,
                agent_name: plan.agent_name,
                model: active_model,
                strategy: active_strategy.to_string(),
                paused: false,
                checkpoint: None,
                steps_count: steps.len(),
                steps,
                total_prompt_tokens,
                total_completion_tokens,
            });
        }

        if needs_hitl(&resp.tool_calls, &opts) {
            let checkpoint = CheckpointSnapshot {
                checkpoint_id: format!("chk_edge_{step}"),
                agent_name: plan.agent_name.clone(),
                session_id: None,
                step,
                max_steps,
                model: active_model.clone(),
                pending_tool_calls: resp
                    .tool_calls
                    .iter()
                    .map(|tc| ToolCallRecord {
                        id: tc.id.clone(),
                        name: tc.name.clone(),
                        arguments: tc.arguments.clone(),
                    })
                    .collect(),
                status: CheckpointStatus::Paused,
                created_at: opts.now_iso.clone(),
                updated_at: opts.now_iso.clone(),
            };
            return Ok(EdgeRunResult {
                ok: true,
                text: resp.text,
                structured_data: None,
                agent_name: plan.agent_name,
                model: active_model,
                strategy: active_strategy.to_string(),
                paused: true,
                checkpoint: Some(checkpoint),
                steps_count: steps.len(),
                steps,
                total_prompt_tokens,
                total_completion_tokens,
            });
        }

        let mut step_results = Vec::new();
        for tc in &resp.tool_calls {
            if active_strategy == "codeact" && tc.name == "return_result" {
                let val = tc.arguments.get("result").unwrap_or(&tc.arguments);
                let txt = match val {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                };
                step_results.push(EdgeStepResult {
                    tool_call_id: tc.id.clone(),
                    tool_name: tc.name.clone(),
                    result: txt.clone(),
                    is_error: false,
                });
                steps.push(EdgeStepRecord {
                    step,
                    thought: resp.text.clone(),
                    tool_calls: resp.tool_calls.clone(),
                    tool_results: step_results,
                });
                let structured = if val.is_object() || val.is_array() || opts.extract_structured_json {
                    Some(val.clone())
                } else {
                    None
                };
                return Ok(EdgeRunResult {
                    ok: true,
                    text: redact_value(&Value::String(txt), &plan.secret_values)
                        .as_str()
                        .unwrap_or_default()
                        .to_string(),
                    structured_data: structured,
                    agent_name: plan.agent_name,
                    model: active_model,
                    strategy: active_strategy.to_string(),
                    paused: false,
                    checkpoint: None,
                    steps_count: steps.len(),
                    steps,
                    total_prompt_tokens,
                    total_completion_tokens,
                });
            }

            if active_strategy == "codeact"
                && (tc.name == "execute_code" || tc.name == "execute_python" || tc.name == "python_cell")
            {
                let fp = EdgeLoopGuard::fp("execute_code", &tc.arguments);
                match loop_guard.before(&fp) {
                    GuardVerdict::Stop(err) => return Err(err),
                    GuardVerdict::Nudge(msg) => {
                        messages.push(json!({ "role": "tool", "tool_call_id": tc.id, "content": msg }));
                        step_results.push(EdgeStepResult {
                            tool_call_id: tc.id.clone(),
                            tool_name: tc.name.clone(),
                            result: msg,
                            is_error: true,
                        });
                        continue;
                    }
                    GuardVerdict::Allow => {}
                }

                let code = tc.arguments.get("code").and_then(|v| v.as_str()).unwrap_or("");
                let issues = validate_codeact_source(code);
                if !issues.is_empty() {
                    let msg = format!("CodeAct validation rejected:\n{}", issues.join("\n"));
                    loop_guard.record(fp, msg.clone(), true);
                    messages.push(json!({ "role": "tool", "tool_call_id": tc.id, "content": msg }));
                    step_results.push(EdgeStepResult {
                        tool_call_id: tc.id.clone(),
                        tool_name: tc.name.clone(),
                        result: msg,
                        is_error: true,
                    });
                    continue;
                }

                struct Bridge<'r, F> {
                    reg: &'r EdgeToolRegistry,
                    now_iso: &'r str,
                    http_tool_fn: &'r F,
                }
                impl<'r, F> EdgeHostBridge for Bridge<'r, F>
                where
                    F: for<'t> Fn(&'t EdgeApiTool, Value) -> EdgeAsyncFuture<'t, String>,
                {
                    fn call_tool<'b>(&'b self, name: String, args: Value) -> EdgeToolFuture<'b> {
                        Box::pin(async move {
                            execute_registered_tool(self.reg, &name, args, self.now_iso, self.http_tool_fn).await
                        })
                    }
                    fn doc_lookup(&self, target: &str) -> String {
                        self.reg.doc_lookup(target)
                    }
                }
                let bridge = Bridge {
                    reg: &registry,
                    now_iso: opts.now_iso.as_str(),
                    http_tool_fn: &http_tool_fn,
                };
                let outcome = vm_session.execute(code, &bridge).await;
                let outcome_json = json!({
                    "ok": outcome.ok,
                    "stdout": outcome.stdout,
                    "hasFinal": outcome.has_final,
                    "result": outcome.result_json,
                    "error": outcome.error,
                });
                let rendered = redact_value(&outcome_json, &plan.secret_values).to_string();
                loop_guard.record(fp, rendered.clone(), !outcome.ok);
                messages.push(json!({ "role": "tool", "tool_call_id": tc.id, "content": rendered }));
                step_results.push(EdgeStepResult {
                    tool_call_id: tc.id.clone(),
                    tool_name: tc.name.clone(),
                    result: rendered,
                    is_error: !outcome.ok,
                });

                if outcome.ok && outcome.has_final {
                    let val = outcome.result_json.unwrap_or(Value::Null);
                    let txt = match &val {
                        Value::String(s) => s.clone(),
                        other => other.to_string(),
                    };
                    steps.push(EdgeStepRecord {
                        step,
                        thought: resp.text.clone(),
                        tool_calls: resp.tool_calls.clone(),
                        tool_results: step_results,
                    });
                    let structured = if val.is_object() || val.is_array() || opts.extract_structured_json {
                        Some(val)
                    } else {
                        None
                    };
                    return Ok(EdgeRunResult {
                        ok: true,
                        text: redact_value(&Value::String(txt), &plan.secret_values)
                            .as_str()
                            .unwrap_or_default()
                            .to_string(),
                        structured_data: structured,
                        agent_name: plan.agent_name,
                        model: active_model,
                        strategy: active_strategy.to_string(),
                        paused: false,
                        checkpoint: None,
                        steps_count: steps.len(),
                        steps,
                        total_prompt_tokens,
                        total_completion_tokens,
                    });
                }
                continue;
            }

            let res = execute_registered_tool(&registry, &tc.name, tc.arguments.clone(), &opts.now_iso, &http_tool_fn).await;
            let (content, is_err) = match res {
                Ok(out) => (redact_value(&Value::String(out), &plan.secret_values).as_str().unwrap_or_default().to_string(), false),
                Err(e) => (format!("Error executing tool '{}': {e}", tc.name), true),
            };
            messages.push(json!({ "role": "tool", "tool_call_id": tc.id, "content": content }));
            step_results.push(EdgeStepResult {
                tool_call_id: tc.id.clone(),
                tool_name: tc.name.clone(),
                result: content,
                is_error: is_err,
            });
        }

        steps.push(EdgeStepRecord {
            step,
            thought: resp.text,
            tool_calls: resp.tool_calls,
            tool_results: step_results,
        });
    }

    Err(format!("Edge {active_strategy} loop reached max_steps ({max_steps}) without final result"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::task::{Context, Poll, RawWaker, RawWakerVTable, Waker};

    fn block_on_ready<F: Future>(mut fut: F) -> F::Output {
        fn noop(_: *const ()) {}
        fn clone(p: *const ()) -> RawWaker {
            RawWaker::new(p, &VTABLE)
        }
        static VTABLE: RawWakerVTable = RawWakerVTable::new(clone, noop, noop, noop);
        let waker = unsafe { Waker::from_raw(RawWaker::new(std::ptr::null(), &VTABLE)) };
        let mut cx = Context::from_waker(&waker);
        let mut pinned = unsafe { Pin::new_unchecked(&mut fut) };
        match pinned.as_mut().poll(&mut cx) {
            Poll::Ready(v) => v,
            Poll::Pending => panic!("Test future yielded Pending unexpectedly"),
        }
    }

    #[test]
    fn runs_multistep_edge_react_and_codeact() {
        // 1. Multi-step Edge ReAct
        let react_turn = RefCell::new(0usize);
        let spec = json!({
            "L": "sarvam/sarvam-105b",
            "A": { "name": "EdgeReactAgent", "maxSteps": 5 },
            "T": ["builtin:math"]
        });
        let res = block_on_ready(run_edge_agent_loop(
            spec,
            "What is 7 * 9?",
            &HashMap::new(),
            EdgeRunOptions::default(),
            |_, _msgs, _| {
                let step_no = {
                    let mut n = react_turn.borrow_mut();
                    *n += 1;
                    *n
                };
                Box::pin(async move {
                    if step_no == 1 {
                        Ok(EdgeLlmResponse {
                            tool_calls: vec![EdgeLlmToolCall {
                                id: "r1".into(),
                                name: "math".into(),
                                arguments: json!({"expression": "7 * 9"}),
                            }],
                            ..Default::default()
                        })
                    } else {
                        Ok(EdgeLlmResponse { text: "63".into(), ..Default::default() })
                    }
                })
            },
            |_, _| Box::pin(async { Ok("ok".into()) }),
        ))
        .unwrap();
        assert_eq!(res.text, "63");
        assert_eq!(res.steps_count, 2);
        assert_eq!(res.strategy, "react");

        // 2. Multi-step Edge CodeAct (persistent def + for + self.math() + doc() + return_result())
        let ca_turn = RefCell::new(0usize);
        let ca_spec = json!({
            "L": "sarvam/sarvam-105b",
            "A": { "name": "EdgeCodeActAgent", "strategy": "codeact", "maxSteps": 5 },
            "T": ["builtin:math"]
        });
        let ca_res = block_on_ready(run_edge_agent_loop(
            ca_spec,
            "Compute 6 * 7 and add 8",
            &HashMap::new(),
            EdgeRunOptions { extract_structured_json: true, ..Default::default() },
            |_, msgs, _| {
                let step_no = {
                    let mut n = ca_turn.borrow_mut();
                    *n += 1;
                    *n
                };
                Box::pin(async move {
                    if step_no == 1 {
                        Ok(EdgeLlmResponse {
                            tool_calls: vec![EdgeLlmToolCall {
                                id: "c1".into(),
                                name: "execute_code".into(),
                                arguments: json!({
                                    "code": "d = doc('math')\ndef inc(v, k):\n    for i in range(k):\n        v += 1\n    return v\nr = self.math(expression='6 * 7')\ncached = r['result']\nprint('ok', cached)\n"
                                }),
                            }],
                            ..Default::default()
                        })
                    } else {
                        let last = msgs.last().unwrap().get("content").and_then(|v| v.as_str()).unwrap();
                        assert!(last.contains("ok 42"));
                        Ok(EdgeLlmResponse {
                            tool_calls: vec![EdgeLlmToolCall {
                                id: "c2".into(),
                                name: "execute_code".into(),
                                arguments: json!({
                                    "code": "return_result({'hasMath': 'math' in d, 'final': inc(cached, 8)})\n"
                                }),
                            }],
                            ..Default::default()
                        })
                    }
                })
            },
            |_, _| Box::pin(async { Ok("ok".into()) }),
        ))
        .unwrap();
        assert_eq!(ca_res.strategy, "codeact");
        assert_eq!(ca_res.steps_count, 2);
        assert_eq!(ca_res.structured_data.as_ref().unwrap()["final"], 50);
        assert_eq!(ca_res.structured_data.as_ref().unwrap()["hasMath"], true);
    }
}
