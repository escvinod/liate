#include "liate/agent.hpp"
#include "liate_rust_core.h"

#include <memory>

namespace liate {

namespace {

std::string json_escape(const std::string& s) {
  std::string out = "\"";
  for (unsigned char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[7];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out += static_cast<char>(c);
        }
    }
  }
  out += '"';
  return out;
}

std::expected<std::string, RustError> unwrap_ffi(char* raw) {
  if (!raw) {
    return std::unexpected(RustError{"Null response pointer from liate_rust_core"});
  }
  std::unique_ptr<char, decltype(&liate_rust_free_str)> guard(raw, &liate_rust_free_str);
  std::string json(raw);
  if (json.find("\"ok\":true") != std::string::npos) {
    return json;
  }
  return std::unexpected(RustError{json});
}

}  // namespace

std::expected<std::string, RustError> RustBridge::aum_parse(const std::string& source_or_json) {
  return unwrap_ffi(liate_aum_parse(source_or_json.c_str()));
}

std::expected<std::string, RustError> RustBridge::aum_normalize(const std::string& json_spec) {
  return unwrap_ffi(liate_aum_normalize(json_spec.c_str()));
}

std::expected<std::string, RustError> RustBridge::aum_resolve_env(const std::string& json_payload) {
  return unwrap_ffi(liate_aum_resolve_env(json_payload.c_str()));
}

std::expected<std::string, RustError> RustBridge::aum_validate_dag(const std::string& dag_json) {
  return unwrap_ffi(liate_aum_validate_dag(dag_json.c_str()));
}

std::expected<std::string, RustError> RustBridge::aum_compare_semver(const std::string& a, const std::string& b) {
  std::string payload = "{\"a\":" + json_escape(a) + ",\"b\":" + json_escape(b) + "}";
  return unwrap_ffi(liate_aum_compare_semver(payload.c_str()));
}

std::expected<std::string, RustError> RustBridge::om_prepare_run(const std::string& spec_json,
                                                                 const std::string& env_json,
                                                                 const std::string& model_tag) {
  std::string payload = "{\"spec\":" + spec_json + ",\"env\":" + (env_json.empty() ? "{}" : env_json);
  if (!model_tag.empty()) {
    payload += ",\"modelTag\":" + json_escape(model_tag);
  }
  payload += "}";
  return unwrap_ffi(liate_om_prepare_run(payload.c_str()));
}

std::expected<std::string, RustError> RustBridge::om_redact_secrets(const std::string& value_json,
                                                                    const std::vector<std::string>& secrets) {
  std::string payload = "{\"value\":" + value_json + ",\"secrets\":[";
  for (size_t i = 0; i < secrets.size(); ++i) {
    if (i > 0) payload += ',';
    payload += json_escape(secrets[i]);
  }
  payload += "]}";
  return unwrap_ffi(liate_om_redact_secrets(payload.c_str()));
}

std::expected<std::string, RustError> RustBridge::om_extract_json(const std::string& raw_output) {
  return unwrap_ffi(liate_om_extract_json(raw_output.c_str()));
}

std::expected<std::string, RustError> RustBridge::mcp_connect(const std::string& config_json) {
  return unwrap_ffi(liate_mcp_connect(config_json.c_str()));
}

std::expected<std::string, RustError> RustBridge::mcp_call_tool(uint64_t handle, const std::string& req_json) {
  return unwrap_ffi(liate_mcp_call_tool(handle, req_json.c_str()));
}

std::expected<std::string, RustError> RustBridge::mcp_disconnect(uint64_t handle) {
  return unwrap_ffi(liate_mcp_disconnect(handle));
}

}  // namespace liate
