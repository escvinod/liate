#include "liate/c_api.h"
#include "liate/agent.hpp"

#include <cstdlib>
#include <cstring>

struct liate_agent_t {
  liate::Agent impl;
};

namespace {

char* dup_cstr(const std::string& s) {
  char* buf = static_cast<char*>(std::malloc(s.size() + 1));
  if (!buf) return nullptr;
  std::memcpy(buf, s.c_str(), s.size() + 1);
  return buf;
}

}  // namespace

extern "C" {

const char* liate_cpp_version(void) {
  return "0.6.0";
}

void liate_cpp_free_str(char* s) {
  std::free(s);
}

char* liate_cpp_aum_parse(const char* input) {
  auto res = liate::RustBridge::aum_parse(input ? input : "");
  return dup_cstr(res.has_value() ? res.value() : res.error().message);
}

char* liate_cpp_aum_normalize(const char* json_input) {
  auto res = liate::RustBridge::aum_normalize(json_input ? json_input : "{}");
  return dup_cstr(res.has_value() ? res.value() : res.error().message);
}

char* liate_cpp_aum_resolve_env(const char* json_input) {
  auto res = liate::RustBridge::aum_resolve_env(json_input ? json_input : "{}");
  return dup_cstr(res.has_value() ? res.value() : res.error().message);
}

char* liate_cpp_aum_validate_dag(const char* dag_json) {
  auto res = liate::RustBridge::aum_validate_dag(dag_json ? dag_json : "{}");
  return dup_cstr(res.has_value() ? res.value() : res.error().message);
}

char* liate_cpp_aum_compare_semver(const char* a, const char* b) {
  auto res = liate::RustBridge::aum_compare_semver(a ? a : "", b ? b : "");
  return dup_cstr(res.has_value() ? res.value() : res.error().message);
}

char* liate_cpp_om_redact_secrets(const char* json_input) {
  if (!json_input) return dup_cstr(R"({"ok":false,"error":"Null input"})");
  auto parsed = liate::Json::parse(json_input);
  if (!parsed || !parsed->is_object()) {
    return dup_cstr(R"({"ok":false,"error":"Invalid JSON for om_redact_secrets"})");
  }
  std::vector<std::string> secrets;
  if (const liate::Json* arr = parsed->find("secrets"); arr && arr->is_array()) {
    for (const auto& s : arr->as_array()) {
      if (s.is_string()) secrets.push_back(s.as_string());
    }
  }
  auto res = liate::RustBridge::om_redact_secrets((*parsed)["value"].dump(), secrets);
  return dup_cstr(res.has_value() ? res.value() : res.error().message);
}

char* liate_cpp_om_extract_json(const char* raw_input) {
  auto res = liate::RustBridge::om_extract_json(raw_input ? raw_input : "");
  return dup_cstr(res.has_value() ? res.value() : res.error().message);
}

liate_agent_t* liate_agent_create(
    const char* name,
    const char* model,
    const char* intent,
    int max_steps) {
  auto* handle = new liate_agent_t();
  if (name) handle->impl.agent.name = name;
  if (model) handle->impl.llm = model;
  if (intent) handle->impl.agent.intent = intent;
  if (max_steps > 0) handle->impl.agent.max_steps = max_steps;
  return handle;
}

liate_agent_t* liate_agent_from_file(const char* path) {
  if (!path) return nullptr;
  auto res = liate::Agent::from_file(path);
  if (!res) return nullptr;
  auto* handle = new liate_agent_t();
  handle->impl = std::move(*res);
  return handle;
}

void liate_agent_free(liate_agent_t* agent) {
  delete agent;
}

char* liate_agent_normalized_json(const liate_agent_t* agent) {
  if (!agent) return nullptr;
  auto res = agent->impl.normalized_aum();
  return dup_cstr(res.has_value() ? res.value() : res.error().message);
}

char* liate_agent_prepare_run_json(const liate_agent_t* agent, const char* env_json, const char* model_tag) {
  if (!agent) return nullptr;
  auto res = agent->impl.prepare_run(env_json ? env_json : "{}", model_tag ? model_tag : "");
  return dup_cstr(res.has_value() ? res.value() : res.error().message);
}

char* liate_agent_run_prompt(liate_agent_t* agent, const char* prompt, const char* model_tag) {
  if (!agent) return nullptr;
  auto res = agent->impl.run_prompt(prompt ? prompt : "", model_tag ? model_tag : "");
  if (res.has_value()) {
    return dup_cstr(res.value());
  }
  return dup_cstr("{\"ok\":false,\"error\":" + liate::json_escape_string(res.error().message) + "}");
}

char* liate_agent_run_json(liate_agent_t* agent, const char* prompt, const char* model_tag) {
  if (!agent) return nullptr;
  liate::AgentRunOptions opts;
  if (model_tag && *model_tag) opts.model_tag = model_tag;
  auto res = agent->impl.run(prompt ? prompt : "", std::move(opts));
  liate::Json obj = liate::Json::object();
  if (!res) {
    obj["ok"] = liate::Json(false);
    obj["error"] = liate::Json(res.error().message);
  } else {
    obj["ok"] = liate::Json(true);
    obj["text"] = liate::Json(res->text);
    obj["model"] = liate::Json(res->model);
    obj["runId"] = liate::Json(res->run_id);
    obj["traceId"] = liate::Json(res->trace_id);
    obj["paused"] = liate::Json(res->paused);
    if (!res->checkpoint_id.empty()) obj["checkpointId"] = liate::Json(res->checkpoint_id);
    obj["stepsCount"] = liate::Json(static_cast<int64_t>(res->steps.size()));
    obj["durationMs"] = liate::Json(res->duration_ms);
  }
  return dup_cstr(obj.dump());
}

}  // extern "C"
