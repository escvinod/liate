use serde_json::Value;

/// Extracts a valid JSON object or array from raw LLM text, stripping markdown fences
/// or surrounding prose via balanced-brace scanning cleanly without regex backtracking.
pub fn extract_json_payload(raw: &str) -> Result<Value, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Empty structured output response".to_string());
    }

    if let Ok(direct) = serde_json::from_str::<Value>(trimmed)
        && (direct.is_object() || direct.is_array())
    {
        return Ok(direct);
    }

    // Strip markdown ```json ... ``` fences if present
    if let Some(fence_start) = trimmed.find("```") {
        let after_open = &trimmed[fence_start + 3..];
        let after_lang = after_open.find('\n').map(|idx| &after_open[idx + 1..]).unwrap_or(after_open);
        if let Some(fence_end) = after_lang.rfind("```") {
            let candidate = after_lang[..fence_end].trim();
            if let Ok(v) = serde_json::from_str::<Value>(candidate) {
                return Ok(v);
            }
        }
    }

    // Balanced brace / bracket scan
    for (start_idx, ch) in trimmed.char_indices() {
        if ch != '{' && ch != '[' {
            continue;
        }
        let close_ch = if ch == '{' { '}' } else { ']' };
        let mut depth = 0i32;
        let mut in_string = false;
        let mut escaped = false;

        for (rel_idx, c) in trimmed[start_idx..].char_indices() {
            if in_string {
                if escaped {
                    escaped = false;
                } else if c == '\\' {
                    escaped = true;
                } else if c == '"' {
                    in_string = false;
                }
                continue;
            }
            if c == '"' {
                in_string = true;
            } else if c == ch {
                depth += 1;
            } else if c == close_ch {
                depth -= 1;
                if depth == 0 {
                    let slice = &trimmed[start_idx..=start_idx + rel_idx];
                    if let Ok(parsed) = serde_json::from_str::<Value>(slice) {
                        return Ok(parsed);
                    }
                    break;
                }
            }
        }
    }

    Err("No valid JSON object or array found in structured output.".to_string())
}
