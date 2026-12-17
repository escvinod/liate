use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::ffi::{CStr, CString, c_void};
use std::os::raw::c_char;

#[derive(Serialize)]
struct FfiResponse {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn into_c_json(resp: FfiResponse) -> *mut c_char {
    let json = serde_json::to_string(&resp)
        .unwrap_or_else(|_| r#"{"ok":false,"error":"Serialization failed"}"#.to_string());
    // Replace interior NULs cleanly if any upstream string contains them
    let clean = if json.as_bytes().contains(&0) {
        json.replace('\0', "")
    } else {
        json
    };
    CString::new(clean)
        .unwrap_or_else(|_| CString::new(r#"{"ok":false,"error":"CString conversion failed"}"#).unwrap())
        .into_raw()
}

fn err_resp(msg: impl Into<String>) -> *mut c_char {
    into_c_json(FfiResponse {
        ok: false,
        data: None,
        error: Some(msg.into()),
    })
}

fn ok_resp(data: Option<Value>) -> *mut c_char {
    into_c_json(FfiResponse {
        ok: true,
        data,
        error: None,
    })
}

unsafe fn read_c_str(ptr: *const c_char) -> Result<String, String> {
    if ptr.is_null() {
        return Err("Null string pointer passed to liate_rust_core".to_string());
    }
    let cstr = unsafe { CStr::from_ptr(ptr) };
    cstr.to_str()
        .map(ToString::to_string)
        .map_err(|e| format!("Invalid UTF-8 input: {e}"))
}

fn extract_env_map(val: &Value) -> HashMap<String, String> {
    val.get("env")
        .and_then(|e| e.as_object())
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                .collect()
        })
        .unwrap_or_default()
}

#[unsafe(no_mangle)]
pub extern "C" fn liate_rust_free_str(ptr: *mut c_char) {
    if !ptr.is_null() {
        unsafe {
            let _ = CString::from_raw(ptr);
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn liate_aum_parse(input: *const c_char) -> *mut c_char {
    let src = match unsafe { read_c_str(input) } {
        Ok(s) => s,
        Err(e) => return err_resp(e),
    };
    match liate_aum::parse_module_str(&src) {
        Ok(data) => ok_resp(Some(data)),
        Err(e) => err_resp(e),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn liate_aum_normalize(json_input: *const c_char) -> *mut c_char {
    let src = match unsafe { read_c_str(json_input) } {
        Ok(s) => s,
        Err(e) => return err_resp(e),
    };
    match serde_json::from_str::<Value>(&src) {
        Ok(val) => ok_resp(Some(liate_aum::normalize_module(val))),
        Err(e) => err_resp(format!("Invalid JSON: {e}")),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn liate_aum_resolve_env(json_input: *const c_char) -> *mut c_char {
    let src = match unsafe { read_c_str(json_input) } {
        Ok(s) => s,
        Err(e) => return err_resp(e),
    };
    let val = match serde_json::from_str::<Value>(&src) {
        Ok(v) => v,
        Err(e) => return err_resp(format!("Invalid JSON: {e}")),
    };
    let module = val.get("module").cloned().unwrap_or(Value::Null);
    let env_map = extract_env_map(&val);
    ok_resp(Some(liate_aum::resolve_environment(module, &env_map)))
}

#[unsafe(no_mangle)]
pub extern "C" fn liate_aum_validate_dag(json_input: *const c_char) -> *mut c_char {
    let src = match unsafe { read_c_str(json_input) } {
        Ok(s) => s,
        Err(e) => return err_resp(e),
    };
    let val = match serde_json::from_str::<Value>(&src) {
        Ok(v) => v,
        Err(e) => return err_resp(format!("Invalid JSON: {e}")),
    };
    match liate_aum::validate_dag(&val) {
        Ok(topo) => ok_resp(serde_json::to_value(topo).ok()),
        Err(e) => err_resp(e),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn liate_aum_parse_semver(version: *const c_char) -> *mut c_char {
    let ver = match unsafe { read_c_str(version) } {
        Ok(s) => s,
        Err(e) => return err_resp(e),
    };
    ok_resp(liate_aum::parse_semver(&ver).and_then(|p| serde_json::to_value(p).ok()))
}

#[unsafe(no_mangle)]
pub extern "C" fn liate_aum_compare_semver(json_input: *const c_char) -> *mut c_char {
    let src = match unsafe { read_c_str(json_input) } {
        Ok(s) => s,
        Err(e) => return err_resp(e),
    };
    let val = match serde_json::from_str::<Value>(&src) {
        Ok(v) => v,
        Err(e) => return err_resp(format!("Invalid JSON: {e}")),
    };
    let a = val.get("a").and_then(|v| v.as_str()).unwrap_or("");
    let b = val.get("b").and_then(|v| v.as_str()).unwrap_or("");
    match liate_aum::compare_semver(a, b) {
        Ok(cmp) => ok_resp(Some(Value::Number(cmp.into()))),
        Err(e) => err_resp(e),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn liate_aum_satisfies_range(json_input: *const c_char) -> *mut c_char {
    let src = match unsafe { read_c_str(json_input) } {
        Ok(s) => s,
        Err(e) => return err_resp(e),
    };
    let val = match serde_json::from_str::<Value>(&src) {
        Ok(v) => v,
        Err(e) => return err_resp(format!("Invalid JSON: {e}")),
    };
    let current = val.get("current").and_then(|v| v.as_str()).unwrap_or("");
    let range = val.get("range").and_then(|v| v.as_str()).unwrap_or("");
    match liate_aum::satisfies_version_range(current, range) {
        Ok(ok) => ok_resp(Some(Value::Bool(ok))),
        Err(e) => err_resp(e),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn liate_aum_assert_min_version(json_input: *const c_char) -> *mut c_char {
    let src = match unsafe { read_c_str(json_input) } {
        Ok(s) => s,
        Err(e) => return err_resp(e),
    };
    let val = match serde_json::from_str::<Value>(&src) {
        Ok(v) => v,
        Err(e) => return err_resp(format!("Invalid JSON: {e}")),
    };
    let requirement = val.get("requirement").and_then(|v| v.as_str()).unwrap_or("");
    let subject = val.get("subject").and_then(|v| v.as_str()).unwrap_or("agent");
    let current = val
        .get("current")
        .and_then(|v| v.as_str())
        .unwrap_or(liate_aum::CURRENT_VERSION);
    match liate_aum::assert_min_version_against(requirement, subject, current) {
        Ok(()) => ok_resp(Some(Value::Bool(true))),
        Err(e) => err_resp(e),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn liate_om_prepare_run(json_input: *const c_char) -> *mut c_char {
    let src = match unsafe { read_c_str(json_input) } {
        Ok(s) => s,
        Err(e) => return err_resp(e),
    };
    let val = match serde_json::from_str::<Value>(&src) {
        Ok(v) => v,
        Err(e) => return err_resp(format!("Invalid JSON: {e}")),
    };
    let spec = val.get("spec").cloned().unwrap_or(Value::Null);
    let tag = val.get("modelTag").and_then(|v| v.as_str());
    let env_map = extract_env_map(&val);
    match liate_om::prepare_run_plan(spec, &env_map, tag) {
        Ok(plan) => ok_resp(serde_json::to_value(plan).ok()),
        Err(e) => err_resp(e),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn liate_om_redact_secrets(json_input: *const c_char) -> *mut c_char {
    let src = match unsafe { read_c_str(json_input) } {
        Ok(s) => s,
        Err(e) => return err_resp(e),
    };
    let val = match serde_json::from_str::<Value>(&src) {
        Ok(v) => v,
        Err(e) => return err_resp(format!("Invalid JSON: {e}")),
    };
    let secrets: Vec<String> = val
        .get("secrets")
        .and_then(|s| s.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_str().map(ToString::to_string)).collect())
        .unwrap_or_default();
    let target = val.get("value").cloned().unwrap_or(Value::Null);
    ok_resp(Some(liate_om::redact_value(&target, &secrets)))
}

#[unsafe(no_mangle)]
pub extern "C" fn liate_om_extract_json(raw_input: *const c_char) -> *mut c_char {
    let src = match unsafe { read_c_str(raw_input) } {
        Ok(s) => s,
        Err(e) => return err_resp(e),
    };
    match liate_om::extract_json_payload(&src) {
        Ok(parsed) => ok_resp(Some(parsed)),
        Err(e) => err_resp(e),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn liate_mcp_connect(config_json: *const c_char) -> *mut c_char {
    let src = match unsafe { read_c_str(config_json) } {
        Ok(s) => s,
        Err(e) => return err_resp(e),
    };
    let val: Value = match serde_json::from_str(&src) {
        Ok(v) => v,
        Err(e) => return err_resp(format!("Invalid MCP connect JSON: {e}")),
    };
    let filter: Option<Vec<String>> = val.get("toolFilter").and_then(|f| f.as_array()).map(|arr| {
        arr.iter()
            .filter_map(|v| v.as_str().map(ToString::to_string))
            .collect()
    });
    let cfg: liate_mcp::McpConnectConfig = match serde_json::from_value(val) {
        Ok(c) => c,
        Err(e) => return err_resp(format!("Invalid MCP config payload: {e}")),
    };
    let handle = match liate_mcp::connect(cfg) {
        Ok(h) => h,
        Err(e) => return err_resp(e),
    };
    match liate_mcp::list_tools(handle, filter.as_deref()) {
        Ok(tools) => {
            let mut out = serde_json::Map::new();
            out.insert("handle".to_string(), Value::from(handle));
            out.insert(
                "tools".to_string(),
                serde_json::to_value(tools).unwrap_or(Value::Array(Vec::new())),
            );
            ok_resp(Some(Value::Object(out)))
        }
        Err(e) => {
            let _ = liate_mcp::disconnect(handle);
            err_resp(e)
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn liate_mcp_call_tool(handle: u64, req_json: *const c_char) -> *mut c_char {
    let src = match unsafe { read_c_str(req_json) } {
        Ok(s) => s,
        Err(e) => return err_resp(e),
    };
    let val: Value = match serde_json::from_str(&src) {
        Ok(v) => v,
        Err(e) => return err_resp(format!("Invalid MCP call_tool JSON: {e}")),
    };
    let Some(name) = val.get("name").and_then(|v| v.as_str()) else {
        return err_resp("MCP call_tool requires 'name' string".to_string());
    };
    let args = val.get("arguments").cloned().unwrap_or(Value::Object(serde_json::Map::new()));
    match liate_mcp::call_tool(handle, name, args) {
        Ok(text) => {
            let mut out = serde_json::Map::new();
            out.insert("text".to_string(), Value::String(text));
            ok_resp(Some(Value::Object(out)))
        }
        Err(e) => err_resp(e),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn liate_mcp_disconnect(handle: u64) -> *mut c_char {
    match liate_mcp::disconnect(handle) {
        Ok(()) => ok_resp(None),
        Err(e) => err_resp(e),
    }
}

pub type LiateHttpChunkCb = Option<extern "C" fn(*const c_char, usize, *mut c_void)>;

#[unsafe(no_mangle)]
pub extern "C" fn liate_http_execute(
    req_json: *const c_char,
    on_chunk: LiateHttpChunkCb,
    user_data: *mut c_void,
) -> *mut c_char {
    let src = match unsafe { read_c_str(req_json) } {
        Ok(s) => s,
        Err(e) => return err_resp(e),
    };
    let spec: liate_mcp::http::HttpRequestSpec = match serde_json::from_str(&src) {
        Ok(s) => s,
        Err(e) => return err_resp(format!("Invalid HTTP request JSON: {e}")),
    };
    let mut cb_wrapper;
    let cb_ref: Option<&mut dyn FnMut(&[u8])> = if let Some(cb) = on_chunk {
        cb_wrapper = move |chunk: &[u8]| {
            if !chunk.is_empty() {
                cb(chunk.as_ptr() as *const c_char, chunk.len(), user_data);
            }
        };
        Some(&mut cb_wrapper)
    } else {
        None
    };

    match liate_mcp::http::execute_http(spec, cb_ref) {
        Ok(resp) => ok_resp(serde_json::to_value(resp).ok()),
        Err(e) => err_resp(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ffi_roundtrips_aum_and_om() {
        let input = CString::new(r#"{"L":"cloudflare/@cf/google/gemma-4-26b-a4b-it","A":{"name":"CppTest","version":"0.1.0"}}"#).unwrap();
        let out_ptr = liate_aum_parse(input.as_ptr());
        let out_str = unsafe { CStr::from_ptr(out_ptr) }.to_str().unwrap().to_string();
        liate_rust_free_str(out_ptr);
        assert!(out_str.contains(r#""ok":true"#));
        assert!(out_str.contains("CppTest"));

        let redact_in = CString::new(r#"{"value":"Authorization: Bearer sk_live_secret123456","secrets":["sk_live_secret123456"]}"#).unwrap();
        let red_ptr = liate_om_redact_secrets(redact_in.as_ptr());
        let red_str = unsafe { CStr::from_ptr(red_ptr) }.to_str().unwrap().to_string();
        liate_rust_free_str(red_ptr);
        assert!(red_str.contains(r#""ok":true"#));
        assert!(!red_str.contains("sk_live_secret123456"));
    }
}
