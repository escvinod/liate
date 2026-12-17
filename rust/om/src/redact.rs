use serde_json::{Map, Value};

pub fn mask_secret_value(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "[REDACTED]".to_string();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "***".to_string();
    }
    let head: String = chars[..4].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}***{tail}")
}

fn scrub_token_prefixes(input: &str) -> String {
    let mut out = input.to_string();
    // Redact every Bearer <token> occurrence globally (case-insensitive)
    let mut bearer_from = 0usize;
    while bearer_from < out.len() {
        let lower_tail = out[bearer_from..].to_ascii_lowercase();
        let Some(rel) = lower_tail.find("bearer ") else {
            break;
        };
        let pos = bearer_from + rel;
        let mut idx = pos + 7;
        let bytes = out.as_bytes();
        while idx < bytes.len() && bytes[idx].is_ascii_whitespace() {
            idx += 1;
        }
        let start = idx;
        while idx < bytes.len() && !bytes[idx].is_ascii_whitespace() && bytes[idx] != b'"' && bytes[idx] != b'\'' {
            idx += 1;
        }
        if idx - start >= 6 {
            let masked = mask_secret_value(&out[start..idx]);
            let replacement = format!("Bearer {masked}");
            let rep_len = replacement.len();
            out.replace_range(pos..idx, &replacement);
            bearer_from = pos + rep_len;
        } else {
            bearer_from = idx.max(pos + 7);
        }
    }

    for prefix in ["sk_", "sk-", "pk_", "pk-", "am_", "nt_live_", "nsk_live_", "vck_"] {
        let mut search_from = 0usize;
        while let Some(rel) = out[search_from..].find(prefix) {
            let start = search_from + rel;
            let bytes = out.as_bytes();
            let mut end = start + prefix.len();
            while end < bytes.len()
                && (bytes[end].is_ascii_alphanumeric() || bytes[end] == b'_' || bytes[end] == b'-' || bytes[end] == b'.')
            {
                end += 1;
            }
            if end - start >= 10 {
                let masked = mask_secret_value(&out[start..end]);
                out.replace_range(start..end, &masked);
                search_from = start + masked.len();
            } else {
                search_from = end;
            }
        }
    }

    out
}

pub fn redact_string(text: &str, secret_values: &[String]) -> String {
    let mut out = text.to_string();
    for secret in secret_values {
        if secret.len() >= 6 && out.contains(secret.as_str()) {
            let masked = mask_secret_value(secret);
            out = out.replace(secret.as_str(), &masked);
        }
    }
    scrub_token_prefixes(&out)
}

pub fn redact_value(val: &Value, secret_values: &[String]) -> Value {
    match val {
        Value::String(s) => Value::String(redact_string(s, secret_values)),
        Value::Array(arr) => Value::Array(arr.iter().map(|v| redact_value(v, secret_values)).collect()),
        Value::Object(map) => {
            let mut out = Map::new();
            for (k, v) in map {
                let kl = k.to_ascii_lowercase();
                let is_sensitive_key = kl == "authorization"
                    || kl == "auth"
                    || kl == "x-api-key"
                    || kl.ends_with("api_key")
                    || kl.ends_with("api-key")
                    || kl.ends_with("apikey")
                    || kl.ends_with("token")
                    || kl.ends_with("secret")
                    || kl.ends_with("password")
                    || kl.ends_with("passwd")
                    || kl.ends_with("credential")
                    || kl.ends_with("private_key")
                    || kl.ends_with("private-key")
                    || kl.ends_with("subscription_key")
                    || kl.ends_with("subscription-key");
                if is_sensitive_key {
                    let masked = v.as_str().map(mask_secret_value).unwrap_or_else(|| "[REDACTED]".to_string());
                    out.insert(k.clone(), Value::String(masked));
                } else {
                    out.insert(k.clone(), redact_value(v, secret_values));
                }
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}
