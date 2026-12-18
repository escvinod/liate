use liate_om::{
    EdgeApiTool, EdgeLlmResponse, EdgeLlmToolCall, EdgeRunOptions, ResolvedProviderHttp,
    build_a2a_agent_card, prepare_run_plan, run_edge_agent_loop,
};
use serde_json::{Value, json};
use std::collections::HashMap;
use worker::*;

fn parse_spec_input(raw_spec: Option<&Value>) -> Result<Value> {
    match raw_spec {
        Some(Value::String(src)) => liate_aum::parse_module_str(src)
            .map_err(|e| worker::Error::RustError(format!("Invalid agent spec source: {e}"))),
        Some(v) if v.is_object() => Ok(v.clone()),
        _ => Err(worker::Error::RustError("Missing 'spec' object or source string".into())),
    }
}

fn collect_worker_env(env: &Env, req_env: Option<&Value>, spec: &Value) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let known_keys = [
        "SARVAM_API_KEY",
        "SARVAM_BASE_URL",
        "OPENROUTER_API_KEY",
        "OPENROUTER_BASE_URL",
        "OPENAI_API_KEY",
        "OPENAI_BASE_URL",
        "GROQ_API_KEY",
        "GROQ_BASE_URL",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "CLOUDFLARE_API_TOKEN",
        "CLOUDFLARE_API_KEY",
        "CLOUDFLARE_ACCOUNT_ID",
        "CLOUDFLARE_AI_GATEWAY_ID",
        "CLOUDFLARE_BASE_URL",
        "CF_AIG_TOKEN",
        "NEON_AI_GATEWAY_TOKEN",
        "NEON_AI_GATEWAY_BASE_URL",
        "NEON_API_KEY",
        "AI_GATEWAY_API_KEY",
        "VERCEL_AI_GATEWAY_API_KEY",
        "VERCEL_AI_GATEWAY_BASE_URL",
    ];

    let mut candidate_keys: Vec<String> = known_keys.iter().map(|s| s.to_string()).collect();
    if let Some(e_obj) = spec.get("E").or_else(|| spec.get("environment")).and_then(|v| v.as_object()) {
        for (k, v) in e_obj {
            candidate_keys.push(k.clone());
            if let Some(var_name) = v.as_str().and_then(|s| s.strip_prefix('$')) {
                candidate_keys.push(var_name.to_string());
            }
        }
    }

    for k in candidate_keys {
        if let Ok(sec) = env.secret(&k) {
            let s = sec.to_string();
            if !s.is_empty() {
                map.insert(k, s);
                continue;
            }
        }
        if let Ok(var) = env.var(&k) {
            let s = var.to_string();
            if !s.is_empty() {
                map.insert(k, s);
            }
        }
    }

    if let Some(obj) = req_env.and_then(|v| v.as_object()) {
        for (k, v) in obj {
            if let Some(s) = v.as_str() {
                map.insert(k.clone(), s.to_string());
            }
        }
    }
    map
}

async fn edge_http_fetch(
    url: &str,
    method: Method,
    headers_map: &HashMap<String, String>,
    body_text: Option<String>,
) -> std::result::Result<(u16, String), String> {
    let headers = Headers::new();
    for (k, v) in headers_map {
        let _ = headers.set(k, v);
    }
    let mut init = RequestInit::new();
    init.with_method(method).with_headers(headers);
    if let Some(b) = body_text {
        init.with_body(Some(wasm_bindgen::JsValue::from_str(&b)));
    }
    let request = Request::new_with_init(url, &init).map_err(|e| format!("Fetch build error: {e:?}"))?;
    let mut response = Fetch::Request(request)
        .send()
        .await
        .map_err(|e| format!("Edge HTTP error: {e:?}"))?;
    let status = response.status_code();
    let text = response.text().await.map_err(|e| format!("Response read error: {e:?}"))?;
    Ok((status, text))
}

