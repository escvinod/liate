#include "liate/agent.hpp"
#include "liate/runtime.hpp"

#include <chrono>
#include <filesystem>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

namespace fs = std::filesystem;

namespace {

void print_help() {
  std::cout << R"(
LIATE (`liate.cpp`) — Runtime for Object-Oriented Agents. (v0.6.0) [C++23 + Rust]
Build Once, Run Anywhere — A Class is an Agent · L·I·A·T·E

Usage:
  liate <command> [options]

Commands:
  run <file|hub-agent> <prompt> [-m tag] [--stream] [--codeact|--strategy <react|codeact>] [--runtime <auto|embedded|python>]
                                                     Run an agent natively in C++23 (L·I·A·T·E + Rust + rmcp)
  serve <file|hub-agent> [-p port]                   Serve native C++23 HTTP & A2A v1.0 server (default: 7071)
  parse <file|hub-agent>                             Parse & validate AUM (JSON or static TS via Rust oxc_parser)
  dag <file|hub-agent>                               Validate [A.dag] and print parallel topological waves
  card <file|hub-agent> [base-url]                   Print A2A v1.0 AgentCard JSON
  redact <text>                                      Scrub Bearer tokens & secrets via Rust OM

Options:
  -v, --version                                      Show native C++23 Liate CLI version
  -h, --help                                         Show help documentation
)";
}

void print_version() {
#ifdef _WIN32
  constexpr const char* kOs = "windows";
#else
  constexpr const char* kOs = "posix";
#endif
  std::cout << "liate.cpp v0.6.0 (cpp23-native / " << kOs
            << ") | MCP rmcp v3.16 | A2A v1.0 | Runtime for Object-Oriented Agents\n";
}

std::expected<fs::path, std::string> resolve_agent_file(std::string_view target) {
  std::error_code ec;
  fs::path p(target);
  if (fs::is_regular_file(p, ec)) return fs::absolute(p, ec);
  if (fs::is_directory(p, ec)) {
    for (const char* f : {"liate.json", "agent.json", "agent.cpp", "agent.ts"}) {
      fs::path cand = p / f;
      if (fs::exists(cand, ec)) return fs::absolute(cand, ec);
    }
  }

  // Try hub/agents/<target> from cwd or parent directory
  for (const fs::path& root : {fs::current_path(ec), fs::current_path(ec).parent_path()}) {
    fs::path hub_dir = root / "hub" / "agents" / target;
    if (fs::is_directory(hub_dir, ec)) {
      for (const char* f : {"liate.json", "agent.json", "agent.cpp", "agent.ts"}) {
        fs::path cand = hub_dir / f;
        if (fs::exists(cand, ec)) return fs::absolute(cand, ec);
      }
    }
  }
  return std::unexpected("Could not find agent file or hub agent matching '" + std::string(target) + "'");
}

// Adjust base_dir if skills/MCP paths in agent.json are repo-root relative (e.g. "./hub/agents/...")
void normalize_base_dir_for_hub(liate::Agent& ag, const fs::path& agent_file) {
  std::error_code ec;
  fs::path file_dir = agent_file.parent_path();
  ag.base_dir = file_dir;

  bool has_repo_rel = false;
  for (const auto& s : ag.agent.skills) {
    if (s.rfind("./hub/", 0) == 0 || s.rfind("hub/", 0) == 0) has_repo_rel = true;
  }
  if (!has_repo_rel && ag.raw_tools.is_object()) {
    for (const auto& [_, v] : ag.raw_tools.as_object()) {
      if (v.is_object() && v["args"].is_array()) {
        for (const auto& a : v["args"].as_array()) {
          if (a.is_string() && (a.as_string().rfind("./hub/", 0) == 0 || a.as_string().rfind("hub/", 0) == 0)) {
            has_repo_rel = true;
          }
        }
      }
    }
  }
  if (has_repo_rel) {
    // Walk up from agent_file looking for "hub/" directory
    fs::path cur = file_dir;
    for (int i = 0; i < 4 && cur.has_parent_path(); ++i) {
      if (fs::is_directory(cur / "hub", ec)) {
        ag.base_dir = cur;
        return;
      }
      cur = cur.parent_path();
    }
  }
}

