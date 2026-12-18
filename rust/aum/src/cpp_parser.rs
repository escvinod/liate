use serde_json::{Map, Value};

#[derive(Debug, Clone)]
pub enum CppAstParseError {
    NoAgentClassFound,
    Syntax(String),
}

fn strip_cpp_comments(src: &str) -> String {
    let bytes = src.as_bytes();
    let mut out = String::with_capacity(src.len());
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            out.push('"');
            i += 1;
            while i < bytes.len() {
                let c = bytes[i];
                out.push(c as char);
                i += 1;
                if c == b'\\' && i < bytes.len() {
                    out.push(bytes[i] as char);
                    i += 1;
                } else if c == b'"' {
                    break;
                }
            }
            continue;
        }
        if b == b'\'' {
            out.push('\'');
            i += 1;
            while i < bytes.len() {
                let c = bytes[i];
                out.push(c as char);
                i += 1;
                if c == b'\\' && i < bytes.len() {
                    out.push(bytes[i] as char);
                    i += 1;
                } else if c == b'\'' {
                    break;
                }
            }
            continue;
        }
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            out.push('\n');
            continue;
        }
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
            out.push(' ');
            continue;
        }
        out.push(b as char);
        i += 1;
    }
    out
}

fn find_matching_brace(s: &str, open_idx: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut depth = 0usize;
    let mut i = open_idx;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            i += 1;
            while i < bytes.len() {
                let c = bytes[i];
                i += 1;
                if c == b'\\' {
                    i += 1;
                } else if c == b'"' {
                    break;
                }
            }
            continue;
        }
        if b == b'{' {
            depth += 1;
        } else if b == b'}' {
            depth -= 1;
            if depth == 0 {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

fn extract_agent_class_body(cleaned: &str) -> Result<(String, String), CppAstParseError> {
    let mut search_from = 0usize;
    while let Some(rel) = cleaned[search_from..].find("class ") {
        let start = search_from + rel + 6;
        let tail = &cleaned[start..];
        let Some(open_brace_rel) = tail.find('{') else {
            break;
        };
        let header = tail[..open_brace_rel].trim();
        let class_name = header
            .split(|c: char| c.is_whitespace() || c == ':')
            .find(|tok| !tok.is_empty())
            .unwrap_or("CppAgent")
            .to_string();

        if header.contains("liate::Agent") || header.contains(": public Agent") || header.contains("public Agent") {
            let open_abs = start + open_brace_rel;
            let close_abs = find_matching_brace(cleaned, open_abs)
                .ok_or_else(|| CppAstParseError::Syntax("Unclosed C++ agent class brace".to_string()))?;
            return Ok((class_name, cleaned[open_abs + 1..close_abs].to_string()));
        }
        search_from = start;
    }
    Err(CppAstParseError::NoAgentClassFound)
}

fn split_top_level(s: &str, delim: char) -> Vec<String> {
    let mut parts = Vec::new();
    let bytes = s.as_bytes();
    let mut depth_brace = 0usize;
    let mut depth_paren = 0usize;
    let mut start = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            i += 1;
            while i < bytes.len() {
                let c = bytes[i];
                i += 1;
                if c == b'\\' {
                    i += 1;
                } else if c == b'"' {
                    break;
                }
            }
            continue;
        }
        match b {
            b'{' => depth_brace += 1,
            b'}' => depth_brace = depth_brace.saturating_sub(1),
            b'(' => depth_paren += 1,
            b')' => depth_paren = depth_paren.saturating_sub(1),
            _ if b as char == delim && depth_brace == 0 && depth_paren == 0 => {
                let piece = s[start..i].trim();
                if !piece.is_empty() {
                    parts.push(piece.to_string());
                }
                start = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    let tail = s[start..].trim();
    if !tail.is_empty() {
        parts.push(tail.to_string());
    }
    parts
}

fn parse_cpp_strings(raw: &str) -> Option<String> {
    let s = raw.trim();
    if !s.starts_with('"') {
        return None;
    }
    let bytes = s.as_bytes();
    let mut out = String::new();
    let mut i = 0usize;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        if bytes[i] != b'"' {
            return None;
        }
        i += 1;
        while i < bytes.len() {
            let c = bytes[i];
            i += 1;
            if c == b'\\' && i < bytes.len() {
                let esc = bytes[i];
                i += 1;
                match esc {
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    other => out.push(other as char),
                }
            } else if c == b'"' {
                break;
            } else {
                out.push(c as char);
            }
        }
    }
    Some(out)
}

fn parse_cpp_expr(raw: &str) -> Value {
    let s = raw.trim();
    if let Some(str_val) = parse_cpp_strings(s) {
        return Value::String(str_val);
    }
    if s == "true" {
        return Value::Bool(true);
    }
    if s == "false" {
        return Value::Bool(false);
    }
    if let Ok(n) = s.parse::<i64>() {
        return serde_json::json!(n);
    }
    if s.starts_with('{') && s.ends_with('}') {
        let inner = s[1..s.len() - 1].trim();
        if inner.is_empty() {
            return Value::Object(Map::new());
        }
        let items = split_top_level(inner, ',');
        // Case 1: designated initializers `{ .name = "...", .max_steps = 5 }`
        if items.iter().all(|it| it.trim_start().starts_with('.')) {
            let mut obj = Map::new();
            for it in items {
                let clean = it.trim().trim_start_matches('.');
                if let Some((k, v)) = clean.split_once('=') {
                    let key = match k.trim() {
                        "max_steps" => "maxSteps",
                        other => other,
                    };
                    obj.insert(key.to_string(), parse_cpp_expr(v));
                }
            }
            return Value::Object(obj);
        }
        // Case 2: std::map pairs `{{"k", "v"}, {"k2", "v2"}}`
        if items.iter().all(|it| {
            let t = it.trim();
            t.starts_with('{') && t.ends_with('}')
        }) {
            let mut obj = Map::new();
            let mut all_pairs = true;
            for it in &items {
                let t = it.trim();
                let pair = split_top_level(&t[1..t.len() - 1], ',');
                if pair.len() == 2 {
                    if let Value::String(k) = parse_cpp_expr(&pair[0]) {
                        obj.insert(k, parse_cpp_expr(&pair[1]));
                        continue;
                    }
                }
                all_pairs = false;
                break;
            }
            if all_pairs {
                return Value::Object(obj);
            }
        }
        // Case 3: array literal `{"builtin:math", "builtin:datetime"}`
        return Value::Array(items.iter().map(|it| parse_cpp_expr(it)).collect());
    }
    Value::String(s.to_string())
}

fn find_lhs_assignment(stmt: &str) -> Option<(&str, &str)> {
    let bytes = stmt.as_bytes();
    let mut depth_brace = 0usize;
    let mut depth_paren = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            i += 1;
            while i < bytes.len() {
                let c = bytes[i];
                i += 1;
                if c == b'\\' {
                    i += 1;
                } else if c == b'"' {
                    break;
                }
            }
            continue;
        }
        match b {
            b'{' => depth_brace += 1,
            b'}' => depth_brace = depth_brace.saturating_sub(1),
            b'(' => depth_paren += 1,
            b')' => depth_paren = depth_paren.saturating_sub(1),
            b'=' if depth_brace == 0 && depth_paren == 0 => {
                if bytes.get(i + 1) != Some(&b'=') {
                    return Some((stmt[..i].trim(), stmt[i + 1..].trim()));
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

/// Parses declarative C++ OOP Agent class (`class MyAgent : public liate::Agent`)
/// into normalized AUM Value without invoking a compiler.
pub fn parse_cpp_class_static(src: &str) -> Result<Value, CppAstParseError> {
    let cleaned = strip_cpp_comments(src);
    let (class_name, body) = extract_agent_class_body(&cleaned)?;

    let mut out = Map::new();
    let mut agent_obj = Map::new();
    agent_obj.insert("name".to_string(), Value::String(class_name));

    // Flatten constructor `{ ... }` blocks inside class body so member assignments inside constructors work identically
    let mut normalized_body = String::new();
    let bytes = body.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        let ch = bytes[i];
        if ch == b'"' {
            normalized_body.push('"');
            i += 1;
            while i < bytes.len() {
                let c = bytes[i];
                normalized_body.push(c as char);
                i += 1;
                if c == b'\\' && i < bytes.len() {
                    normalized_body.push(bytes[i] as char);
                    i += 1;
                } else if c == b'"' {
                    break;
                }
            }
            continue;
        }
        // Only unwrap function/constructor bodies `(...) { ... }`, never struct/map `= { ... }`
        if ch == b')' {
            normalized_body.push(')');
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            // Skip member initializer list `: base(...)` up to `{`
            if i < bytes.len() && bytes[i] == b':' {
                while i < bytes.len() && bytes[i] != b'{' {
                    i += 1;
                }
            }
            if i < bytes.len() && bytes[i] == b'{' {
                if let Some(close) = find_matching_brace(&body, i) {
                    normalized_body.push(';');
                    normalized_body.push_str(&body[i + 1..close]);
                    normalized_body.push(';');
                    i = close + 1;
                    continue;
                }
            }
            continue;
        }
        normalized_body.push(ch as char);
        i += 1;
    }

    for stmt in split_top_level(&normalized_body, ';') {
        let clean = stmt
            .trim()
            .trim_start_matches("public:")
            .trim_start_matches("private:")
            .trim_start_matches("protected:")
            .trim();
        let Some((lhs, rhs)) = find_lhs_assignment(clean) else {
            continue;
        };
        // Strip leading C++ type annotations if someone declared `std::string llm = "...";`
        let key = lhs.split_whitespace().last().unwrap_or(lhs).trim();
        let val = parse_cpp_expr(rhs);
        match key {
            "llm" | "L" | "LLM" => {
                out.insert("L".to_string(), val);
            }
            "llm_config" if !out.contains_key("L") => {
                out.insert("L".to_string(), val);
            }
            "integration" | "I" | "Integration" => {
                out.insert("I".to_string(), val);
            }
            "agent" | "A" | "Agent" => {
                if let Value::Object(m) = val {
                    for (ak, av) in m {
                        agent_obj.insert(ak, av);
                    }
                } else {
                    out.insert("A".to_string(), val);
                }
            }
            "tools" | "T" | "Tools" => {
                out.insert("T".to_string(), val);
            }
            "raw_tools" if !out.contains_key("T") => {
                out.insert("T".to_string(), val);
            }
            "environment" | "E" | "Environment" => {
                out.insert("E".to_string(), val);
            }
            "agent.name" => {
                agent_obj.insert("name".to_string(), val);
            }
            "agent.version" => {
                agent_obj.insert("version".to_string(), val);
            }
            "agent.intent" => {
                agent_obj.insert("intent".to_string(), val);
            }
            "agent.max_steps" => {
                agent_obj.insert("maxSteps".to_string(), val);
            }
            "agent.skills" => {
                agent_obj.insert("skills".to_string(), val);
            }
            "agent.strategy" => {
                agent_obj.insert("strategy".to_string(), val);
            }
            _ => {}
        }
    }

    if !out.contains_key("A") {
        out.insert("A".to_string(), Value::Object(agent_obj));
    }
    Ok(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cpp_oop_agent_class_statically() {
        let src = r#"
        #include "liate/agent.hpp"
        class OpsAnalystAgent : public liate::Agent {
         public:
          OpsAnalystAgent() {
            llm = "sarvam/sarvam-105b";
            integration = {{"memory", ":memory:"}};
            agent = {
                .name = "OpsAnalystCppAgent",
                .version = "0.6.0",
                .intent = "Part 1 " "Part 2",
                .max_steps = 5,
                .strategy = "codeact",
            };
            tools = {"builtin:math", "builtin:datetime"};
            environment = {{"SARVAM_API_KEY", "$SARVAM_API_KEY"}};
          }
        };
        "#;
        let parsed = parse_cpp_class_static(src).unwrap();
        assert_eq!(parsed["L"], "sarvam/sarvam-105b");
        assert_eq!(parsed["I"]["memory"], ":memory:");
        assert_eq!(parsed["A"]["name"], "OpsAnalystCppAgent");
        assert_eq!(parsed["A"]["intent"], "Part 1 Part 2");
        assert_eq!(parsed["A"]["maxSteps"], 5);
        assert_eq!(parsed["A"]["strategy"], "codeact");
        assert_eq!(parsed["T"][0], "builtin:math");
        assert_eq!(parsed["E"]["SARVAM_API_KEY"], "$SARVAM_API_KEY");
    }
}