fn parse_openai_response(raw: &str) -> std::result::Result<EdgeLlmResponse, String> {
    let v: Value = serde_json::from_str(raw).map_err(|e| format!("Invalid LLM JSON response: {e}"))?;
    let choice = v
        .get("choices")
        .and_then(|c| c.as_array())
        .and_then(|arr| arr.first())
        .ok_or_else(|| format!("LLM response missing choices[0]: {raw}"))?;
    let msg = choice.get("message").unwrap_or(choice);
    let text = match msg.get("content") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join(""),
        _ => String::new(),
    };
    let mut tool_calls = Vec::new();
    if let Some(tcs) = msg.get("tool_calls").and_then(|t| t.as_array()) {
        for (idx, tc) in tcs.iter().enumerate() {
            let fn_obj = tc.get("function").unwrap_or(tc);
            let name = fn_obj.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string();
            let args = match fn_obj.get("arguments") {
                Some(Value::String(s)) => serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({"raw": s})),
                Some(obj) if obj.is_object() => obj.clone(),
                _ => json!({}),
            };
            let id = tc
                .get("id")
                .and_then(|i| i.as_str())
                .map(ToString::to_string)
                .unwrap_or_else(|| format!("call_{idx}"));
            if !name.is_empty() {
                tool_calls.push(EdgeLlmToolCall { id, name, arguments: args });
            }
        }
    }
    let model = v.get("model").and_then(|m| m.as_str()).unwrap_or("").to_string();
    let usage = v.get("usage");
    Ok(EdgeLlmResponse {
        text,
        model,
        tool_calls,
        prompt_tokens: usage.and_then(|u| u.get("prompt_tokens")).and_then(|n| n.as_u64()).unwrap_or(0),
        completion_tokens: usage
            .and_then(|u| u.get("completion_tokens"))
            .and_then(|n| n.as_u64())
            .unwrap_or(0),
    })
}

async fn execute_edge_run(env: &Env, body: &Value) -> std::result::Result<Value, (u16, String)> {
    let prompt = body
        .get("prompt")
        .or_else(|| body.get("input"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    if prompt.is_empty() {
        return Err((400, "Missing required 'prompt' string".into()));
    }

    let spec = parse_spec_input(body.get("spec")).map_err(|e| (400, e.to_string()))?;
    let env_map = collect_worker_env(env, body.get("env"), &spec);

    let opts = EdgeRunOptions {
        model_tag: body.get("modelTag").and_then(|v| v.as_str()).map(ToString::to_string),
        strategy: body.get("strategy").and_then(|v| v.as_str()).map(ToString::to_string),
        api_key: body.get("apiKey").and_then(|v| v.as_str()).map(ToString::to_string),
        base_url: body.get("baseUrl").and_then(|v| v.as_str()).map(ToString::to_string),
        max_steps: body.get("maxSteps").and_then(|v| v.as_u64()).map(|n| n as u32),
        extract_structured_json: body
            .get("extractStructuredJson")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        require_approval_all: body
            .get("requireApprovalAll")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        require_approval_tools: body
            .get("requireApprovalTools")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(ToString::to_string)).collect())
            .unwrap_or_default(),
        now_iso: Date::now().to_string(),
    };

    let res = run_edge_agent_loop(
        spec,
        prompt,
        &env_map,
        opts,
        |prov: &ResolvedProviderHttp, msgs: Vec<Value>, tools: Option<Value>| {
            let url = prov.url.clone();
            let model = prov.model.clone();
            let headers = prov.headers.clone();
            Box::pin(async move {
                if url.is_empty() {
                    return Err(format!(
                        "No endpoint resolved for provider '{}'. Set baseUrl or CLOUDFLARE_ACCOUNT_ID.",
                        prov.provider
                    ));
                }
                let mut payload = json!({ "model": model, "messages": msgs });
                if let Some(t) = tools {
                    payload.as_object_mut().unwrap().insert("tools".into(), t);
                }
                let (status, raw) = edge_http_fetch(&url, Method::Post, &headers, Some(payload.to_string())).await?;
                if status >= 400 {
                    return Err(format!("Provider HTTP {status}: {raw}"));
                }
                parse_openai_response(&raw)
            })
        },
        |api: &EdgeApiTool, args: Value| {
            let mut target_url = api.url.clone();
            let method = api.method.clone();
            let headers = api.headers.clone();
            Box::pin(async move {
                if let Some(obj) = args.as_object() {
                    for (k, v) in obj {
                        let rep = match v {
                            Value::String(s) => s.clone(),
                            other => other.to_string(),
                        };
                        target_url = target_url.replace(&format!("{{{k}}}"), &rep);
                    }
                }
                let (m, body_opt) = if method == "POST" || method == "PUT" || method == "PATCH" {
                    let wm = if method == "PUT" {
                        Method::Put
                    } else if method == "PATCH" {
                        Method::Patch
                    } else {
                        Method::Post
                    };
                    (wm, Some(args.to_string()))
                } else {
                    (Method::Get, None)
                };
                let (status, raw) = edge_http_fetch(&target_url, m, &headers, body_opt).await?;
                if status >= 400 {
                    return Err(format!("API tool '{}' HTTP {status}: {raw}", api.name));
                }
                Ok(raw)
            })
        },
    )
    .await
    .map_err(|e| (500, e))?;

    serde_json::to_value(res).map_err(|e| (500, format!("Serialize error: {e}")))
}

