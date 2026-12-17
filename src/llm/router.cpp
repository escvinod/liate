#include "liate/llm.hpp"

#include <utility>

namespace liate {

namespace {

Json messages_to_json(const std::vector<LlmMessage>& messages, const std::string& system_prompt) {
  Json arr = Json::array();
  bool has_system = false;
  for (const auto& m : messages) {
    if (m.role == "system") {
      has_system = true;
      break;
    }
  }
  if (!system_prompt.empty() && !has_system) {
    Json sys = Json::object();
    sys["role"] = Json("system");
    sys["content"] = Json(system_prompt);
    arr.push_back(std::move(sys));
  }
  for (const auto& m : messages) {
    Json obj = Json::object();
    obj["role"] = Json(m.role);
    obj["content"] = Json(m.content);
    if (!m.tool_call_id.empty()) obj["tool_call_id"] = Json(m.tool_call_id);
    if (!m.tool_calls.empty()) {
      Json tcs = Json::array();
      for (const auto& tc : m.tool_calls) {
        Json tc_obj = Json::object();
        tc_obj["id"] = Json(tc.id);
        tc_obj["type"] = Json("function");
        Json fn = Json::object();
        fn["name"] = Json(tc.name);
        fn["arguments"] = Json(tc.arguments.is_string() ? tc.arguments.as_string() : tc.arguments.dump());
        tc_obj["function"] = std::move(fn);
        tcs.push_back(std::move(tc_obj));
      }
      obj["tool_calls"] = std::move(tcs);
    }
    arr.push_back(std::move(obj));
  }
  return arr;
}

LlmChatResponse parse_json_chat_response(const Json& data, const std::string& requested_model) {
  LlmChatResponse res;
  res.model = data["model"].as_string_or(requested_model);

  if (const Json* usage = data.find("usage"); usage && usage->is_object()) {
    LlmUsage u;
    u.prompt_tokens = (*usage)["prompt_tokens"].is_number() ? (*usage)["prompt_tokens"].as_int()
                                                             : (*usage)["promptTokens"].as_int();
    u.completion_tokens = (*usage)["completion_tokens"].is_number() ? (*usage)["completion_tokens"].as_int()
                                                                     : (*usage)["completionTokens"].as_int();
    u.total_tokens = (*usage)["total_tokens"].is_number() ? (*usage)["total_tokens"].as_int()
                                                           : (*usage)["totalTokens"].as_int();
    res.usage = u;
  }

  const Json* choices = data.find("choices");
  if (choices && choices->is_array() && !choices->as_array().empty()) {
    const Json& choice = choices->as_array()[0];
    const Json& msg = choice["message"];
    if (msg.is_object()) {
      std::string content = msg["content"].as_string_or("");
      std::string reasoning = msg["reasoning_content"].as_string_or(msg["reasoning"].as_string_or(""));
      if (!reasoning.empty()) res.reasoning_content = reasoning;
      res.text = !content.empty() ? content : reasoning;

      if (const Json* tcs = msg.find("tool_calls"); tcs && tcs->is_array()) {
        for (const auto& tc : tcs->as_array()) {
          if (!tc.is_object()) continue;
          const Json& fn = tc["function"];
          std::string raw_args = fn["arguments"].is_string() ? fn["arguments"].as_string() : fn["arguments"].dump();
          Json parsed_args = Json::object();
          if (!raw_args.empty()) {
            if (auto p = Json::parse(raw_args)) parsed_args = std::move(*p);
            else parsed_args["raw"] = Json(raw_args);
          }
          res.tool_calls.push_back(LlmToolCall{
              .id = tc["id"].as_string_or("call_0"),
              .name = fn["name"].as_string_or(""),
              .arguments = std::move(parsed_args),
          });
        }
      }
      return res;
    }
  }

  // Cloudflare Workers AI native response shape ({ result: { response: "..." } })
  if (const Json* result = data.find("result"); result && result->is_object()) {
    res.text = (*result)["response"].as_string_or("");
  } else if (const Json* text = data.find("response"); text && text->is_string()) {
    res.text = text->as_string();
  }
  return res;
}

std::string resolve_chat_endpoint(const ProviderDefinition& provider,
                                  const std::map<std::string, std::string>& env,
                                  const LlmChatOptions& options,
                                  const NormalizedModel& norm) {
  if (!options.endpoint.empty()) return ProviderRegistry::clean_url(options.endpoint);
  if (!norm.endpoint.empty()) return ProviderRegistry::clean_url(norm.endpoint);
  if (provider.endpoint) return provider.endpoint(env);
  std::string base = !options.base_url.empty()
                         ? ProviderRegistry::clean_url(options.base_url)
                         : (!norm.base_url.empty() ? ProviderRegistry::clean_url(norm.base_url)
                                                   : provider.base_url(env));
  return ProviderRegistry::clean_url(base) + "/chat/completions";
}

}  // namespace

LlmClient::LlmClient(std::map<std::string, std::string> env, std::string explicit_api_key)
    : env_(std::move(env)), explicit_api_key_(std::move(explicit_api_key)) {}

std::expected<LlmChatResponse, LlmError> LlmClient::chat(const std::vector<LlmMessage>& messages,
                                                         const LlmChatOptions& options) const {
  auto norm_res = ModelNormalizer::normalize(options.model);
  if (!norm_res) return std::unexpected(norm_res.error());
  const NormalizedModel& norm = *norm_res;

  auto prov_res = ProviderRegistry::resolve_or_compat(
      norm.provider, env_,
      options.base_url.empty() ? norm.base_url : options.base_url,
      options.endpoint.empty() ? norm.endpoint : options.endpoint);
  if (!prov_res) return std::unexpected(prov_res.error());
  const ProviderDefinition& provider = *prov_res;

  std::string key_hint = !options.api_key.empty() ? options.api_key
                                                  : (!norm.api_key.empty() ? norm.api_key : explicit_api_key_);
  auto key_opt = ProviderRegistry::resolve_api_key(provider, key_hint, env_);
  std::string api_key = key_opt.value_or("");

  if (api_key.empty() && provider.id != "ollama") {
    std::string env_hint = provider.env_keys.empty() ? "API key" : provider.env_keys[0];
    return std::unexpected(LlmError{"[Liate Auth Error]: Missing API key for provider '" + provider.id +
                                    "'. Set " + env_hint + " in .env or options.api_key."});
  }
  if (options.logger && api_key.size() >= 6) {
    options.logger->add_secret(api_key);
  }

  std::string endpoint = resolve_chat_endpoint(provider, env_, options, norm);
  auto headers = ProviderRegistry::build_headers(provider, api_key, env_);

  Json body = Json::object();
  body["model"] = Json(norm.model);
  body["messages"] = messages_to_json(messages, options.system_prompt);
  body["stream"] = Json(options.stream);
  if (options.temperature.has_value()) body["temperature"] = Json(*options.temperature);
  else if (norm.temperature.has_value()) body["temperature"] = Json(*norm.temperature);
  if (options.max_tokens.has_value()) body["max_tokens"] = Json(*options.max_tokens);
  else if (norm.max_tokens.has_value()) body["max_tokens"] = Json(*norm.max_tokens);
  if (!options.reasoning_effort.empty()) body["reasoning_effort"] = Json(options.reasoning_effort);
  if (options.tools.is_array() && !options.tools.as_array().empty()) body["tools"] = options.tools;
  if (!options.tool_choice.is_null()) body["tool_choice"] = options.tool_choice;

  std::unique_ptr<ActiveSpan> span;
  if (options.tracer) {
    span = options.tracer->start_span(
        "llm.chat", SpanKind::Llm, options.trace_id, options.parent_span_id,
        {{"provider", Json(provider.id)}, {"model", Json(norm.model)}, {"stream", Json(options.stream)}});
  }

  if (options.logger) {
    Json log_meta = Json::object();
    log_meta["provider"] = Json(provider.id);
    log_meta["model"] = Json(norm.model);
    log_meta["endpoint"] = Json(endpoint);
    (void)options.logger->log(LogLevel::Debug, options.agent_name, "llm.request",
                              "Calling " + provider.id + "/" + norm.model, log_meta, "", options.trace_id);
  }

  const SandboxConfig* sb_ptr = &options.sandbox;
  if (options.stream) {
    SseAccumulator acc(
        norm.model,
        [&](std::string_view tok) {
          if (span) span->mark_first_token();
          if (options.on_token) options.on_token(tok);
        },
        [&](std::string_view rtok) {
          if (span) span->mark_first_token();
          if (options.on_reasoning_token) options.on_reasoning_token(rtok);
        });

    auto http_res = HttpClient::post_stream(
        endpoint, headers, body.dump(),
        [&](std::string_view chunk) {
          if (span) span->mark_first_chunk();
          acc.feed_chunk(chunk);
        },
        options.timeout_ms, sb_ptr);
    if (!http_res) {
      if (span) span->end("error", http_res.error().message);
      return std::unexpected(http_res.error());
    }
    if (http_res->status_code < 200 || http_res->status_code >= 300) {
      std::string err_msg = "LLM HTTP " + std::to_string(http_res->status_code) + " from " + provider.id;
      if (span) span->end("error", err_msg);
      return std::unexpected(LlmError{err_msg, http_res->status_code});
    }
    LlmChatResponse out = acc.finalize();
    if (span) span->end("ok");
    return out;
  }

  auto http_res = HttpClient::request("POST", endpoint, headers, body.dump(), options.timeout_ms, sb_ptr);
  if (!http_res) {
    if (span) span->end("error", http_res.error().message);
    return std::unexpected(http_res.error());
  }
  if (http_res->status_code < 200 || http_res->status_code >= 300) {
    std::string err_msg =
        "LLM HTTP " + std::to_string(http_res->status_code) + " from " + provider.id + ": " + http_res->body;
    if (span) span->end("error", err_msg);
    if (options.logger) {
      (void)options.logger->log(LogLevel::Error, options.agent_name, "llm.error", err_msg);
    }
    return std::unexpected(LlmError{err_msg, http_res->status_code});
  }

  auto parsed = Json::parse(http_res->body);
  if (!parsed) {
    std::string err_msg = "Invalid JSON response from " + provider.id + ": " + parsed.error().message;
    if (span) span->end("error", err_msg);
    return std::unexpected(LlmError{err_msg, http_res->status_code});
  }

  LlmChatResponse out = parse_json_chat_response(*parsed, norm.model);
  if (span) span->end("ok");
  if (options.logger) {
    Json log_meta = Json::object();
    log_meta["model"] = Json(out.model);
    if (out.usage) log_meta["totalTokens"] = Json(out.usage->total_tokens);
    (void)options.logger->log(LogLevel::Info, options.agent_name, "llm.response",
                              "Completed via " + provider.id + "/" + out.model, log_meta, "", options.trace_id);
  }
  return out;
}

std::expected<std::vector<DiscoveredModel>, LlmError> LlmClient::fetch_models(
    std::string_view provider_name,
    std::string_view explicit_api_key,
    const SandboxConfig* sandbox) const {
  auto prov_res = ProviderRegistry::resolve_or_compat(provider_name, env_);
  if (!prov_res) return std::unexpected(prov_res.error());
  const ProviderDefinition& provider = *prov_res;

  auto key_opt = ProviderRegistry::resolve_api_key(provider, explicit_api_key, env_);
  std::string api_key = key_opt.value_or("");
  std::string url = provider.models_endpoint ? provider.models_endpoint(env_)
                                             : (ProviderRegistry::clean_url(provider.base_url(env_)) + "/models");
  auto headers = ProviderRegistry::build_headers(provider, api_key, env_);

  auto http_res = HttpClient::request("GET", url, headers, "", 30000, sandbox);
  if (!http_res) return std::unexpected(http_res.error());
  if (http_res->status_code < 200 || http_res->status_code >= 300) {
    return std::unexpected(LlmError{"Models discovery HTTP " + std::to_string(http_res->status_code), http_res->status_code});
  }

  auto parsed = Json::parse(http_res->body);
  if (!parsed) return std::unexpected(LlmError{"Invalid /models JSON: " + parsed.error().message});

  std::vector<DiscoveredModel> out;
  const Json* data_arr = parsed->find("data");
  if (!data_arr || !data_arr->is_array()) data_arr = parsed->find("models");
  if (data_arr && data_arr->is_array()) {
    for (const auto& item : data_arr->as_array()) {
      std::string id = item["id"].as_string_or(item["name"].as_string_or(""));
      if (id.empty()) continue;
      out.push_back(DiscoveredModel{
          .id = provider.id + "/" + id,
          .provider = provider.id,
          .name = id,
      });
    }
  }
  return out;
}

std::expected<LlmChatResponse, LlmError> LLMRouter::chat(const std::vector<LlmMessage>& messages,
                                                         const LlmChatOptions& options,
                                                         const std::map<std::string, std::string>& env) {
  LlmClient client(env, options.api_key);
  return client.chat(messages, options);
}

std::expected<LlmChatResponse, LlmError> LLMRouter::execute(std::string_view prompt,
                                                            std::string_view model,
                                                            std::string_view system_prompt,
                                                            std::string_view api_key,
                                                            const std::map<std::string, std::string>& env) {
  LlmChatOptions opts;
  opts.model = std::string(model);
  opts.system_prompt = std::string(system_prompt);
  opts.api_key = std::string(api_key);
  return chat({LlmMessage{.role = "user", .content = std::string(prompt)}}, opts, env);
}

}  // namespace liate
