#include "liate/agent.hpp"
#include "liate/llm.hpp"

#include <cassert>
#include <iostream>
#include <vector>

using namespace liate;

int main() {
  // 1. Strict model normalization (zero hardcoded defaults)
  auto s1 = ModelNormalizer::normalize("sarvam/sarvam-105b");
  assert(s1.has_value());
  assert(s1->provider == "sarvam");
  assert(s1->model == "sarvam-105b");

  auto cf = ModelNormalizer::normalize("@cf/google/gemma-4-26b-a4b-it");
  assert(cf.has_value());
  assert(cf->provider == "cloudflare");
  assert(cf->model == "@cf/google/gemma-4-26b-a4b-it");

  auto inferred = ModelNormalizer::normalize("nova-3");
  assert(inferred.has_value());
  assert(inferred->provider == "deepgram");

  // Unknown unprefixed model must NOT silently fall back to a wrong provider
  auto bad = ModelNormalizer::normalize("mystery-model-xyz");
  assert(!bad.has_value());

  // 2. Dynamic provider & OpenAI-compat resolution + auth header generation
  std::map<std::string, std::string> env = {
      {"SARVAM_API_KEY", "sk_sarvam_test_123456"},
      {"MYGW_BASE_URL", "https://my-gateway.example.com"},
      {"MYGW_API_KEY", "gw_key_999999"},
  };
  auto sarvam = ProviderRegistry::resolve_or_compat("sarvam", env);
  assert(sarvam.has_value());
  auto sh = ProviderRegistry::build_headers(*sarvam, "sk_sarvam_test_123456", env);
  assert(sh["api-subscription-key"] == "sk_sarvam_test_123456");
  assert(sh["Authorization"] == "Bearer sk_sarvam_test_123456");

  auto custom = ProviderRegistry::resolve_or_compat("mygw", env);
  assert(custom.has_value());
  assert(custom->base_url(env) == "https://my-gateway.example.com/v1");

  auto llamacpp_norm = ModelNormalizer::normalize("llamacpp/local-llama");
  assert(llamacpp_norm.has_value());
  assert(llamacpp_norm->provider == "llamacpp");
  assert(llamacpp_norm->model == "local-llama");
  auto llamacpp = ProviderRegistry::resolve_or_compat("llamacpp", {});
  assert(llamacpp.has_value());
  assert(llamacpp->base_url({}) == "http://127.0.0.1:8080/v1");

  // 3. SSE streaming parser: chunk boundaries, reasoning + content + tool_calls + usage
  std::vector<std::string> tokens;
  std::vector<std::string> reasoning_tokens;
  SseAccumulator acc(
      "sarvam-105b",
      [&](std::string_view t) { tokens.emplace_back(t); },
      [&](std::string_view r) { reasoning_tokens.emplace_back(r); });

  acc.feed_chunk("data: {\"model\":\"sarvam-105b\",\"choices\":[{\"delta\":{\"reasoning\":\"step1\"}}]}\n\n");
  // Split one SSE JSON frame cleanly across two TCP chunks
  acc.feed_chunk("data: {\"choices\":[{\"delta\":{\"content\":\"Hello ");
  acc.feed_chunk("Liate!\",\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"function\":{\"name\":\"get_time\",\"arguments\":\"{\\\"tz\\\":\\\"\"}}]}}]}\n");
  acc.feed_chunk("data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"UTC\\\"}\"}}]}}],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":5,\"total_tokens\":15}}\n");
  acc.feed_chunk("data: [DONE]\n");

  LlmChatResponse sse_res = acc.finalize();
  assert(sse_res.model == "sarvam-105b");
  assert(sse_res.reasoning_content.value_or("") == "step1");
  assert(sse_res.text == "Hello Liate!");
  assert(tokens.size() == 1);
  assert(reasoning_tokens.size() == 1);
  assert(sse_res.tool_calls.size() == 1);
  assert(sse_res.tool_calls[0].name == "get_time");
  assert(sse_res.tool_calls[0].arguments["tz"].as_string() == "UTC");
  assert(sse_res.usage.has_value() && sse_res.usage->total_tokens == 15);

  // 4. SandboxGuard enforcement before HTTP dispatch + Agent OOP integration
  Agent agent;
  agent.agent.name = "LlmSandboxAgent";
  agent.llm = "sarvam/sarvam-105b";
  LlmChatOptions opts;
  opts.api_key = "sk_sarvam_test_123456";
  opts.sandbox.deny_network = true;
  auto blocked = agent.chat("hi", opts);
  assert(!blocked.has_value());
  assert(blocked.error().http_status == 403);
  assert(blocked.error().message.find("Sandbox Violation") != std::string::npos);

  std::cout << "Layer [L] LLM & SSE C++23 tests passed cleanly!\n";
  return 0;
}
