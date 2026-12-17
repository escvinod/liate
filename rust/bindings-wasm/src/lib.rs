use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::slice;

#[derive(Serialize)]
struct BridgeResponse {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn pack_response(resp: BridgeResponse) -> u64 {
    let bytes = serde_json::to_vec(&resp).unwrap_or_else(|_| b"{\"ok\":false,\"error\":\"Serialization failed\"}".to_vec());
    let len = bytes.len();
    let ptr = alloc(len);
    unsafe {
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, len);
    }
    ((ptr as usize as u64) << 32) | (len as u64)
}

fn read_input_str(ptr: *const u8, len: usize) -> Result<String, String> {
    if ptr.is_null() && len > 0 {
        return Err("Null pointer passed to Liate WASM bridge".to_string());
    }
    let slice = unsafe { slice::from_raw_parts(ptr, len) };
    std::str::from_utf8(slice)
        .map(ToString::to_string)
        .map_err(|e| format!("Invalid UTF-8 input: {e}"))
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc(size: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(size.max(1));
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[unsafe(no_mangle)]
pub extern "C" fn dealloc(ptr: *mut u8, capacity: usize) {
    if !ptr.is_null() && capacity > 0 {
        unsafe {
            let _ = Vec::from_raw_parts(ptr, 0, capacity);
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn aum_parse(ptr: *const u8, len: usize) -> u64 {
    let out = match read_input_str(ptr, len) {
        Ok(src) => match liate_aum::parse_module_str(&src) {
            Ok(data) => BridgeResponse { ok: true, data: Some(data), error: None },
            Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
        },
        Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
    };
    pack_response(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn aum_normalize(ptr: *const u8, len: usize) -> u64 {
    let out = match read_input_str(ptr, len) {
        Ok(src) => match serde_json::from_str::<Value>(&src) {
            Ok(val) => BridgeResponse {
                ok: true,
                data: Some(liate_aum::normalize_module(val)),
                error: None,
            },
            Err(e) => BridgeResponse { ok: false, data: None, error: Some(format!("Invalid JSON: {e}")) },
        },
        Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
    };
    pack_response(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn aum_resolve_env(ptr: *const u8, len: usize) -> u64 {
    let out = match read_input_str(ptr, len) {
        Ok(src) => match serde_json::from_str::<Value>(&src) {
            Ok(val) => {
                let module = val.get("module").cloned().unwrap_or(Value::Null);
                let env_map: HashMap<String, String> = val
                    .get("env")
                    .and_then(|e| e.as_object())
                    .map(|m| {
                        m.iter()
                            .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                            .collect()
                    })
                    .unwrap_or_default();
                BridgeResponse {
                    ok: true,
                    data: Some(liate_aum::resolve_environment(module, &env_map)),
                    error: None,
                }
            }
            Err(e) => BridgeResponse { ok: false, data: None, error: Some(format!("Invalid JSON: {e}")) },
        },
        Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
    };
    pack_response(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn aum_validate_dag(ptr: *const u8, len: usize) -> u64 {
    let out = match read_input_str(ptr, len) {
        Ok(src) => match serde_json::from_str::<Value>(&src) {
            Ok(val) => match liate_aum::validate_dag(&val) {
                Ok(topo) => BridgeResponse {
                    ok: true,
                    data: serde_json::to_value(topo).ok(),
                    error: None,
                },
                Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
            },
            Err(e) => BridgeResponse { ok: false, data: None, error: Some(format!("Invalid JSON: {e}")) },
        },
        Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
    };
    pack_response(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn om_prepare_run(ptr: *const u8, len: usize) -> u64 {
    let out = match read_input_str(ptr, len) {
        Ok(src) => match serde_json::from_str::<Value>(&src) {
            Ok(val) => {
                let spec = val.get("spec").cloned().unwrap_or(Value::Null);
                let tag = val.get("modelTag").and_then(|v| v.as_str());
                let env_map: HashMap<String, String> = val
                    .get("env")
                    .and_then(|e| e.as_object())
                    .map(|m| {
                        m.iter()
                            .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                            .collect()
                    })
                    .unwrap_or_default();
                match liate_om::prepare_run_plan(spec, &env_map, tag) {
                    Ok(plan) => BridgeResponse {
                        ok: true,
                        data: serde_json::to_value(plan).ok(),
                        error: None,
                    },
                    Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
                }
            }
            Err(e) => BridgeResponse { ok: false, data: None, error: Some(format!("Invalid JSON: {e}")) },
        },
        Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
    };
    pack_response(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn om_redact_secrets(ptr: *const u8, len: usize) -> u64 {
    let out = match read_input_str(ptr, len) {
        Ok(src) => match serde_json::from_str::<Value>(&src) {
            Ok(val) => {
                let secrets: Vec<String> = val
                    .get("secrets")
                    .and_then(|s| s.as_array())
                    .map(|arr| arr.iter().filter_map(|v| v.as_str().map(ToString::to_string)).collect())
                    .unwrap_or_default();
                let target = val.get("value").cloned().unwrap_or(Value::Null);
                BridgeResponse {
                    ok: true,
                    data: Some(liate_om::redact_value(&target, &secrets)),
                    error: None,
                }
            }
            Err(e) => BridgeResponse { ok: false, data: None, error: Some(format!("Invalid JSON: {e}")) },
        },
        Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
    };
    pack_response(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn om_extract_json(ptr: *const u8, len: usize) -> u64 {
    let out = match read_input_str(ptr, len) {
        Ok(src) => match liate_om::extract_json_payload(&src) {
            Ok(parsed) => BridgeResponse { ok: true, data: Some(parsed), error: None },
            Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
        },
        Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
    };
    pack_response(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn aum_parse_semver(ptr: *const u8, len: usize) -> u64 {
    let out = match read_input_str(ptr, len) {
        Ok(ver) => BridgeResponse {
            ok: true,
            data: liate_aum::parse_semver(&ver).and_then(|p| serde_json::to_value(p).ok()),
            error: None,
        },
        Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
    };
    pack_response(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn aum_compare_semver(ptr: *const u8, len: usize) -> u64 {
    let out = match read_input_str(ptr, len) {
        Ok(src) => match serde_json::from_str::<Value>(&src) {
            Ok(val) => {
                let a = val.get("a").and_then(|v| v.as_str()).unwrap_or("");
                let b = val.get("b").and_then(|v| v.as_str()).unwrap_or("");
                match liate_aum::compare_semver(a, b) {
                    Ok(cmp) => BridgeResponse {
                        ok: true,
                        data: Some(Value::Number(cmp.into())),
                        error: None,
                    },
                    Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
                }
            }
            Err(e) => BridgeResponse { ok: false, data: None, error: Some(format!("Invalid JSON: {e}")) },
        },
        Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
    };
    pack_response(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn aum_satisfies_range(ptr: *const u8, len: usize) -> u64 {
    let out = match read_input_str(ptr, len) {
        Ok(src) => match serde_json::from_str::<Value>(&src) {
            Ok(val) => {
                let current = val.get("current").and_then(|v| v.as_str()).unwrap_or("");
                let range = val.get("range").and_then(|v| v.as_str()).unwrap_or("");
                match liate_aum::satisfies_version_range(current, range) {
                    Ok(ok) => BridgeResponse { ok: true, data: Some(Value::Bool(ok)), error: None },
                    Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
                }
            }
            Err(e) => BridgeResponse { ok: false, data: None, error: Some(format!("Invalid JSON: {e}")) },
        },
        Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
    };
    pack_response(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn aum_assert_min_version(ptr: *const u8, len: usize) -> u64 {
    let out = match read_input_str(ptr, len) {
        Ok(src) => match serde_json::from_str::<Value>(&src) {
            Ok(val) => {
                let requirement = val.get("requirement").and_then(|v| v.as_str()).unwrap_or("");
                let subject = val.get("subject").and_then(|v| v.as_str()).unwrap_or("agent");
                let current = val
                    .get("current")
                    .and_then(|v| v.as_str())
                    .unwrap_or(liate_aum::CURRENT_VERSION);
                match liate_aum::assert_min_version_against(requirement, subject, current) {
                    Ok(()) => BridgeResponse { ok: true, data: Some(Value::Bool(true)), error: None },
                    Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
                }
            }
            Err(e) => BridgeResponse { ok: false, data: None, error: Some(format!("Invalid JSON: {e}")) },
        },
        Err(e) => BridgeResponse { ok: false, data: None, error: Some(e) },
    };
    pack_response(out)
}
