#include "liate/llm.hpp"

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
  size_t a = 0;
  while (a < s.size() && std::isspace(static_cast<unsigned char>(s[a]))) ++a;
  size_t b = s.size();
  while (b > a && std::isspace(static_cast<unsigned char>(s[b - 1]))) --b;
  return std::string(s.substr(a, b - a));
}

std::string sanitize_env_prefix(std::string_view provider_name) {
  std::string out;
  out.reserve(provider_name.size());
  for (unsigned char c : provider_name) {
    out.push_back(std::isalnum(c) ? static_cast<char>(std::toupper(c)) : '_');
  }
  return out;
}

std::string env_get(const std::map<std::string, std::string>& env, std::string_view key) {
  auto it = env.find(std::string(key));
  return it != env.end() ? trim_copy(it->second) : "";
}

std::string ensure_v1(std::string raw) {
  std::string cleaned = ProviderRegistry::clean_url(raw);
  if (cleaned.ends_with("/v1")) return cleaned;
  return cleaned + "/v1";
}

std::string resolve_deepgram_host(const std::string& region_override,
                                  const std::map<std::string, std::string>& env) {
  std::string key = to_lower_copy(region_override.empty() ? env_get(env, "DEEPGRAM_REGION") : region_override);
  if (key.empty() || key == "global") return "api.deepgram.com";
  if (key == "in" || key == "india") return "api.in.deepgram.com";
  if (key == "eu") return "api.eu.deepgram.com";
  if (key == "us") return "api.us.deepgram.com";
  if (key.find('.') != std::string::npos) {
    if (key.rfind("https://", 0) == 0) key = key.substr(8);
    if (key.rfind("http://", 0) == 0) key = key.substr(7);
    return ProviderRegistry::clean_url(key);
  }
  return "api." + key + ".deepgram.com";
}

ProviderDefinition make_deepgram(std::string id, std::string name, std::string region, bool include_prefixes) {
  ProviderDefinition p;
  p.id = std::move(id);
  p.name = std::move(name);
  p.version = "1.0";
  p.env_keys = {"DEEPGRAM_API_KEY"};
  if (include_prefixes) p.model_prefixes = {"nova-", "flux-", "aura-"};
  p.auth_scheme = "token";
  p.base_url = [region](const std::map<std::string, std::string>& env) -> std::string {
    if (region.empty()) {
      std::string explicit_base = env_get(env, "DEEPGRAM_BASE_URL");
      if (!explicit_base.empty()) return ProviderRegistry::clean_url(explicit_base);
    }
    return "https://" + resolve_deepgram_host(region, env) + "/v1";
  };
  p.endpoint = [base_fn = p.base_url](const std::map<std::string, std::string>& env) {
    return base_fn(env) + "/listen";
  };
  p.models_endpoint = [base_fn = p.base_url](const std::map<std::string, std::string>& env) {
    return base_fn(env) + "/models";
  };
  p.auth_headers = [](const std::string& key, const std::map<std::string, std::string>&) {
    std::map<std::string, std::string> h;
    if (!key.empty()) h["Authorization"] = "Token " + key;
    return h;
  };
  p.features = {.tool_calling = true, .streaming = true, .reasoning = false};
  return p;
}

