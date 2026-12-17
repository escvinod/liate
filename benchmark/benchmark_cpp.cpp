#include "liate/agent.hpp"

#include <chrono>
#include <cstdlib>
#include <iomanip>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

namespace {

using Clock = std::chrono::steady_clock;

class BenchCppAgent : public liate::Agent {
 public:
  BenchCppAgent() {
    llm = "sarvam/sarvam-105b";
    integration = {{"memory", ":memory:"}};
    agent.name = "BenchCppAgent";
    agent.version = "0.6.0";
    agent.intent = "Pure C++23 OOP AI Agent Hardware Benchmark.";
    agent.max_steps = 4;
    tools = {"builtin:math", "builtin:datetime"};
    environment = {{"SARVAM_API_KEY", "$SARVAM_API_KEY"}};
  }
};

template <typename Fn>
double run_micro_bench(const std::string& label, int iterations, Fn&& fn) {
  for (int i = 0; i < 25; ++i) fn();
  auto t0 = Clock::now();
  for (int i = 0; i < iterations; ++i) {
    fn();
  }
  auto t1 = Clock::now();
  double total_ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
  double avg_us = (total_ms * 1000.0) / static_cast<double>(iterations);
  double ops_sec = (static_cast<double>(iterations) / total_ms) * 1000.0;

  std::cout << "  [PASS] " << std::left << std::setw(42) << label
            << " | " << std::right << std::setw(8) << std::fixed << std::setprecision(3) << total_ms << " ms (" << iterations << "x)"
            << " | " << std::setw(8) << std::setprecision(3) << avg_us << " us/op"
            << " | " << std::setw(11) << std::setprecision(0) << ops_sec << " ops/s\n";
  return avg_us;
}

}  // namespace