#[event(fetch)]
async fn fetch(req: Request, env: Env, _ctx: Context) -> Result<Response> {
    console_error_panic_hook::set_once();

    Router::new()
        .get("/health", |_, _| {
            Response::from_json(&json!({
                "ok": true,
                "runtime": "liate-cf-worker-rust",
                "version": env!("CARGO_PKG_VERSION"),
                "engine": "workers-rs + liate-aum + liate-om + edge-react + edge-codeact-vm",
                "capabilities": ["aum", "om", "react", "codeact", "a2a"]
            }))
        })
        .post_async("/aum/parse", |mut req, _ctx| async move {
            let body = req.text().await.unwrap_or_default();
            match liate_aum::parse_module_str(&body) {
                Ok(parsed) => Response::from_json(&json!({ "ok": true, "data": parsed })),
                Err(err) => Ok(Response::from_json(&json!({ "ok": false, "error": err }))?.with_status(400)),
            }
        })
        .post_async("/aum/normalize", |mut req, _ctx| async move {
            let val: Value = match req.json().await {
                Ok(v) => v,
                Err(e) => return Response::error(format!("Invalid JSON: {e}"), 400),
            };
            Response::from_json(&json!({ "ok": true, "data": liate_aum::normalize_module(val) }))
        })
        .post_async("/aum/validate-dag", |mut req, _ctx| async move {
            let val: Value = match req.json().await {
                Ok(v) => v,
                Err(e) => return Response::error(format!("Invalid JSON: {e}"), 400),
            };
            match liate_aum::validate_dag(&val) {
                Ok(dag) => Response::from_json(&json!({ "ok": true, "data": dag })),
                Err(err) => Ok(Response::from_json(&json!({ "ok": false, "error": err }))?.with_status(400)),
            }
        })
        .post_async("/om/prepare", |mut req, _ctx| async move {
            let val: Value = match req.json().await {
                Ok(v) => v,
                Err(e) => return Response::error(format!("Invalid JSON: {e}"), 400),
            };
            let spec = val.get("spec").cloned().unwrap_or(Value::Null);
            let env_map = val
                .get("env")
                .and_then(|e| e.as_object())
                .map(|m| m.iter().filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string()))).collect())
                .unwrap_or_default();
            let model_tag = val.get("modelTag").and_then(|v| v.as_str());
            match prepare_run_plan(spec, &env_map, model_tag) {
                Ok(plan) => Response::from_json(&json!({ "ok": true, "data": plan })),
                Err(err) => Ok(Response::from_json(&json!({ "ok": false, "error": err }))?.with_status(400)),
            }
        })
        .post_async("/om/redact", |mut req, _ctx| async move {
            let val: Value = match req.json().await {
                Ok(v) => v,
                Err(e) => return Response::error(format!("Invalid JSON: {e}"), 400),
            };
            let secrets: Vec<String> = val
                .get("secrets")
                .and_then(|s| s.as_array())
                .map(|arr| arr.iter().filter_map(|v| v.as_str().map(ToString::to_string)).collect())
                .unwrap_or_default();
            let payload = val.get("value").cloned().unwrap_or(Value::Null);
            Response::from_json(&json!({ "ok": true, "data": liate_om::redact_value(&payload, &secrets) }))
        })
        .post_async("/om/extract-json", |mut req, _ctx| async move {
            let raw = req.text().await.unwrap_or_default();
            match liate_om::extract_json_payload(&raw) {
                Ok(data) => Response::from_json(&json!({ "ok": true, "data": data })),
                Err(err) => Ok(Response::from_json(&json!({ "ok": false, "error": err }))?.with_status(422)),
            }
        })
        .post_async("/a2a/card", |mut req, _ctx| async move {
            let val: Value = match req.json().await {
                Ok(v) => v,
                Err(e) => return Response::error(format!("Invalid JSON: {e}"), 400),
            };
            let spec = match parse_spec_input(val.get("spec").or(Some(&val))) {
                Ok(s) => s,
                Err(e) => return Ok(Response::from_json(&json!({ "ok": false, "error": e.to_string() }))?.with_status(400)),
            };
            let base = val.get("baseUrl").and_then(|v| v.as_str()).unwrap_or("https://liate.dev");
            Response::from_json(&build_a2a_agent_card(&spec, base))
        })
        .post_async("/run", |mut req, ctx| async move {
            let body: Value = match req.json().await {
                Ok(v) => v,
                Err(e) => return Response::error(format!("Invalid JSON: {e}"), 400),
            };
            match execute_edge_run(&ctx.env, &body).await {
                Ok(out) => Response::from_json(&out),
                Err((status, msg)) => {
                    Ok(Response::from_json(&json!({ "ok": false, "error": msg }))?.with_status(status))
                }
            }
        })
        .post_async("/a2a", |mut req, ctx| async move {
            let rpc: Value = match req.json().await {
                Ok(v) => v,
                Err(_) => {
                    return Ok(Response::from_json(&json!({
                        "jsonrpc": "2.0",
                        "error": { "code": -32700, "message": "Parse error" }
                    }))?
                    .with_status(400));
                }
            };
            let rpc_id = rpc.get("id").cloned().unwrap_or(Value::Null);
            let method = rpc.get("method").and_then(|m| m.as_str()).unwrap_or("");
            if method != "message/send" && method != "tasks/send" {
                return Ok(Response::from_json(&json!({
                    "jsonrpc": "2.0",
                    "id": rpc_id,
                    "error": { "code": -32601, "message": format!("Unsupported A2A method '{method}'") }
                }))?
                .with_status(400));
            }
            let mut run_body = rpc.get("params").cloned().unwrap_or(json!({}));
            let prompt = run_body
                .pointer("/message/parts/0/text")
                .and_then(|v| v.as_str())
                .or_else(|| run_body.get("prompt").and_then(|v| v.as_str()))
                .unwrap_or("")
                .to_string();
            if let Some(obj) = run_body.as_object_mut() {
                obj.insert("prompt".into(), Value::String(prompt));
            }
            match execute_edge_run(&ctx.env, &run_body).await {
                Ok(out) => {
                    let text = out.get("text").and_then(|v| v.as_str()).unwrap_or("");
                    Response::from_json(&json!({
                        "jsonrpc": "2.0",
                        "id": rpc_id,
                        "result": {
                            "status": { "state": if out.get("paused").and_then(|b| b.as_bool()).unwrap_or(false) { "input-required" } else { "completed" } },
                            "artifacts": [{ "parts": [{ "type": "text", "text": text }] }],
                            "liate": out
                        }
                    }))
                }
                Err((status, msg)) => Ok(Response::from_json(&json!({
                    "jsonrpc": "2.0",
                    "id": rpc_id,
                    "error": { "code": -32000, "message": msg }
                }))?
                .with_status(status)),
            }
        })
        .run(req, env)
        .await
}
