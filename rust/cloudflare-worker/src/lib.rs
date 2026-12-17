use liate_om::prepare_run_plan;
use serde_json::{Value, json};
use worker::*;

#[event(fetch)]
async fn fetch(req: Request, env: Env, _ctx: Context) -> Result<Response> {
    console_error_panic_hook::set_once();

    Router::new()
        .get("/health", |_, _| {
            Response::from_json(&json!({
                "ok": true,
                "runtime": "liate-cf-worker-rust",
                "version": env!("CARGO_PKG_VERSION"),
                "engine": "workers-rs + liate-aum + liate-om"
            }))
        })
        .post_async("/aum/parse", |mut req, _ctx| async move {
            let body = req.text().await.unwrap_or_default();
            match liate_aum::parse_module_str(&body) {
                Ok(parsed) => Response::from_json(&json!({ "ok": true, "data": parsed })),
                Err(err) => {
                    let resp = Response::from_json(&json!({ "ok": false, "error": err }))?;
                    Ok(resp.with_status(400))
                }
            }
        })
        .post_async("/aum/normalize", |mut req, _ctx| async move {
            let val: Value = match req.json().await {
                Ok(v) => v,
                Err(e) => return Response::error(format!("Invalid JSON: {e}"), 400),
            };
            Response::from_json(&json!({
                "ok": true,
                "data": liate_aum::normalize_module(val)
            }))
        })
        .post_async("/aum/validate-dag", |mut req, _ctx| async move {
            let val: Value = match req.json().await {
                Ok(v) => v,
                Err(e) => return Response::error(format!("Invalid JSON: {e}"), 400),
            };
            match liate_aum::validate_dag(&val) {
                Ok(dag) => Response::from_json(&json!({ "ok": true, "data": dag })),
                Err(err) => {
                    let resp = Response::from_json(&json!({ "ok": false, "error": err }))?;
                    Ok(resp.with_status(400))
                }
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
                .map(|m| {
                    m.iter()
                        .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                        .collect()
                })
                .unwrap_or_default();
            let model_tag = val.get("modelTag").and_then(|v| v.as_str());
            match prepare_run_plan(spec, &env_map, model_tag) {
                Ok(plan) => Response::from_json(&json!({ "ok": true, "data": plan })),
                Err(err) => {
                    let resp = Response::from_json(&json!({ "ok": false, "error": err }))?;
                    Ok(resp.with_status(400))
                }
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
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(ToString::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let payload = val.get("value").cloned().unwrap_or(Value::Null);
            Response::from_json(&json!({
                "ok": true,
                "data": liate_om::redact_value(&payload, &secrets)
            }))
        })
        .post_async("/om/extract-json", |mut req, _ctx| async move {
            let raw = req.text().await.unwrap_or_default();
            match liate_om::extract_json_payload(&raw) {
                Ok(data) => Response::from_json(&json!({ "ok": true, "data": data })),
                Err(err) => {
                    let resp = Response::from_json(&json!({ "ok": false, "error": err }))?;
                    Ok(resp.with_status(422))
                }
            }
        })
        .run(req, env)
        .await
}