int main() {
  std::cout << "================================================================================================\n";
  std::cout << "  LIATE.CPP — REAL PURE C++23 (-O3) + RUST CORE HARDWARE BENCHMARK\n";
  std::cout << "  Engine: C++23 (liate_core) + Rust (aum, om, rmcp v3.15, reqwest) | Mode: ZERO MOCKS\n";
  std::cout << "================================================================================================\n\n";

  // 1. Pure C++23 OOP Instantiation Benchmark (10,000 iterations)
  std::cout << "[1] Pure C++23 OOP Agent Instantiation (class BenchCppAgent : public liate::Agent)\n";
  constexpr int kBootIters = 10000;
  volatile size_t sink_len = 0;
  double inst_us = run_micro_bench("BenchCppAgent stack construct + spec", 1000, [&]() {
    BenchCppAgent a;
    sink_len = a.agent.name.size();
  });

  auto boot10k_t0 = Clock::now();
  for (int i = 0; i < kBootIters; ++i) {
    BenchCppAgent a;
    sink_len = a.to_spec_json().size();
  }
  auto boot10k_t1 = Clock::now();
  double boot10k_ms = std::chrono::duration<double, std::milli>(boot10k_t1 - boot10k_t0).count();
  double boot10k_us = (boot10k_ms * 1000.0) / kBootIters;
  std::cout << "  -> 10,000 Agent + to_spec_json() in " << std::fixed << std::setprecision(3) << boot10k_ms
            << " ms (" << boot10k_us << " us/agent, " << std::setprecision(0) << ((kBootIters / boot10k_ms) * 1000.0)
            << " agents/sec, sizeof(Agent)=" << sizeof(BenchCppAgent) << " B)\n\n";

  // 2. Concurrent OS-Thread Swarm Instantiation (50 Native C++ Threads / Parallel Workers)
  std::cout << "[2] Concurrent OS-Thread Multi-Agent Swarm (50 C++23 Agents)\n";
  constexpr int kSwarm = 50;
  std::vector<std::string> swarm_specs(kSwarm);
  auto swarm_t0 = Clock::now();
  {
    std::vector<std::jthread> workers;
    workers.reserve(kSwarm);
    for (int i = 0; i < kSwarm; ++i) {
      workers.emplace_back([&, i]() {
        BenchCppAgent worker;
        worker.agent.name = "cpp_worker_" + std::to_string(i);
        swarm_specs[i] = worker.to_spec_json();
      });
    }
  }
  auto swarm_t1 = Clock::now();
  double swarm_ms = std::chrono::duration<double, std::milli>(swarm_t1 - swarm_t0).count();
  std::cout << "  -> 50 OS threads spawned + OOP agents wired in " << std::fixed << std::setprecision(3)
            << swarm_ms << " ms (" << (swarm_ms / kSwarm) << " ms/agent)\n\n";

  // 3. C++23 <-> Rust FFI Core Micro-Benchmarks (Direct C ABI, zero WASM/JS boundary)
  std::cout << "[3] Direct C++23 <-> Rust Core ABI (1,000 iterations each, zero WASM overhead)\n";
  const std::string static_ts = R"(
    import { liate } from "@openliate/liate";
    export class SarvamBenchTs extends liate {
      public llm = "sarvam/sarvam-105b";
      public integration = { memory: "sessions/bench" };
      public agent = { name: "SarvamBenchTs", version: "0.5.1", intent: "Bench", maxSteps: 4 };
      public tools = ["builtin:math", "builtin:datetime"];
      public environment = { SARVAM_API_KEY: "$SARVAM_API_KEY" };
    }
  )";
  const std::string aum_raw = R"({"llm":"sarvam/sarvam-105b","integration":{"memory":":memory:"},"agent":{"name":"A"},"tools":["builtin:math"]})";
  const std::string dag_json = R"({"nodes":{"fetch":{},"clean":{"dependsOn":["fetch"]},"analyze":{"dependsOn":["fetch"]},"score":{"dependsOn":["clean","analyze"]},"report":{"dependsOn":["score"]}},"edges":[]})";
  const std::string secret_val = R"({"token":"Bearer sk_live_secretvalue_998877","nested":{"apiKey":"sk_live_secretvalue_998877"}})";
  const std::vector<std::string> secrets = {"sk_live_secretvalue_998877"};

  run_micro_bench("Rust oxc_parser TS OOP class AST parse", 1000, [&]() {
    auto r = liate::RustBridge::aum_parse(static_ts);
    if (!r) std::abort();
  });
  run_micro_bench("Rust AUM 5-layer normalization", 1000, [&]() {
    auto r = liate::RustBridge::aum_normalize(aum_raw);
    if (!r) std::abort();
  });
  run_micro_bench("Rust AUM 5-node diamond DAG Kahn sort", 1000, [&]() {
    auto r = liate::RustBridge::aum_validate_dag(dag_json);
    if (!r) std::abort();
  });
  run_micro_bench("Rust OM recursive secret redaction", 1000, [&]() {
    auto r = liate::RustBridge::om_redact_secrets(secret_val, secrets);
    if (!r) std::abort();
  });

  // 4. Layer [T] Builtin Tool + Layer [E] SandboxGuard Micro-Benchmark
  std::cout << "\n[4] Native C++23 Layer [T] Builtin Math & Layer [E] SandboxGuard (1,000 iterations)\n";
  liate::ToolRegistry reg;
  auto math_tool = liate::BuiltinTools::math();
  reg.register_tool(math_tool);
  liate::Json math_args = liate::Json::object();
  math_args["expression"] = liate::Json("(125 * 8) + 42");
  liate::SandboxConfig sb;
  sb.allowed_domains = {"api.sarvam.ai", "api.cloudflare.com"};
  liate::ToolContext tool_ctx;
  tool_ctx.sandbox = sb;

  run_micro_bench("Builtin builtin:math execution", 1000, [&]() {
    auto r = reg.execute(math_tool.name, math_args, tool_ctx);
    if (!r) std::abort();
  });
  run_micro_bench("SandboxGuard network policy check", 1000, [&]() {
    auto r = liate::SandboxGuard::assert_network_allowed("https://api.sarvam.ai/v2/chat/completions", sb);
    if (!r) std::abort();
  });

  // 5. Real Live Network Inference + ReAct Tool Loop (Sarvam 105B, Cloudflare, Neon)
  std::cout << "\n[5] Real Live Multi-Provider End-to-End Inference (C++23 ReActLoop + Rust HTTP)\n";
  auto env_map = liate::DotenvLoader::load();

  if (auto it = env_map.find("SARVAM_API_KEY"); it != env_map.end() && !it->second.empty()) {
    BenchCppAgent sarvam;
    auto t0 = Clock::now();
    auto r1 = sarvam.run("Explain in 2 short bullet points why C++23 AI agents run well at the edge.");
    auto t1 = Clock::now();
    double ms1 = std::chrono::duration<double, std::milli>(t1 - t0).count();
    if (!r1) {
      std::cout << "  [FAIL] sarvam/sarvam-105b single-turn: " << r1.error().message << "\n";
    } else {
      std::cout << "  [LIVE] sarvam/sarvam-105b (1-turn)        | " << std::fixed << std::setprecision(0)
                << ms1 << " ms | steps=" << r1->steps.size() << " | chars=" << r1->text.size() << "\n";
    }

    auto t2 = Clock::now();
    auto r2 = sarvam.run("Use builtin:math to compute (48 * 19) + 88 and reply with only the number.");
    auto t3 = Clock::now();
    double ms2 = std::chrono::duration<double, std::milli>(t3 - t2).count();
    if (!r2) {
      std::cout << "  [FAIL] sarvam/sarvam-105b ReAct+math: " << r2.error().message << "\n";
    } else {
      std::cout << "  [LIVE] sarvam/sarvam-105b (ReAct + math)  | " << std::fixed << std::setprecision(0)
                << ms2 << " ms | steps=" << r2->steps.size() << " | output=" << r2->text << "\n";
    }
  } else {
    std::cout << "  [SKIP] SARVAM_API_KEY missing in .env\n";
  }

  if (auto it = env_map.find("CLOUDFLARE_API_TOKEN"); it != env_map.end() && !it->second.empty()) {
    BenchCppAgent cf;
    cf.llm = "cloudflare/@cf/google/gemma-4-26b-a4b-it";
    cf.environment = {{"CLOUDFLARE_ACCOUNT_ID", "$CLOUDFLARE_ACCOUNT_ID"}, {"CLOUDFLARE_API_TOKEN", "$CLOUDFLARE_API_TOKEN"}};
    auto t0 = Clock::now();
    auto r = cf.run("Reply in 3 words: edge C++ ready");
    auto t1 = Clock::now();
    double ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
    if (!r) {
      std::cout << "  [FAIL] cloudflare/@cf/google/gemma-4-26b-a4b-it: " << r.error().message << "\n";
    } else {
      std::cout << "  [LIVE] cloudflare/gemma-4-26b-a4b-it      | " << std::fixed << std::setprecision(0)
                << ms << " ms | steps=" << r->steps.size() << " | output=" << r->text << "\n";
    }
  }

  if (auto it = env_map.find("NEON_AI_GATEWAY_TOKEN"); it != env_map.end() && !it->second.empty()) {
    BenchCppAgent neon;
    neon.llm = "neon/gpt-5-4-nano";
    neon.environment = {{"NEON_AI_GATEWAY_TOKEN", "$NEON_AI_GATEWAY_TOKEN"}, {"NEON_AI_GATEWAY_BASE_URL", "$NEON_AI_GATEWAY_BASE_URL"}};
    auto t0 = Clock::now();
    auto r = neon.run("Reply in 3 words: Neon C++ ready");
    auto t1 = Clock::now();
    double ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
    if (!r) {
      std::cout << "  [FAIL] neon/gpt-5-4-nano: " << r.error().message << "\n";
    } else {
      std::cout << "  [LIVE] neon/gpt-5-4-nano                  | " << std::fixed << std::setprecision(0)
                << ms << " ms | steps=" << r->steps.size() << " | output=" << r->text << "\n";
    }
  }

  (void)inst_us;
  (void)sink_len;
  std::cout << "\n================================================================================================\n";
  return 0;
}