int cmd_parse(const std::string& target) {
  auto path = resolve_agent_file(target);
  if (!path) {
    std::cerr << path.error() << "\n";
    return 1;
  }
  auto ag = liate::Agent::from_file(*path);
  if (!ag) {
    std::cerr << ag.error().message << "\n";
    return 1;
  }
  auto norm = ag->normalized_aum();
  if (!norm) {
    std::cerr << norm.error().message << "\n";
    return 1;
  }
  auto pj = liate::Json::parse(*norm);
  std::cout << (pj ? (*pj)["data"].dump(2) : *norm) << "\n";
  return 0;
}

int cmd_dag(const std::string& target) {
  auto path = resolve_agent_file(target);
  if (!path) {
    std::cerr << path.error() << "\n";
    return 1;
  }
  auto ag = liate::Agent::from_file(*path);
  if (!ag) {
    std::cerr << ag.error().message << "\n";
    return 1;
  }
  auto pj = liate::Json::parse(ag->to_spec_json());
  if (!pj || !(*pj)["A"]["dag"].is_object()) {
    std::cerr << "Agent does not define [A.dag].\n";
    return 1;
  }
  auto validated = liate::RustBridge::aum_validate_dag((*pj)["A"]["dag"].dump());
  if (!validated) {
    std::cerr << validated.error().message << "\n";
    return 1;
  }
  auto out = liate::Json::parse(*validated);
  std::cout << (out ? (*out)["data"].dump(2) : *validated) << "\n";
  return 0;
}

int cmd_card(const std::string& target, const std::string& base_url) {
  auto path = resolve_agent_file(target);
  if (!path) {
    std::cerr << path.error() << "\n";
    return 1;
  }
  auto ag = liate::Agent::from_file(*path);
  if (!ag) {
    std::cerr << ag.error().message << "\n";
    return 1;
  }
  std::cout << ag->a2a_card(base_url.empty() ? "http://localhost:7071" : base_url).dump(2) << "\n";
  return 0;
}

int cmd_redact(const std::string& text) {
  auto res = liate::RustBridge::om_redact_secrets(liate::json_escape_string(text), {});
  if (!res) {
    std::cerr << res.error().message << "\n";
    return 1;
  }
  auto out = liate::Json::parse(*res);
  std::cout << (out ? (*out)["data"].as_string_or(*res) : *res) << "\n";
  return 0;
}

int cmd_run(const std::vector<std::string>& args) {
  if (args.size() < 2) {
    std::cerr << "Usage: liate run <file|hub-agent> <prompt> [-m tag] [--stream] [--codeact|--strategy <react|codeact>]\n";
    return 1;
  }
  const std::string& target = args[0];
  std::string model_tag;
  bool stream = false;
  liate::AgentStrategy strategy = liate::AgentStrategy::Auto;
  std::string codeact_runtime = "auto";
  std::vector<std::string> prompt_parts;
  for (size_t i = 1; i < args.size(); ++i) {
    if ((args[i] == "-m" || args[i] == "--model") && i + 1 < args.size()) {
      model_tag = args[++i];
    } else if (args[i] == "--stream") {
      stream = true;
    } else if (args[i] == "--codeact") {
      strategy = liate::AgentStrategy::CodeAct;
    } else if (args[i] == "--codeact-embedded") {
      strategy = liate::AgentStrategy::CodeAct;
      codeact_runtime = "embedded";
    } else if (args[i] == "--react") {
      strategy = liate::AgentStrategy::ReAct;
    } else if (args[i] == "--runtime" && i + 1 < args.size()) {
      codeact_runtime = args[++i];
    } else if (args[i] == "--strategy" && i + 1 < args.size()) {
      if (auto parsed_st = liate::parse_agent_strategy(args[++i])) {
        strategy = *parsed_st;
      } else {
        std::cerr << "Unknown strategy '" << args[i] << "'. Use 'react', 'codeact', or 'auto'.\n";
        return 1;
      }
    } else {
      prompt_parts.push_back(args[i]);
    }
  }
  std::string prompt;
  for (size_t i = 0; i < prompt_parts.size(); ++i) {
    if (i > 0) prompt += ' ';
    prompt += prompt_parts[i];
  }
  if (prompt.empty()) {
    std::cerr << "Prompt cannot be empty.\n";
    return 1;
  }

  auto path = resolve_agent_file(target);
  if (!path) {
    std::cerr << path.error() << "\n";
    return 1;
  }
  auto ag_res = liate::Agent::from_file(*path);
  if (!ag_res) {
    std::cerr << ag_res.error().message << "\n";
    return 1;
  }
  liate::Agent ag = std::move(*ag_res);
  normalize_base_dir_for_hub(ag, *path);

  liate::AgentRunOptions opts;
  opts.model_tag = model_tag;
  opts.stream = stream;
  opts.strategy = strategy;
  opts.codeact.runtime = codeact_runtime;
  bool streamed_any_token = false;
  if (stream) {
    opts.on_token = [&streamed_any_token](std::string_view tok) {
      if (tok.find_first_not_of(" \t\r\n") != std::string_view::npos) {
        streamed_any_token = true;
      }
      std::cout << tok << std::flush;
    };
  }

  auto run_res = ag.run(prompt, opts);
  if (!run_res) {
    std::cerr << "[Liate Error]: " << run_res.error().message << "\n";
    return 1;
  }

  if (stream && streamed_any_token) std::cout << "\n";
  else std::cout << run_res->text << "\n";

  std::cerr << "\n[liate cpp23] agent=" << ag.agent.name << " model=" << run_res->model
            << " steps=" << run_res->steps.size() << " duration=" << static_cast<int>(run_res->duration_ms) << "ms\n";
  return 0;
}

