#pragma once

#include "liate/env.hpp"
#include "liate/json.hpp"

#include <expected>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace liate {

struct LlmError {
  std::string message;
  int http_status = 0;
};

struct LlmUsage {
  int64_t prompt_tokens = 0;
  int64_t completion_tokens = 0;
  int64_t total_tokens = 0;
};

struct LlmToolCall {
  std::string id;
  std::string name;
  Json arguments;
};

struct LlmMessage {
  std::string role;
  std::string content;
  std::string tool_call_id;
  std::vector<LlmToolCall> tool_calls;
};

struct LlmChatResponse {
  std::string text;
  std::optional<std::string> reasoning_content;
  std::vector<LlmToolCall> tool_calls;
  std::string model;
  std::optional<LlmUsage> usage;
};

struct LlmFeatures {
  bool tool_calling = true;
  bool streaming = true;
  bool reasoning = true;
  bool system_one_decisions = false;
};

struct ProviderDefinition {
  std::string id;
  std::string name;
  std::string version = "v1";
  std::function<std::string(const std::map<std::string, std::string>&)> base_url;
  std::function<std::string(const std::map<std::string, std::string>&)> endpoint;
  std::function<std::string(const std::map<std::string, std::string>&)> models_endpoint;
  std::vector<std::string> env_keys;
  std::vector<std::string> model_prefixes;
  std::string auth_scheme = "bearer";  // "bearer", "token", "sarvam", "gnani", "none"
  std::function<std::map<std::string, std::string>(const std::string& api_key,
                                                   const std::map<std::string, std::string>& env)>
      auth_headers;
  LlmFeatures features;
};

struct NormalizedModel {
  std::string provider;
  std::string model;
  std::string base_url;
  std::string endpoint;
  std::string api_key;
  std::optional<double> temperature;
  std::optional<int64_t> max_tokens;
};

struct DiscoveredModel {
  std::string id;
  std::string provider;
  std::string name;
};

/**
 * Layer [L] Provider Registry & Dynamic `<PROVIDER>_BASE_URL` OpenAI-compat Resolver.
 */
class ProviderRegistry {
 public:
  static const std::vector<ProviderDefinition>& builtin_providers();
  static std::optional<ProviderDefinition> get(std::string_view provider_name);
  static std::expected<std::string, LlmError> detect_provider_from_model(std::string_view model_name);
  static std::expected<ProviderDefinition, LlmError> resolve_or_compat(
      std::string_view provider_name,
      const std::map<std::string, std::string>& env,
      std::string_view explicit_base_url = "",
      std::string_view explicit_endpoint = "");

  static std::string clean_url(std::string_view raw);
  static std::optional<std::string> resolve_api_key(const ProviderDefinition& provider,
                                                    std::string_view explicit_key,
                                                    const std::map<std::string, std::string>& env);
  static std::map<std::string, std::string> build_headers(const ProviderDefinition& provider,
                                                          const std::string& api_key,
                                                          const std::map<std::string, std::string>& env);
};

/**
 * Layer [L] Strict Model Normalizer (zero hardcoded fallback models).
 */
class ModelNormalizer {
 public:
  static std::expected<std::string, LlmError> extract_model_name(std::string_view model_input);
  static std::expected<NormalizedModel, LlmError> normalize(std::string_view input);
  static std::expected<NormalizedModel, LlmError> normalize_json(const Json& config_json);
};

struct HttpResponse {
  int status_code = 0;
  std::map<std::string, std::string> headers;
  std::string body;
};

/**
 * Native Cross-Platform TLS HTTPS/HTTP Client (Windows/Linux/macOS via Rust reqwest + native-tls + 8.8.8.8 DNS)
 * with chunk-streaming support & Layer [E] SandboxGuard checks.
 */
class HttpClient {
 public:
  static std::expected<HttpResponse, LlmError> request(
      std::string_view method,
      std::string_view url,
      const std::map<std::string, std::string>& headers = {},
      std::string_view body = "",
      int64_t timeout_ms = 60000,
      const SandboxConfig* sandbox = nullptr);

  static std::expected<HttpResponse, LlmError> post_stream(
      std::string_view url,
      const std::map<std::string, std::string>& headers,
      std::string_view body,
      const std::function<void(std::string_view chunk)>& on_chunk,
      int64_t timeout_ms = 120000,
      const SandboxConfig* sandbox = nullptr);
};

/**
 * Incremental OpenAI-compatible Server-Sent Events (SSE) parser & tool-call delta accumulator.
 */
class SseAccumulator {
 public:
  explicit SseAccumulator(std::string requested_model = "",
                          std::function<void(std::string_view)> on_token = nullptr,
                          std::function<void(std::string_view)> on_reasoning_token = nullptr);

  void feed_chunk(std::string_view chunk);
  void process_line(std::string_view line);
  LlmChatResponse finalize();

  static LlmChatResponse parse_text(std::string_view raw_sse,
                                    std::string requested_model = "",
                                    std::function<void(std::string_view)> on_token = nullptr,
                                    std::function<void(std::string_view)> on_reasoning_token = nullptr);

 private:
  struct ToolAcc {
    std::string id;
    std::string name;
    std::string args_raw;
  };

  std::string buffer_;
  std::string text_;
  std::string reasoning_;
  std::string resolved_model_;
  std::optional<LlmUsage> usage_;
  std::map<int, ToolAcc> tool_calls_;
  std::function<void(std::string_view)> on_token_;
  std::function<void(std::string_view)> on_reasoning_token_;
};

struct LlmChatOptions {
  std::string model;
  std::string system_prompt;
  std::string base_url;
  std::string endpoint;
  std::string api_key;
  std::optional<double> temperature;
  std::optional<int64_t> max_tokens;
  std::string reasoning_effort;
  Json tools;        // optional OpenAI tools JSON array
  Json tool_choice;  // optional string or object
  bool stream = false;
  int64_t timeout_ms = 120000;
  std::function<void(std::string_view)> on_token;
  std::function<void(std::string_view)> on_reasoning_token;
  std::shared_ptr<AgentLogger> logger;
  std::shared_ptr<Tracer> tracer;
  SandboxConfig sandbox;
  std::string trace_id;
  std::string parent_span_id;
  std::string agent_name = "LiateLLM";
};

/**
 * Layer [L] Native C++23 LLM Client & Router.
 */
class LlmClient {
 public:
  explicit LlmClient(std::map<std::string, std::string> env = DotenvLoader::load(),
                     std::string explicit_api_key = "");

  std::expected<LlmChatResponse, LlmError> chat(const std::vector<LlmMessage>& messages,
                                                const LlmChatOptions& options) const;

  std::expected<std::vector<DiscoveredModel>, LlmError> fetch_models(
      std::string_view provider_name,
      std::string_view explicit_api_key = "",
      const SandboxConfig* sandbox = nullptr) const;

  const std::map<std::string, std::string>& env() const { return env_; }

 private:
  std::map<std::string, std::string> env_;
  std::string explicit_api_key_;
};

class LLMRouter {
 public:
  static std::expected<LlmChatResponse, LlmError> chat(const std::vector<LlmMessage>& messages,
                                                       const LlmChatOptions& options,
                                                       const std::map<std::string, std::string>& env = DotenvLoader::load());

  static std::expected<LlmChatResponse, LlmError> execute(std::string_view prompt,
                                                          std::string_view model,
                                                          std::string_view system_prompt = "",
                                                          std::string_view api_key = "",
                                                          const std::map<std::string, std::string>& env = DotenvLoader::load());
};

}  // namespace liate