const std::vector<ProviderDefinition>& build_all_providers() {
  static const std::vector<ProviderDefinition> kAll = []() {
    std::vector<ProviderDefinition> list;

    // 1. Sarvam AI
    list.push_back(ProviderDefinition{
        .id = "sarvam",
        .name = "Sarvam AI",
        .version = "v2",
        .base_url = [](const std::map<std::string, std::string>& env) {
          std::string custom = env_get(env, "SARVAM_BASE_URL");
          return custom.empty() ? std::string("https://api.sarvam.ai/v2") : ProviderRegistry::clean_url(custom);
        },
        .env_keys = {"SARVAM_API_KEY"},
        .model_prefixes = {"sarvam", "bulbul", "saaras", "mayura"},
        .auth_scheme = "sarvam",
        .auth_headers = [](const std::string& key, const std::map<std::string, std::string>&) {
          std::map<std::string, std::string> h;
          if (!key.empty()) {
            h["Authorization"] = "Bearer " + key;
            h["api-subscription-key"] = key;
          }
          return h;
        },
        .features = {.tool_calling = true, .streaming = true, .reasoning = true, .system_one_decisions = true},
    });

    // 2. Neon AI Gateway
    list.push_back(ProviderDefinition{
        .id = "neon",
        .name = "Neon AI Gateway",
        .version = "v1",
        .base_url = [](const std::map<std::string, std::string>& env) {
          std::string raw = env_get(env, "NEON_AI_GATEWAY_BASE_URL");
          return raw.empty() ? std::string("https://api.ai.neon.tech/v1") : ensure_v1(raw);
        },
        .env_keys = {"NEON_AI_GATEWAY_TOKEN", "NEON_API_KEY"},
        .model_prefixes = {"claude", "gpt", "gemini", "llama", "mistral"},
    });

    // 3. Cloudflare Workers AI / AI Gateway
    list.push_back(ProviderDefinition{
        .id = "cloudflare",
        .name = "Cloudflare Workers AI",
        .version = "v1",
        .base_url = [](const std::map<std::string, std::string>& env) {
          std::string explicit_url = env_get(env, "CLOUDFLARE_BASE_URL");
          if (!explicit_url.empty()) return ProviderRegistry::clean_url(explicit_url);
          std::string acct = env_get(env, "CLOUDFLARE_ACCOUNT_ID");
          std::string gw = env_get(env, "CLOUDFLARE_AI_GATEWAY_ID");
          if (!acct.empty() && !gw.empty()) {
            return "https://gateway.ai.cloudflare.com/v1/" + acct + "/" + gw + "/compat";
          }
          if (!acct.empty()) {
            return "https://api.cloudflare.com/client/v4/accounts/" + acct + "/ai/v1";
          }
          return std::string("https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/ai/v1");
        },
        .env_keys = {"CLOUDFLARE_API_TOKEN", "CLOUDFLARE_API_KEY", "CF_AIG_TOKEN"},
        .model_prefixes = {"@cf/", "@hf/"},
    });

    // 4. Vercel AI Gateway
    list.push_back(ProviderDefinition{
        .id = "vercel",
        .name = "Vercel AI Gateway",
        .version = "v1",
        .base_url = [](const std::map<std::string, std::string>& env) {
          std::string raw = env_get(env, "VERCEL_AI_GATEWAY_BASE_URL");
          if (raw.empty()) raw = env_get(env, "AI_GATEWAY_BASE_URL");
          return raw.empty() ? std::string("https://ai-gateway.vercel.sh/v1") : ensure_v1(raw);
        },
        .env_keys = {"AI_GATEWAY_API_KEY", "VERCEL_AI_GATEWAY_API_KEY"},
    });

    // 5. Gnani AI
    list.push_back(ProviderDefinition{
        .id = "gnani",
        .name = "Gnani AI",
        .version = "v1",
        .base_url = [](const std::map<std::string, std::string>& env) {
          std::string raw = env_get(env, "GNANI_BASE_URL");
          return raw.empty() ? std::string("https://api.vachana.ai") : ProviderRegistry::clean_url(raw);
        },
        .endpoint = [](const std::map<std::string, std::string>& env) {
          std::string ep = env_get(env, "GNANI_ENDPOINT");
          if (!ep.empty()) return ep;
          std::string base = env_get(env, "GNANI_BASE_URL");
          std::string root = base.empty() ? std::string("https://api.vachana.ai") : ProviderRegistry::clean_url(base);
          return root + "/api/v1/tts/inference";
        },
        .env_keys = {"GNANI_API_KEY"},
        .model_prefixes = {"prisma", "timbre", "vachana"},
        .auth_scheme = "gnani",
        .auth_headers = [](const std::string& key, const std::map<std::string, std::string>&) {
          std::map<std::string, std::string> h;
          if (!key.empty()) {
            h["X-API-Key-ID"] = key;
            h["Authorization"] = "Bearer " + key;
          }
          return h;
        },
        .features = {.tool_calling = false, .streaming = true, .reasoning = false},
    });

    // 6. Ollama
    list.push_back(ProviderDefinition{
        .id = "ollama",
        .name = "Ollama",
        .version = "v1",
        .base_url = [](const std::map<std::string, std::string>& env) {
          std::string raw = env_get(env, "OLLAMA_BASE_URL");
          if (raw.empty()) raw = env_get(env, "OLLAMA_HOST");
          return raw.empty() ? std::string("http://localhost:11434/v1") : ensure_v1(raw);
        },
        .env_keys = {"OLLAMA_API_KEY"},
    });

    // 6b. llama.cpp (local llama-server OpenAI-compatible HTTP endpoint)
    list.push_back(ProviderDefinition{
        .id = "llamacpp",
        .name = "llama.cpp (llama-server)",
        .version = "v1",
        .base_url = [](const std::map<std::string, std::string>& env) {
          std::string raw = env_get(env, "LLAMA_CPP_BASE_URL");
          if (raw.empty()) raw = env_get(env, "LLAMA_SERVER_URL");
          return raw.empty() ? std::string("http://127.0.0.1:8080/v1") : ensure_v1(raw);
        },
        .env_keys = {"LLAMA_CPP_API_KEY"},
        .model_prefixes = {"llamacpp/", "gguf/"},
    });

    // 7. OpenRouter
    list.push_back(ProviderDefinition{
        .id = "openrouter",
        .name = "OpenRouter",
        .version = "v1",
        .base_url = [](const std::map<std::string, std::string>& env) {
          std::string raw = env_get(env, "OPENROUTER_BASE_URL");
          return raw.empty() ? std::string("https://openrouter.ai/api/v1") : ensure_v1(raw);
        },
        .env_keys = {"OPENROUTER_API_KEY"},
        .auth_headers = [](const std::string& key, const std::map<std::string, std::string>& env) {
          std::map<std::string, std::string> h;
          if (!key.empty()) h["Authorization"] = "Bearer " + key;
          std::string referer = env_get(env, "OPENROUTER_REFERER");
          std::string title = env_get(env, "OPENROUTER_TITLE");
          h["HTTP-Referer"] = referer.empty() ? "https://liate.dev" : referer;
          h["X-Title"] = title.empty() ? "Liate" : title;
          h["X-OpenRouter-Title"] = title.empty() ? "Liate" : title;
          return h;
        },
    });

    // 8. Groq
    list.push_back(ProviderDefinition{
        .id = "groq",
        .name = "Groq",
        .version = "v1",
        .base_url = [](const std::map<std::string, std::string>& env) {
          std::string raw = env_get(env, "GROQ_BASE_URL");
          return raw.empty() ? std::string("https://api.groq.com/openai/v1") : ensure_v1(raw);
        },
        .env_keys = {"GROQ_API_KEY"},
    });

    // 9. OpenAI
    list.push_back(ProviderDefinition{
        .id = "openai",
        .name = "OpenAI",
        .version = "v1",
        .base_url = [](const std::map<std::string, std::string>& env) {
          std::string raw = env_get(env, "OPENAI_BASE_URL");
          return raw.empty() ? std::string("https://api.openai.com/v1") : ensure_v1(raw);
        },
        .env_keys = {"OPENAI_API_KEY"},
        .model_prefixes = {"o1", "o3", "o4"},
    });

    // 10. Deepgram (+ India / EU regional IDs)
    list.push_back(make_deepgram("deepgram", "Deepgram AI", "", true));
    list.push_back(make_deepgram("deepgram-in", "Deepgram AI (India Residency)", "in", false));
    list.push_back(make_deepgram("deepgram-eu", "Deepgram AI (EU Residency)", "eu", false));

    return list;
  }();
  return kAll;
}

}  // namespace

