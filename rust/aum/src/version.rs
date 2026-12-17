use serde::Serialize;
use std::cmp::Ordering;

pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SemVerParts {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub prerelease: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub build: Option<String>,
    pub raw: String,
}

fn is_numeric_ident(s: &str) -> bool {
    if s == "0" {
        return true;
    }
    let bytes = s.as_bytes();
    !bytes.is_empty() && bytes[0].is_ascii_digit() && bytes[0] != b'0' && bytes.iter().all(u8::is_ascii_digit)
}

fn is_non_negative_no_leading_zero(s: &str) -> bool {
    is_numeric_ident(s)
}

pub fn parse_semver(version: &str) -> Option<SemVerParts> {
    let trimmed = version.trim();
    if trimmed.is_empty() {
        return None;
    }
    let raw = trimmed.strip_prefix('v').unwrap_or(trimmed);

    let (without_build, build) = match raw.split_once('+') {
        Some((left, right)) if !right.is_empty() => (left, Some(right.to_string())),
        Some(_) => return None,
        None => (raw, None),
    };

    let (core, prerelease) = match without_build.split_once('-') {
        Some((left, right)) if !right.is_empty() => {
            let parts: Vec<String> = right.split('.').map(ToString::to_string).collect();
            for part in &parts {
                if part.is_empty()
                    || !part
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                {
                    return None;
                }
                if part.bytes().all(|b| b.is_ascii_digit()) && !is_numeric_ident(part) {
                    return None;
                }
            }
            (left, parts)
        }
        Some(_) => return None,
        None => (without_build, Vec::new()),
    };

    let mut nums = core.split('.');
    let maj_s = nums.next()?;
    let min_s = nums.next()?;
    let pat_s = nums.next()?;
    if nums.next().is_some() {
        return None;
    }
    if !is_non_negative_no_leading_zero(maj_s)
        || !is_non_negative_no_leading_zero(min_s)
        || !is_non_negative_no_leading_zero(pat_s)
    {
        return None;
    }

    Some(SemVerParts {
        major: maj_s.parse().ok()?,
        minor: min_s.parse().ok()?,
        patch: pat_s.parse().ok()?,
        prerelease,
        build,
        raw: raw.to_string(),
    })
}

pub fn compare_semver(a: &str, b: &str) -> Result<i8, String> {
    let pa = parse_semver(a).ok_or_else(|| format!("[Liate Version Error]: Invalid SemVer string '{a}'."))?;
    let pb = parse_semver(b).ok_or_else(|| format!("[Liate Version Error]: Invalid SemVer string '{b}'."))?;

    match (pa.major, pa.minor, pa.patch).cmp(&(pb.major, pb.minor, pb.patch)) {
        Ordering::Less => return Ok(-1),
        Ordering::Greater => return Ok(1),
        Ordering::Equal => {}
    }

    if pa.prerelease.is_empty() && pb.prerelease.is_empty() {
        return Ok(0);
    }
    if pa.prerelease.is_empty() {
        return Ok(1);
    }
    if pb.prerelease.is_empty() {
        return Ok(-1);
    }

    let count = pa.prerelease.len().max(pb.prerelease.len());
    for i in 0..count {
        match (pa.prerelease.get(i), pb.prerelease.get(i)) {
            (None, _) => return Ok(-1),
            (_, None) => return Ok(1),
            (Some(ai), Some(bi)) if ai == bi => continue,
            (Some(ai), Some(bi)) => {
                let a_num = is_numeric_ident(ai);
                let b_num = is_numeric_ident(bi);
                return Ok(match (a_num, b_num) {
                    (true, true) => {
                        let an: u64 = ai.parse().unwrap_or(0);
                        let bn: u64 = bi.parse().unwrap_or(0);
                        if an < bn { -1 } else { 1 }
                    }
                    (true, false) => -1,
                    (false, true) => 1,
                    (false, false) => {
                        if ai < bi { -1 } else { 1 }
                    }
                });
            }
        }
    }

    Ok(0)
}

