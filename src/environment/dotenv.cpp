#include "liate/agent.hpp"
#include "liate/env.hpp"

#include <cctype>
#include <cstdlib>
#include <fstream>
#include <sstream>

#ifdef _WIN32
extern char** _environ;
#else
extern char** environ;
#endif

namespace liate {

namespace fs = std::filesystem;

namespace {

std::string trim_ws(std::string_view s) {
  size_t a = 0;
  while (a < s.size() && (s[a] == ' ' || s[a] == '\t' || s[a] == '\r' || s[a] == '\n')) ++a;
  size_t b = s.size();
  while (b > a && (s[b - 1] == ' ' || s[b - 1] == '\t' || s[b - 1] == '\r' || s[b - 1] == '\n')) --b;
  return std::string(s.substr(a, b - a));
}

std::string strip_wrapping_quotes(std::string_view s) {
  std::string out = trim_ws(s);
  if (out.size() >= 2 && ((out.front() == '"' && out.back() == '"') || (out.front() == '\'' && out.back() == '\''))) {
    return out.substr(1, out.size() - 2);
  }
  return out;
}

void set_os_env_if_missing(const std::string& key, const std::string& value) {
  if (key.empty() || std::getenv(key.c_str()) != nullptr) return;
#ifdef _WIN32
  _putenv_s(key.c_str(), value.c_str());
#else
  setenv(key.c_str(), value.c_str(), 0);
#endif
}

std::string read_file_if_exists(const fs::path& p) {
  std::error_code ec;
  if (!fs::exists(p, ec) || !fs::is_regular_file(p, ec)) return "";
  std::ifstream ifs(p, std::ios::binary);
  if (!ifs) return "";
  std::ostringstream oss;
  oss << ifs.rdbuf();
  return oss.str();
}

}  // namespace

std::map<std::string, std::string> DotenvLoader::process_env() {
  std::map<std::string, std::string> out;
#ifdef _WIN32
  char** envp = _environ;
#else
  char** envp = environ;
#endif
  if (!envp) return out;
  for (size_t i = 0; envp[i] != nullptr; ++i) {
    std::string_view entry(envp[i]);
    size_t eq = entry.find('=');
    if (eq == std::string_view::npos || eq == 0) continue;
    out.insert_or_assign(std::string(entry.substr(0, eq)), std::string(entry.substr(eq + 1)));
  }
  return out;
}

std::map<std::string, std::string> DotenvLoader::parse_dotenv_content(std::string_view content) {
  std::map<std::string, std::string> parsed;
  size_t pos = 0;
  while (pos < content.size()) {
    size_t nl = content.find('\n', pos);
    std::string_view line =
        (nl == std::string_view::npos) ? content.substr(pos) : content.substr(pos, nl - pos);
    pos = (nl == std::string_view::npos) ? content.size() : nl + 1;

    std::string trimmed = trim_ws(line);
    if (trimmed.empty() || trimmed.front() == '#') continue;
    if (trimmed.rfind("export ", 0) == 0) trimmed = trim_ws(trimmed.substr(7));
    size_t eq = trimmed.find('=');
    if (eq == std::string::npos || eq == 0) continue;
    std::string key = trim_ws(trimmed.substr(0, eq));
    std::string val = strip_wrapping_quotes(trimmed.substr(eq + 1));
    if (!key.empty()) {
      parsed.try_emplace(std::move(key), std::move(val));
    }
  }
  return parsed;
}

std::map<std::string, std::string> DotenvLoader::load(const std::optional<fs::path>& target_path,
                                                      bool set_process_env) {
  std::map<std::string, std::string> merged = process_env();
  fs::path user_root = LiateFs::user_liate_root();

  // 1. Optional ~/.liate/config.json { "keys": { ... } }
  std::string config_raw = read_file_if_exists(user_root / "config.json");
  if (!config_raw.empty()) {
    if (auto parsed = Json::parse(config_raw); parsed && parsed->is_object()) {
      if (const Json* keys = parsed->find("keys"); keys && keys->is_object()) {
        for (const auto& [k, v] : keys->as_object()) {
          std::string s = v.is_string() ? v.as_string() : v.dump();
          merged.try_emplace(k, s);
          if (set_process_env) set_os_env_if_missing(k, s);
        }
      }
    }
  }

  // 2. Ordered .env candidate locations (matching TS loadEnvFiles precedence)
  std::error_code ec;
  fs::path cwd = fs::current_path(ec);
  std::vector<fs::path> candidates;
  if (!cwd.empty()) {
    candidates.push_back(cwd / ".env");
    candidates.push_back(cwd / ".env.local");
    candidates.push_back(LiateFs::workspace_liate_root(cwd) / ".env");
    if (cwd.has_parent_path()) {
      candidates.push_back(cwd.parent_path() / ".env");
      candidates.push_back(cwd.parent_path() / ".env.local");
    }
  }
  if (target_path.has_value() && !target_path->empty()) {
    fs::path dir = fs::is_directory(*target_path, ec) ? *target_path : target_path->parent_path();
    if (!dir.empty()) {
      candidates.push_back(dir / ".env");
      candidates.push_back(dir / ".env.local");
    }
  }
  candidates.push_back(user_root / ".env");
  candidates.push_back(user_root / "config.env");
  if (user_root.has_parent_path()) {
    candidates.push_back(user_root.parent_path() / ".env");
  }

  for (const auto& file : candidates) {
    std::string content = read_file_if_exists(file);
    if (content.empty()) continue;
    for (const auto& [k, v] : parse_dotenv_content(content)) {
      merged.try_emplace(k, v);
      if (set_process_env) set_os_env_if_missing(k, v);
    }
  }

  return merged;
}

std::expected<std::map<std::string, std::string>, EnvError> DotenvLoader::resolve(
    const std::map<std::string, std::string>& declared_env,
    const std::map<std::string, std::string>& system_env) {
  Json e_obj = Json::object();
  for (const auto& [k, v] : declared_env) {
    e_obj[k] = Json(v);
  }
  Json mod_obj = Json::object();
  mod_obj["E"] = std::move(e_obj);

  Json env_obj = Json::object();
  for (const auto& [k, v] : system_env) {
    env_obj[k] = Json(v);
  }

  Json payload = Json::object();
  payload["module"] = std::move(mod_obj);
  payload["env"] = std::move(env_obj);

  auto rust_res = RustBridge::aum_resolve_env(payload.dump());
  if (!rust_res) {
    return std::unexpected(EnvError{"[Liate Env Error]: Rust AUM env resolution failed: " + rust_res.error().message});
  }

  auto parsed = Json::parse(*rust_res);
  if (!parsed) {
    return std::unexpected(EnvError{"[Liate Env Error]: Invalid JSON returned from Rust AUM resolve_env."});
  }

  std::map<std::string, std::string> out;
  const Json* data = parsed->find("data");
  const Json* resolved_e = data ? data->find("E") : nullptr;
  if (resolved_e && resolved_e->is_object()) {
    for (const auto& [k, v] : resolved_e->as_object()) {
      out.insert_or_assign(k, v.is_string() ? v.as_string() : v.dump());
    }
  }
  return out;
}

std::string DotenvLoader::mask_secret(std::string_view value) {
  if (value.size() <= 8) return "******";
  return std::string(value.substr(0, 4)) + "***" + std::string(value.substr(value.size() - 4));
}

LayerE::LayerE()
    : logger(std::make_shared<AgentLogger>(":memory:")),
      tracer(std::make_shared<Tracer>("liate")) {}

void LayerE::load_dotenv(const std::optional<fs::path>& target_path) {
  resolved_env = DotenvLoader::load(target_path, false);
}

SandboxConfig LayerE::create_sandbox(const std::map<std::string, std::string>& declared_env,
                                     const SandboxConfig& overrides) {
  if (resolved_env.empty()) {
    load_dotenv();
  }
  auto expanded = DotenvLoader::resolve(declared_env, resolved_env);
  std::map<std::string, std::string> combined = resolved_env;
  if (expanded) {
    for (const auto& [k, v] : *expanded) {
      combined.insert_or_assign(k, v);
      if (logger && v.size() >= 6) {
        logger->add_secret(v);
      }
    }
  }
  sandbox = SandboxGuard::create_from_env(combined, overrides);
  return sandbox;
}

}  // namespace liate