std::string ProviderRegistry::clean_url(std::string_view raw) {
  std::string out = trim_copy(raw);
  if (out.size() >= 2 && ((out.front() == '"' && out.back() == '"') || (out.front() == '\'' && out.back() == '\''))) {
    out = out.substr(1, out.size() - 2);
  }
  while (!out.empty() && out.back() == '/') {
    out.pop_back();
  }
  return out;
}

const std::vector<ProviderDefinition>& ProviderRegistry::builtin_providers() {
  static const std::vector<ProviderDefinition> kCore = []() {
    std::vector<ProviderDefinition> core;
    for (const auto& p : build_all_providers()) {
      if (p.id != "deepgram-in" && p.id != "deepgram-eu") {
        core.push_back(p);
      }
    }
    return core;
  }();
  return kCore;
}

std::optional<ProviderDefinition> ProviderRegistry::get(std::string_view provider_name) {
  std::string lower = to_lower_copy(provider_name);
  for (const auto& p : build_all_providers()) {
    if (p.id == lower) return p;
  }
  return std::nullopt;
}

std::expected<std::string, LlmError> ProviderRegistry::detect_provider_from_model(std::string_view model_name) {
  std::string lower = to_lower_copy(model_name);
  for (const auto& p : builtin_providers()) {
    for (const auto& prefix : p.model_prefixes) {
      if (lower.starts_with(prefix)) {
        return p.id;
      }
    }
  }
  std::string reg;
  for (const auto& p : builtin_providers()) {
    if (!reg.empty()) reg += ", ";
    reg += p.id;
  }
  return std::unexpected(LlmError{"[Liate Error]: Cannot infer provider for model '" + std::string(model_name) +
                                  "'. Declare '<provider>/<model>' explicitly (registered: " + reg + ")."});
}

