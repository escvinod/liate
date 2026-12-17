#include "liate/agent.hpp"
#include "liate/c_api.h"

#include <cassert>
#include <iostream>
#include <string>

class StarterCppAgent : public liate::Agent {
 public:
  StarterCppAgent() {
    llm = "cloudflare/@cf/google/gemma-4-26b-a4b-it";
    integration = {{"memory", "sessions/starter-cpp"}};
    agent = {
      .name = "starter-cpp",
      .version = "0.6.0",
      .intent = "C++23 Object-Oriented Agent powered by Rust AUM & OM",
      .max_steps = 5,
    };
    tools = {"builtin:math", "builtin:datetime"};
    environment = {{"CLOUDFLARE_API_TOKEN", "$CF_TOK"}};
  }
};

int main() {
  // 1. OOP subclass + Rust AUM normalization + OM prepare_run
  StarterCppAgent a;
  auto norm = a.normalized_aum();
  assert(norm.has_value());
  assert(norm->find("starter-cpp") != std::string::npos);

  auto plan = a.prepare_run("{\"CF_TOK\":\"cf_secret_token_999\"}");
  assert(plan.has_value());
  assert(plan->find("cf_secret_token_999") != std::string::npos);
  assert(plan->find("cloudflare/@cf/google/gemma-4-26b-a4b-it") != std::string::npos);

  // 2. Rust DAG cycle rejection through C++ RustBridge
  auto bad_dag = liate::RustBridge::aum_validate_dag(
    R"({"nodes":{"a":{"dependsOn":["b"]},"b":{"dependsOn":["a"]}}})"
  );
  assert(!bad_dag.has_value());

  // 3. Rust OM secret redaction
  auto redacted = liate::RustBridge::om_redact_secrets(
    "\"Bearer sk_live_secret_xyz\"", {"sk_live_secret_xyz"}
  );
  assert(redacted.has_value());
  assert(redacted->find("sk_live_secret_xyz") == std::string::npos);

  // 4. Flat C ABI lifecycle
  liate_agent_t* handle = liate_agent_create(
    "c-abi-agent", "neon/deepseek-v4-1-flash-1017-fast", "Headless C ABI Agent", 4
  );
  assert(handle != nullptr);
  char* plan_c = liate_agent_prepare_run_json(handle, "{}", "");
  assert(plan_c != nullptr);
  std::string plan_s(plan_c);
  assert(plan_s.find("\"ok\":true") != std::string::npos);
  assert(plan_s.find("c-abi-agent") != std::string::npos);
  liate_cpp_free_str(plan_c);
  liate_agent_free(handle);

  // 5. In-memory spec handle, C++23 DAG wave execution, Layer [E] sandbox check & A2A v1.0 card
  liate_agent_t* spec_h = liate_agent_create_from_spec(
    R"({"llm":"sarvam/sarvam-105b","agent":{"name":"mem-spec-agent"}})"
  );
  assert(spec_h != nullptr);
  liate_agent_free(spec_h);

  char* dag_out = liate_cpp_run_dag_json(
    R"({"nodes":{"greet":{"value":"hi-{{vars.org}}"},"reply":{"dependsOn":["greet"],"value":"{{nodes.greet}}-ready"}}})",
    "go",
    R"({"org":"liate"})"
  );
  assert(dag_out != nullptr);
  std::string dag_s(dag_out);
  assert(dag_s.find("\"ok\":true") != std::string::npos);
  assert(dag_s.find("hi-liate-ready") != std::string::npos);
  liate_cpp_free_str(dag_out);

  char* sb_ok = liate_cpp_eval_sandbox_url(
    "https://api.openai.com/v1/chat/completions",
    R"({"allowedDomains":["api.openai.com"]})"
  );
  if (!sb_ok || std::string(sb_ok).find("\"ok\":true") == std::string::npos) return 1;
  liate_cpp_free_str(sb_ok);

  char* sb_blk = liate_cpp_eval_sandbox_url(
    "http://127.0.0.1:8080/internal",
    R"({"allowedDomains":["api.openai.com"]})"
  );
  if (!sb_blk || std::string(sb_blk).find("\"ok\":false") == std::string::npos) return 1;
  liate_cpp_free_str(sb_blk);

  char* card_c = liate_cpp_build_a2a_card(R"({"A":{"name":"A2ACppAgent"}})", "https://liate.dev");
  assert(card_c != nullptr && std::string(card_c).find("A2ACppAgent") != std::string::npos);
  liate_cpp_free_str(card_c);

  std::cout << "[PASS] Liate C++23 + Rust Core FFI tests passed cleanly (v"
            << liate_cpp_version() << ")\n";
  return 0;
}