int cmd_serve(const std::vector<std::string>& args) {
  if (args.empty()) {
    std::cerr << "Usage: liate serve <file|hub-agent> [-p port]\n";
    return 1;
  }
  int port = 7071;
  for (size_t i = 1; i < args.size(); ++i) {
    if ((args[i] == "-p" || args[i] == "--port") && i + 1 < args.size()) {
      port = std::atoi(args[++i].c_str());
    }
  }
  auto path = resolve_agent_file(args[0]);
  if (!path) {
    std::cerr << path.error() << "\n";
    return 1;
  }
  auto ag_res = liate::Agent::from_file(*path);
  if (!ag_res) {
    std::cerr << ag_res.error().message << "\n";
    return 1;
  }
  auto ag = std::make_shared<liate::Agent>(std::move(*ag_res));
  normalize_base_dir_for_hub(*ag, *path);
  if (auto init = ag->initialize(); !init) {
    std::cerr << init.error().message << "\n";
    return 1;
  }

  liate::HttpServer srv(ag, nullptr, "127.0.0.1", port);
  auto bound = srv.start_async();
  if (!bound) {
    std::cerr << bound.error().message << "\n";
    return 1;
  }
  std::cout << "Liate C++23 HTTP/A2A server listening on " << srv.base_url() << " (Ctrl+C to stop)\n" << std::flush;
  while (true) {
    std::this_thread::sleep_for(std::chrono::seconds(1));
  }
  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  std::vector<std::string> args;
  for (int i = 1; i < argc; ++i) args.emplace_back(argv[i]);

  if (args.empty() || args[0] == "-h" || args[0] == "--help" || args[0] == "help") {
    print_help();
    return 0;
  }
  if (args[0] == "-v" || args[0] == "--version") {
    print_version();
    return 0;
  }

  const std::string& cmd = args[0];
  if (cmd == "parse" && args.size() >= 2) return cmd_parse(args[1]);
  if (cmd == "dag" && args.size() >= 2) return cmd_dag(args[1]);
  if (cmd == "card" && args.size() >= 2) return cmd_card(args[1], args.size() >= 3 ? args[2] : "");
  if (cmd == "redact" && args.size() >= 2) {
    std::string text;
    for (size_t i = 1; i < args.size(); ++i) {
      if (i > 1) text += ' ';
      text += args[i];
    }
    return cmd_redact(text);
  }
  if (cmd == "run") {
    std::vector<std::string> rest(args.begin() + 1, args.end());
    return cmd_run(rest);
  }
  if (cmd == "serve") {
    std::vector<std::string> rest(args.begin() + 1, args.end());
    return cmd_serve(rest);
  }

  print_help();
  return 1;
}