std::expected<ProviderDefinition, LlmError> ProviderRegistry::resolve_or_compat(
    std::string_view provider_name,
    const std::map<std::string, std::string>& env,
    std::string_view explicit_base_url,
    std::string_view explicit_endpoint) {
  if (auto found = get(provider_name)) {
    return *found;
  }

  std::string upper = sanitize_env_prefix(provider_name);
  std::string base = explicit_base_url.empty() ? env_get(env, upper + "_BASE_URL") : std::string(explicit_base_url);
  if (base.empty() && explicit_endpoint.empty()) {
    return std::unexpected(LlmError{"[Liate Error]: Unknown LLM provider '" + std::string(provider_name) +
                                    "'. Set " + upper + "_BASE_URL or pass explicit baseUrl/endpoint."});
  }

  std::string clean_ep = clean_url(explicit_endpoint);
  std::string clean_base = base.empty() ? clean_ep : ensure_v1(base);
  ProviderDefinition custom;
  custom.id = to_lower_copy(provider_name);
  custom.name = std::string(provider_name);
  custom.env_keys = {upper + "_API_KEY"};
  custom.base_url = [clean_base](const std::map<std::string, std::string>&) { return clean_base; };
  if (!clean_ep.empty()) {
    custom.endpoint = [clean_ep](const std::map<std::string, std::string>&) { return clean_ep; };
  }
  return custom;
}

std::optional<std::string> ProviderRegistry::resolve_api_key(const ProviderDefinition& provider,
                                                             std::string_view explicit_key,
                                                             const std::map<std::string, std::string>& env) {
  std::string trimmed = trim_copy(explicit_key);
  if (!trimmed.empty()) return trimmed;
  for (const auto& env_key : provider.env_keys) {
    std::string val = env_get(env, env_key);
    if (!val.empty()) {
      if (val.size() >= 2 && ((val.front() == '"' && val.back() == '"') || (val.front() == '\'' && val.back() == '\''))) {
        val = val.substr(1, val.size() - 2);
      }
      return val;
    }
  }
  return std::nullopt;
}

