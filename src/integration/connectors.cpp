#include "liate/integration.hpp"

namespace liate {

HttpApiConnector::HttpApiConnector(std::string base_url,
                                   std::map<std::string, std::string> default_headers,
                                   SandboxConfig sandbox)
    : base_url_(ProviderRegistry::clean_url(base_url)),
      default_headers_(std::move(default_headers)),
      sandbox_(std::move(sandbox)) {}

std::expected<HttpResponse, IntegrationError> HttpApiConnector::request(
    std::string_view method,
    std::string_view path_or_url,
    const Json& body,
    const std::map<std::string, std::string>& extra_headers) const {
  std::string url(path_or_url);
  if (!url.starts_with("http://") && !url.starts_with("https://")) {
    std::string suffix = url;
    if (!suffix.empty() && suffix.front() != '/') suffix = "/" + suffix;
    url = base_url_ + suffix;
  }

  std::map<std::string, std::string> merged = default_headers_;
  for (const auto& [k, v] : extra_headers) {
    merged.insert_or_assign(k, v);
  }
  std::string body_str = body.is_null() ? "" : body.dump();
  if (!body_str.empty() && !merged.contains("Content-Type")) {
    merged["Content-Type"] = "application/json";
  }

  auto res = HttpClient::request(method, url, merged, body_str, sandbox_.timeout_ms, &sandbox_);
  if (!res) {
    return std::unexpected(IntegrationError{res.error().message});
  }
  return *res;
}

std::expected<HttpResponse, IntegrationError> WebhookConnector::emit(
    std::string_view url,
    const Json& payload,
    const std::map<std::string, std::string>& headers,
    const SandboxConfig* sandbox) {
  std::map<std::string, std::string> merged = headers;
  if (!merged.contains("Content-Type")) {
    merged["Content-Type"] = "application/json";
  }
  auto res = HttpClient::request("POST", url, merged, payload.dump(), 30000, sandbox);
  if (!res) {
    return std::unexpected(IntegrationError{res.error().message});
  }
  return *res;
}

}  // namespace liate
