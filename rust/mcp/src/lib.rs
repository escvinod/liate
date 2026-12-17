use ::http::{HeaderName, HeaderValue};
use rmcp::{
    RoleClient, ServiceExt,
    model::{CallToolRequestParams, ContentBlock},
    service::RunningService,
    transport::{
        TokioChildProcess,
        child_process::{ConfigureCommandExt, which_command},
        streamable_http_client::{StreamableHttpClientTransport, StreamableHttpClientTransportConfig},
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::sync::{
    Mutex, OnceLock,
    atomic::{AtomicU64, Ordering},
};
use tokio::runtime::Runtime;

pub mod http;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConnectConfig {
    pub name: Option<String>,
    pub transport: Option<String>,
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    pub cwd: Option<String>,
    pub url: Option<String>,
    pub headers: Option<HashMap<String, String>>,
    pub env: Option<HashMap<String, String>>,
    pub allow_stateless: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

static RUNTIME: OnceLock<Runtime> = OnceLock::new();
static NEXT_HANDLE: AtomicU64 = AtomicU64::new(1);
static CLIENTS: OnceLock<Mutex<HashMap<u64, RunningService<RoleClient, ()>>>> = OnceLock::new();

fn runtime() -> Result<&'static Runtime, String> {
    if let Some(rt) = RUNTIME.get() {
        return Ok(rt);
    }
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(|e| format!("Failed to initialize Tokio runtime for MCP: {e}"))?;
    Ok(RUNTIME.get_or_init(|| rt))
}

fn client_map() -> &'static Mutex<HashMap<u64, RunningService<RoleClient, ()>>> {
    CLIENTS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn extract_tool_result_text(content: &[ContentBlock]) -> String {
    let mut parts = Vec::with_capacity(content.len());
    for block in content {
        if let Some(txt) = block.as_text() {
            parts.push(txt.text.clone());
        } else if let Ok(serialized) = serde_json::to_string(block) {
            parts.push(serialized);
        }
    }
    parts.join("\n")
}

pub fn connect(config: McpConnectConfig) -> Result<u64, String> {
    let rt = runtime()?;
    let label = config.name.clone().unwrap_or_else(|| "mcp".to_string());
    let transport_kind = config
        .transport
        .clone()
        .unwrap_or_else(|| if config.url.is_some() { "http".into() } else { "stdio".into() })
        .to_ascii_lowercase();

    let service: RunningService<RoleClient, ()> = rt.block_on(async move {
        if transport_kind == "http" || config.url.is_some() {
            let url = config
                .url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| format!("[Liate MCP Error]: HTTP MCP server '{label}' missing url"))?;

            let mut http_cfg = StreamableHttpClientTransportConfig::with_uri(url);
            http_cfg.allow_stateless = config.allow_stateless.unwrap_or(true);

            if let Some(hdrs) = config.headers {
                let mut custom = HashMap::new();
                for (k, v) in hdrs {
                    if k.eq_ignore_ascii_case("authorization") {
                        let clean = v
                            .strip_prefix("Bearer ")
                            .or_else(|| v.strip_prefix("bearer "))
                            .unwrap_or(&v);
                        http_cfg = http_cfg.auth_header(clean.to_string());
                    } else if let (Ok(hn), Ok(hv)) =
                        (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(&v))
                    {
                        custom.insert(hn, hv);
                    }
                }
                if !custom.is_empty() {
                    http_cfg = http_cfg.custom_headers(custom);
                }
            }

            let transport = StreamableHttpClientTransport::from_config(http_cfg);
            ().serve(transport)
                .await
                .map_err(|e| format!("[Liate MCP Error]: HTTP MCP '{label}' connect failed: {e}"))
        } else {
            let raw_cmd = config
                .command
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| format!("[Liate MCP Error]: Stdio MCP server '{label}' missing command"))?;

            let base_cmd = match which_command(raw_cmd) {
                Ok(c) => c,
                Err(_) => tokio::process::Command::new(raw_cmd),
            };
            let args = config.args.unwrap_or_default();
            let cwd = config.cwd;
            let envs = config.env;

            let cmd = base_cmd.configure(|c| {
                for a in &args {
                    c.arg(a);
                }
                if let Some(dir) = &cwd
                    && !dir.trim().is_empty()
                {
                    c.current_dir(dir);
                }
                if let Some(env_map) = &envs {
                    for (k, v) in env_map {
                        c.env(k, v);
                    }
                }
            });

            let child_transport = TokioChildProcess::new(cmd)
                .map_err(|e| format!("[Liate MCP Error]: Failed to spawn MCP '{label}': {e}"))?;
            ().serve(child_transport)
                .await
                .map_err(|e| format!("[Liate MCP Error]: Stdio MCP '{label}' handshake failed: {e}"))
        }
    })?;

    let handle = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
    client_map()
        .lock()
        .map_err(|_| "MCP client mutex poisoned".to_string())?
        .insert(handle, service);
    Ok(handle)
}

