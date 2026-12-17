#include "liate/agent.hpp"

#include <cstdlib>
#include <iostream>
#include <string>

/**
 * Liate (`liate.cpp` v0.6.0) — A Class is an Agent in Pure C++23.
 *
 * Demonstrates all 5 L·I·A·T·E layers running end-to-end:
 *   [L] llm         -> Sarvam 105B (Rust reqwest + native-tls HTTP & AUM validation)
 *   [I] integration -> Persistent in-process memory session across multi-turn prompts
 *   [A] agent       -> ReActLoop (steps, tool execution, telemetry trace)
 *   [T] tools       -> Built-in C++23 math & datetime tools (+ Hub MCP/A2A agents)
 *   [E] environment -> .env resolution, SSRF/IP sandbox guard, secret redaction
 */
class OpsAnalystAgent : public liate::Agent {
 public:
  OpsAnalystAgent(std::filesystem::path workspace_root) {
    base_dir = std::move(workspace_root);
    llm = "sarvam/sarvam-105b";
    integration = {{"memory", ":memory:"}};
    agent = {
        .name = "OpsAnalystCppAgent",
        .version = "0.6.0",
        .intent =
            "You are a concise engineering agent running natively on Liate C++23 + Rust. "
            "Use tools whenever math or current time is requested.",
        .max_steps = 5,
    };
    tools = {"builtin:math", "builtin:datetime"};
    environment = {{"SARVAM_API_KEY", "$SARVAM_API_KEY"}};
  }
};

namespace {

int print_layer_summary(liate::Agent& ag, const std::string& label) {
  auto norm = ag.normalized_aum();
  if (!norm) {
    std::cerr << "[" << label << " AUM Error] " << norm.error().message << "\n";
    return 1;
  }
  std::cout << "\n=== " << label << " ===\n";
  std::cout << "[AUM L·I·A·T·E] " << *norm << "\n";

  // Verify Layer [E] dotenv + sandbox guard
  ag.env_layer.load_dotenv(ag.base_dir);
  liate::SandboxConfig sb_override;
  sb_override.allowed_domains = {"api.sarvam.ai", "ep-wandering-snow-a11d6b0l.apirest.c-2.us-east-1.aws.neon.build", "openrouter.ai"};
  ag.env_layer.create_sandbox(ag.environment, sb_override);

  liate::Json env_json = liate::Json::object();
  for (const auto& [k, v] : ag.env_layer.sandbox.env) {
    env_json[k] = liate::Json(v);
  }
  auto plan = ag.prepare_run(env_json.dump());
  if (!plan) {
    std::cerr << "[" << label << " OM Error] " << plan.error().message << "\n";
    return 1;
  }
  if (auto parsed = liate::Json::parse(*plan); parsed && parsed->is_object()) {
    const auto& data = (*parsed)["data"];
    std::cout << "[OM Prepare]   agent=" << data["agentName"].as_string_or("")
              << " model=" << data["model"].as_string_or("")
              << " maxSteps=" << data["maxSteps"].as_int(0)
              << " secretsCollected=" << data["secretValues"].as_array().size() << "\n";
  }

  // Layer [E] Domain allowlist enforcement
  auto pub_ok = liate::SandboxGuard::assert_network_allowed("https://api.sarvam.ai/v2/chat/completions", ag.env_layer.sandbox);
  auto priv_blk = liate::SandboxGuard::assert_network_allowed("http://127.0.0.1:8080/admin", ag.env_layer.sandbox);
  std::cout << "[Layer E]      sarvamHttps=" << (pub_ok.has_value() ? "ALLOW" : "DENY")
            << " privateIp=" << (priv_blk.has_value() ? "ALLOW" : "BLOCKED") << "\n";
  if (!pub_ok.has_value() || priv_blk.has_value()) {
    std::cerr << "[Layer E Error] Expected sarvamHttps=ALLOW and privateIp=BLOCKED\n";
    return 1;
  }
  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  std::filesystem::path root = std::filesystem::current_path();
  std::string hub_path = (root / "hub/agents/neon-deepseek-agent/agent.json").string();
  if (argc > 1 && std::string(argv[1]) == "--hub" && argc > 2) {
    hub_path = argv[2];
  }

  // 1. Run OOP C++23 Class (`class OpsAnalystAgent : public liate::Agent`)
  OpsAnalystAgent ops(root);
  if (print_layer_summary(ops, "1. OOP C++23 Class: OpsAnalystAgent") != 0) {
    return 1;
  }

  std::cout << "[Turn 1] Running C++23 ReActLoop with tools (`builtin:math` + `builtin:datetime`)...\n";
  auto turn1 = ops.run(
      "Compute (42 * 1337) + 6 using your math tool and tell me the current UTC time using your datetime tool.");
  if (!turn1) {
    std::cerr << "[Turn 1 Failed] " << turn1.error().message << "\n";
    return 1;
  }
  std::cout << "[Turn 1 Out]   model=" << turn1->model
            << " steps=" << turn1->steps.size()
            << " durationMs=" << turn1->duration_ms << "\n";
  for (const auto& s : turn1->steps) {
    for (const auto& tr : s.tool_results) {
      std::cout << "  -> [Layer T Tool `" << tr.tool_name << "`] " << tr.result << "\n";
    }
  }
  std::cout << "[Turn 1 Text]  " << turn1->text << "\n";

  // 2. Verify Layer [I] Memory persistence across turns
  std::cout << "[Turn 2] Verifying Layer [I] Memory recall...\n";
  auto turn2 = ops.run("What exact number did we just calculate in Turn 1? Reply in one short sentence.");
  if (!turn2) {
    std::cerr << "[Turn 2 Failed] " << turn2.error().message << "\n";
    return 1;
  }
  std::cout << "[Turn 2 Text]  " << turn2->text << "\n";

  // 3. Verify Hub parity: load & run a real Hub agent (`hub/agents/*/agent.json`) via C++23 Agent::from_file
  auto hub_agent = liate::Agent::from_file(hub_path);
  if (!hub_agent) {
    std::cerr << "[Hub Load Failed] " << hub_agent.error().message << "\n";
    return 1;
  }
  if (print_layer_summary(*hub_agent, "2. Hub Agent Loaded in C++23: " + hub_path) != 0) {
    return 1;
  }
  auto hub_res = hub_agent->run("Say hello in 1 short sentence confirming your model and agent identity.");
  if (!hub_res) {
    std::cerr << "[Hub Run Failed] " << hub_res.error().message << "\n";
    return 1;
  }
  std::cout << "[Hub Out]      model=" << hub_res->model
            << " durationMs=" << hub_res->duration_ms << "\n";
  std::cout << "[Hub Text]     " << hub_res->text << "\n";

  return 0;
}