fn matches_comparator_clause(current: &str, clause: &str) -> Result<bool, String> {
    let trimmed = clause.trim();
    let (op, target) = if let Some(rest) = trimmed.strip_prefix(">=") {
        (">=", rest.trim())
    } else if let Some(rest) = trimmed.strip_prefix("<=") {
        ("<=", rest.trim())
    } else if let Some(rest) = trimmed.strip_prefix('>') {
        (">", rest.trim())
    } else if let Some(rest) = trimmed.strip_prefix('<') {
        ("<", rest.trim())
    } else if let Some(rest) = trimmed.strip_prefix('=') {
        ("=", rest.trim())
    } else if let Some(rest) = trimmed.strip_prefix('^') {
        ("^", rest.trim())
    } else if let Some(rest) = trimmed.strip_prefix('~') {
        ("~", rest.trim())
    } else {
        ("=", trimmed)
    };

    let parsed_target = parse_semver(target).ok_or_else(|| {
        format!("[Liate Version Error]: Invalid SemVer in range clause '{clause}'.")
    })?;
    let cmp = compare_semver(current, &parsed_target.raw)?;

    match op {
        "=" => Ok(cmp == 0),
        ">=" => Ok(cmp >= 0),
        ">" => Ok(cmp > 0),
        "<=" => Ok(cmp <= 0),
        "<" => Ok(cmp < 0),
        "~" => {
            let upper = format!("{}.{}.0", parsed_target.major, parsed_target.minor + 1);
            Ok(cmp >= 0 && compare_semver(current, &upper)? < 0)
        }
        "^" => {
            let upper = if parsed_target.major > 0 {
                format!("{}.0.0", parsed_target.major + 1)
            } else if parsed_target.minor > 0 {
                format!("0.{}.0", parsed_target.minor + 1)
            } else {
                format!("0.0.{}", parsed_target.patch + 1)
            };
            Ok(cmp >= 0 && compare_semver(current, &upper)? < 0)
        }
        _ => Err(format!("[Liate Version Error]: Unsupported comparator '{op}'.")),
    }
}

pub fn satisfies_version_range(current: &str, range: &str) -> Result<bool, String> {
    let trimmed = range.trim();
    if trimmed.is_empty() {
        return Err("[Liate Version Error]: Version range cannot be empty.".to_string());
    }
    let clauses: Vec<&str> = trimmed
        .split(|c: char| c.is_whitespace() || c == ',')
        .filter(|s| !s.is_empty())
        .collect();
    if clauses.is_empty() {
        return Err("[Liate Version Error]: Version range cannot be empty.".to_string());
    }
    for clause in clauses {
        if !matches_comparator_clause(current, clause)? {
            return Ok(false);
        }
    }
    Ok(true)
}

pub fn assert_min_version(requirement: &str, subject: &str) -> Result<(), String> {
    assert_min_version_against(requirement, subject, CURRENT_VERSION)
}

pub fn assert_min_version_against(
    requirement: &str,
    subject: &str,
    current: &str,
) -> Result<(), String> {
    let trimmed = requirement.trim();
    if trimmed.is_empty() {
        return Err(format!(
            "[Liate Version Error]: Empty version requirement declared for {subject}."
        ));
    }
    let has_op_or_multi = trimmed.starts_with(">=")
        || trimmed.starts_with("<=")
        || trimmed.starts_with('>')
        || trimmed.starts_with('<')
        || trimmed.starts_with('=')
        || trimmed.starts_with('^')
        || trimmed.starts_with('~')
        || trimmed.chars().any(|c| c.is_whitespace() || c == ',');

    let ok = if has_op_or_multi {
        satisfies_version_range(current, trimmed)?
    } else {
        compare_semver(current, trimmed)? >= 0
    };

    if !ok {
        let req_str = if has_op_or_multi {
            trimmed.to_string()
        } else {
            format!(">={trimmed}")
        };
        return Err(format!(
            "[Liate Version Error]: {subject} requires @openliate/liate {req_str}, but runtime is v{current}."
        ));
    }
    Ok(())
}
