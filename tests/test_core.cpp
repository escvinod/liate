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

  std::cout << "[PASS] Liate C++23 + Rust Core FFI tests passed cleanly (v"
            << liate_cpp_version() << ")\n";
  return 0;
}
