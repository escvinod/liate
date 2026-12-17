#include "liate/llm.hpp"
#include "liate_rust_core.h"

#include <memory>

namespace liate {

namespace {

void on_http_chunk_trampoline(const char* chunk, uintptr_t len, void* user_data) {
  if (!user_data || !chunk || len == 0) return;
  auto* fn = static_cast<const std::function<void(std::string_view)>*>(user_data);
  if (*fn) {
    (*fn)(std::string_view(chunk, static_cast<size_t>(len)));
  }
}

std::expected<HttpResponse, LlmError> rust_http_execute(
    std::string_view method,
    std::string_view url,
    const std::map<std::string, std::string>& headers,
    std::string_view body,
    const std::function<void(std::string_view chunk)>& on_chunk,
    int64_t timeout_ms) {
  Json hdrs = Json::object();
  for (const auto& [k, v] : headers) {
    hdrs[k] = Json(v);
  }
  Json req = Json::object();
  req["method"] = Json(std::string(method));
  req["url"] = Json(std::string(url));
  req["headers"] = std::move(hdrs);
  req["body"] = Json(std::string(body));
  req["timeoutMs"] = Json(timeout_ms > 0 ? timeout_ms : 60000);

  std::string req_str = req.dump();
  liate_http_chunk_cb cb = on_chunk ? &on_http_chunk_trampoline : nullptr;
  void* user_data = on_chunk ? const_cast<void*>(static_cast<const void*>(&on_chunk)) : nullptr;

  char* raw = liate_http_execute(req_str.c_str(), cb, user_data);
  if (!raw) {
    return std::unexpected(LlmError{"liate_http_execute returned null pointer"});
  }
  std::unique_ptr<char, decltype(&liate_rust_free_str)> guard(raw, &liate_rust_free_str);

  auto parsed = Json::parse(raw);
  if (!parsed || !parsed->is_object()) {
    return std::unexpected(LlmError{"Malformed JSON returned from liate_http_execute"});
  }
  if (!(*parsed)["ok"].as_bool(false)) {
    return std::unexpected(LlmError{(*parsed)["error"].as_string_or("HTTP request failed")});
  }

  const Json* data = parsed->find("data");
  if (!data || !data->is_object()) {
    return std::unexpected(LlmError{"Missing response payload from liate_http_execute"});
  }

  HttpResponse out;
  out.status_code = static_cast<int>((*data)["statusCode"].as_int(0));
  if (const Json* resp_hdrs = data->find("headers"); resp_hdrs && resp_hdrs->is_object()) {
    for (const auto& [k, v] : resp_hdrs->as_object()) {
      if (v.is_string()) {
        out.headers.insert_or_assign(k, v.as_string());
      }
    }
  }
  out.body = (*data)["body"].as_string_or("");
  return out;
}

}  // namespace

std::expected<HttpResponse, LlmError> HttpClient::request(
    std::string_view method,
    std::string_view url,
    const std::map<std::string, std::string>& headers,
    std::string_view body,
    int64_t timeout_ms,
    const SandboxConfig* sandbox) {
  if (sandbox) {
    auto allowed = SandboxGuard::assert_network_allowed(url, *sandbox);
    if (!allowed) {
      return std::unexpected(LlmError{allowed.error().message, 403});
    }
  }
  return rust_http_execute(method, url, headers, body, nullptr, timeout_ms);
}

std::expected<HttpResponse, LlmError> HttpClient::post_stream(
    std::string_view url,
    const std::map<std::string, std::string>& headers,
    std::string_view body,
    const std::function<void(std::string_view chunk)>& on_chunk,
    int64_t timeout_ms,
    const SandboxConfig* sandbox) {
  if (sandbox) {
    auto allowed = SandboxGuard::assert_network_allowed(url, *sandbox);
    if (!allowed) {
      return std::unexpected(LlmError{allowed.error().message, 403});
    }
  }
  return rust_http_execute("POST", url, headers, body, on_chunk, timeout_ms);
}

}  // namespace liate