std::map<std::string, std::string> ProviderRegistry::build_headers(const ProviderDefinition& provider,
                                                                   const std::string& api_key,
                                                                   const std::map<std::string, std::string>& env) {
  std::map<std::string, std::string> headers{{"Content-Type", "application/json"}};
  if (provider.auth_headers) {
    for (const auto& [k, v] : provider.auth_headers(api_key, env)) {
      headers.insert_or_assign(k, v);
    }
  } else if (!api_key.empty()) {
    headers.insert_or_assign("Authorization", "Bearer " + api_key);
  }
  return headers;
}

std::expected<std::string, LlmError> ModelNormalizer::extract_model_name(std::string_view model_input) {
  std::string trimmed = trim_copy(model_input);
  if (trimmed.empty()) {
    return std::unexpected(LlmError{"Missing required Layer [L] model definition."});
  }
  std::string lower = to_lower_copy(trimmed);
  if (lower.starts_with("@cf/") || lower.starts_with("@hf/")) {
    return trimmed;
  }
  size_t slash = trimmed.find('/');
  if (slash != std::string::npos) return trimmed.substr(slash + 1);
  size_t colon = trimmed.find(':');
  if (colon != std::string::npos) return trimmed.substr(colon + 1);
  return trimmed;
}

std::expected<NormalizedModel, LlmError> ModelNormalizer::normalize(std::string_view input) {
  std::string trimmed = trim_copy(input);
  if (trimmed.empty()) {
    return std::unexpected(LlmError{"Missing required Layer [L] model definition."});
  }
  std::string lower = to_lower_copy(trimmed);
  if (lower.starts_with("@cf/") || lower.starts_with("@hf/")) {
    return NormalizedModel{.provider = "cloudflare", .model = trimmed};
  }
  size_t slash = trimmed.find('/');
  if (slash != std::string::npos) {
    return NormalizedModel{
        .provider = to_lower_copy(trimmed.substr(0, slash)),
        .model = trimmed.substr(slash + 1),
    };
  }
  size_t colon = trimmed.find(':');
  if (colon != std::string::npos) {
    return NormalizedModel{
        .provider = to_lower_copy(trimmed.substr(0, colon)),
        .model = trimmed.substr(colon + 1),
    };
  }
  auto inferred = ProviderRegistry::detect_provider_from_model(trimmed);
  if (!inferred) return std::unexpected(inferred.error());
  return NormalizedModel{.provider = *inferred, .model = trimmed};
}

std::expected<NormalizedModel, LlmError> ModelNormalizer::normalize_json(const Json& config_json) {
  if (config_json.is_string()) {
    return normalize(std::string_view(config_json.as_string()));
  }
  if (!config_json.is_object()) {
    return std::unexpected(LlmError{"Missing required Layer [L] model definition."});
  }

  NormalizedModel out;
  out.provider = to_lower_copy(config_json["provider"].as_string_or(""));
  out.model = trim_copy(config_json["model"].as_string_or(""));
  out.base_url = config_json["baseUrl"].as_string_or("");
  out.endpoint = config_json["endpoint"].as_string_or(out.base_url);
  out.api_key = config_json["apiKey"].as_string_or("");
  if (const Json* t = config_json.find("temperature"); t && t->is_number()) out.temperature = t->as_number();
  if (const Json* m = config_json.find("maxTokens"); m && m->is_number()) out.max_tokens = m->as_int();

  if (out.model.empty()) {
    return std::unexpected(LlmError{"Missing required Layer [L] model."});
  }

  if (out.provider.empty()) {
    if (out.model.find('/') != std::string::npos || out.model.find(':') != std::string::npos) {
      auto parsed = normalize(std::string_view(out.model));
      if (!parsed) return std::unexpected(parsed.error());
      out.provider = parsed->provider;
      out.model = parsed->model;
    } else {
      auto inferred = ProviderRegistry::detect_provider_from_model(out.model);
      if (!inferred) return std::unexpected(inferred.error());
      out.provider = *inferred;
    }
  }
  return out;
}

}  // namespace liate