pub fn list_tools(handle: u64, filter: Option<&[String]>) -> Result<Vec<McpToolInfo>, String> {
    let rt = runtime()?;
    let guard = client_map()
        .lock()
        .map_err(|_| "MCP client mutex poisoned".to_string())?;
    let service = guard
        .get(&handle)
        .ok_or_else(|| format!("[Liate MCP Error]: Invalid MCP client handle {handle}"))?;

    let tools = rt
        .block_on(service.list_all_tools())
        .map_err(|e| format!("[Liate MCP Error]: list_tools failed: {e}"))?;

    let has_wildcard = filter
        .map(|list| list.iter().any(|s| s.trim() == "*"))
        .unwrap_or(false);
    let filter_lower: Option<Vec<String>> = if has_wildcard {
        None
    } else {
        filter.map(|list| list.iter().map(|s| s.to_ascii_lowercase()).collect())
    };

    let mut out = Vec::new();
    for t in tools {
        let name = t.name.to_string();
        if let Some(f) = &filter_lower
            && !f.is_empty()
            && !f.iter().any(|item| item == &name.to_ascii_lowercase())
        {
            continue;
        }
        out.push(McpToolInfo {
            name,
            description: t.description.as_deref().unwrap_or("").to_string(),
            input_schema: t.schema_as_json_value(),
        });
    }
    Ok(out)
}

pub fn call_tool(handle: u64, tool_name: &str, arguments: Value) -> Result<String, String> {
    let rt = runtime()?;
    let guard = client_map()
        .lock()
        .map_err(|_| "MCP client mutex poisoned".to_string())?;
    let service = guard
        .get(&handle)
        .ok_or_else(|| format!("[Liate MCP Error]: Invalid MCP client handle {handle}"))?;

    let arg_map: Map<String, Value> = match arguments {
        Value::Object(m) => m,
        _ => Map::new(),
    };
    let params = CallToolRequestParams::new(tool_name.to_string()).with_arguments(arg_map);

    let result = rt
        .block_on(service.call_tool(params))
        .map_err(|e| format!("[Liate MCP Error]: Tool call '{tool_name}' failed: {e}"))?;

    if result.is_error.unwrap_or(false) {
        let msg = extract_tool_result_text(&result.content);
        return Err(if msg.is_empty() {
            format!("[Liate MCP Error]: Tool '{tool_name}' returned error")
        } else {
            msg
        });
    }
    let text = extract_tool_result_text(&result.content);
    if !text.is_empty() {
        return Ok(text);
    }
    if let Some(structured) = result.structured_content {
        return serde_json::to_string(&structured).map_err(|e| e.to_string());
    }
    Ok(json!(result).to_string())
}

pub fn disconnect(handle: u64) -> Result<(), String> {
    let service = client_map()
        .lock()
        .map_err(|_| "MCP client mutex poisoned".to_string())?
        .remove(&handle);
    if let Some(svc) = service {
        let rt = runtime()?;
        let _ = rt.block_on(svc.cancel());
    }
    Ok(())
}
