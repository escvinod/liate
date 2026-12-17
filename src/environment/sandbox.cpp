#include "liate/env.hpp"

#include <algorithm>
#include <cctype>

namespace liate {

namespace {

std::string to_lower_copy(std::string_view s) {
  std::string out(s);
  std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return out;
}

std::string trim_copy(std::string_view s) {
  size_t start = 0;
  while (start < s.size() && std::isspace(static_cast<unsigned char>(s[start]))) ++start;
  size_t end = s.size();
  while (end > start && std::isspace(static_cast<unsigned char>(s[end - 1]))) --end;
  return std::string(s.substr(start, end - start));
}

std::string normalize_slashes(std::string_view raw) {
  std::string trimmed = trim_copy(raw);
  std::string out;
  out.reserve(trimmed.size());
  bool prev_slash = false;
  for (char c : trimmed) {
    char mapped = (c == '\\') ? '/' : c;
    if (mapped == '/') {
      if (!prev_slash) out.push_back('/');
      prev_slash = true;
    } else {
      out.push_back(mapped);
      prev_slash = false;
    }
  }
  while (out.size() > 1 && out.back() == '/') {
    out.pop_back();
  }
  return out;
}

bool is_sensitive_normalized_path(std::string_view norm_lower) {
  size_t slash = norm_lower.rfind('/');
  std::string_view base = (slash == std::string_view::npos) ? norm_lower : norm_lower.substr(slash + 1);

  static constexpr std::string_view kSensitiveNames[] = {
      ".env", ".npmrc", ".netrc", ".git-credentials", "id_rsa", "id_ed25519", "id_dsa", "id_ecdsa"};
  for (auto name : kSensitiveNames) {
    if (base == name) return true;
  }
  if (base.starts_with(".env.")) return true;

  for (std::string_view ext : {".pem", ".key", ".p12", ".pfx"}) {
    if (base.size() > ext.size() && base.ends_with(ext)) return true;
  }

  if (norm_lower.find("/.ssh/") != std::string_view::npos || norm_lower.ends_with("/.git/config")) {
    return true;
  }

  for (std::string_view liate_secret :
       {"/.liate/.env", "/.liate/config.json", "/.liate/config.env", "/.liate/mcp.json"}) {
    if (norm_lower.find(liate_secret) != std::string_view::npos || norm_lower == liate_secret.substr(1)) {
      return true;
    }
  }
  return false;
}

bool matches_prefix_rule(std::string_view norm_lower, std::string_view raw_rule) {
  std::string rule = to_lower_copy(normalize_slashes(raw_rule));
  if (rule.empty()) return false;
  if (norm_lower == rule) return true;
  if (norm_lower.starts_with(rule + "/")) return true;
  if (norm_lower.ends_with("/" + rule)) return true;
  if (norm_lower.find("/" + rule + "/") != std::string_view::npos) return true;
  return false;
}

std::expected<std::string, EnvError> extract_url_hostname(std::string_view raw_url) {
  std::string url = trim_copy(raw_url);
  size_t scheme_pos = url.find("://");
  if (scheme_pos == std::string::npos || scheme_pos == 0) {
    return std::unexpected(EnvError{"Layer [E] Sandbox Violation: Invalid URL '" + std::string(raw_url) + "'."});
  }
  std::string_view rest(url);
  rest.remove_prefix(scheme_pos + 3);
  size_t end_host = rest.find_first_of("/?#");
  if (end_host != std::string_view::npos) {
    rest = rest.substr(0, end_host);
  }
  size_t at_pos = rest.rfind('@');
  if (at_pos != std::string_view::npos) {
    rest = rest.substr(at_pos + 1);
  }
  if (rest.empty()) {
    return std::unexpected(EnvError{"Layer [E] Sandbox Violation: Invalid URL '" + std::string(raw_url) + "'."});
  }
  if (rest.front() == '[') {
    size_t close = rest.find(']');
    if (close == std::string_view::npos) {
      return std::unexpected(EnvError{"Layer [E] Sandbox Violation: Invalid IPv6 host in URL."});
    }
    return to_lower_copy(rest.substr(1, close - 1));
  }
  size_t colon = rest.find(':');
  if (colon != std::string_view::npos) {
    rest = rest.substr(0, colon);
  }
  return to_lower_copy(rest);
}

}  // namespace

SandboxConfig SandboxGuard::create_from_env(const std::map<std::string, std::string>& resolved_env,
                                            const SandboxConfig& overrides) {
  SandboxConfig cfg = overrides;
  cfg.env = resolved_env;

  auto get_flag = [&](std::string_view key) -> std::string {
    auto it = resolved_env.find(std::string(key));
    if (it != resolved_env.end()) return to_lower_copy(it->second);
    return "";
  };

  if (cfg.read_only_fs && get_flag("LIATE_FS_ALLOW_WRITE") == "true") {
    cfg.read_only_fs = false;
  }
  if (!cfg.deny_fs && get_flag("LIATE_FS_DENY") == "true") {
    cfg.deny_fs = true;
  }
  if (cfg.allowed_paths.empty()) {
    auto it = resolved_env.find("LIATE_FS_ALLOWED_PATHS");
    if (it != resolved_env.end() && !it->second.empty()) {
      size_t start = 0;
      while (start < it->second.size()) {
        size_t comma = it->second.find(',', start);
        std::string item = trim_copy(
            comma == std::string::npos ? std::string_view(it->second).substr(start)
                                       : std::string_view(it->second).substr(start, comma - start));
        if (!item.empty()) cfg.allowed_paths.push_back(std::move(item));
        if (comma == std::string::npos) break;
        start = comma + 1;
      }
    }
  }
  return cfg;
}

std::expected<void, EnvError> SandboxGuard::assert_network_allowed(std::string_view target_url,
                                                                   const SandboxConfig& sandbox) {
  if (sandbox.deny_network) {
    return std::unexpected(
        EnvError{"Layer [E] Sandbox Violation: Network access is disabled (blocked " + std::string(target_url) + ")."});
  }
  if (!sandbox.allowed_domains.empty()) {
    auto host_res = extract_url_hostname(target_url);
    if (!host_res) return std::unexpected(host_res.error());
    const std::string& hostname = *host_res;
    bool allowed = false;
    for (const auto& domain : sandbox.allowed_domains) {
      std::string clean = to_lower_copy(trim_copy(domain));
      if (!clean.empty() && (hostname == clean || hostname.ends_with("." + clean))) {
        allowed = true;
        break;
      }
    }
    if (!allowed) {
      return std::unexpected(
          EnvError{"Layer [E] Sandbox Violation: Domain '" + hostname + "' is not in allowed_domains."});
    }
  }
  return {};
}

std::expected<void, EnvError> SandboxGuard::assert_path_allowed(std::string_view target_path,
                                                                AccessMode mode,
                                                                const SandboxConfig& sandbox) {
  if (sandbox.deny_fs) {
    return std::unexpected(EnvError{"Layer [E] Sandbox Violation: Filesystem access is disabled (blocked '" +
                                    std::string(target_path) + "')."});
  }
  if (mode == AccessMode::Write && sandbox.read_only_fs) {
    return std::unexpected(EnvError{"Layer [E] Sandbox Violation: Filesystem writes are disabled in read-only mode (blocked '" +
                                    std::string(target_path) + "')."});
  }

  std::string norm = normalize_slashes(target_path);
  std::string norm_lower = to_lower_copy(norm);
  if (norm.empty()) {
    return std::unexpected(EnvError{"Layer [E] Sandbox Violation: Target path cannot be empty."});
  }

  if (!sandbox.allow_sensitive_files && is_sensitive_normalized_path(norm_lower)) {
    return std::unexpected(EnvError{"Layer [E] Sandbox Violation: Sensitive file access denied ('" +
                                    std::string(target_path) + "')."});
  }

  for (const auto& denied : sandbox.denied_paths) {
    if (matches_prefix_rule(norm_lower, denied)) {
      return std::unexpected(EnvError{"Layer [E] Sandbox Violation: Path '" + std::string(target_path) +
                                      "' matches denied_paths rule '" + denied + "'."});
    }
  }

  if (!sandbox.allowed_paths.empty()) {
    bool ok = false;
    for (const auto& allowed : sandbox.allowed_paths) {
      if (matches_prefix_rule(norm_lower, allowed)) {
        ok = true;
        break;
      }
    }
    if (!ok) {
      return std::unexpected(
          EnvError{"Layer [E] Sandbox Violation: Path '" + std::string(target_path) + "' is outside allowed_paths."});
    }
  }
  return {};
}

}  // namespace liate
