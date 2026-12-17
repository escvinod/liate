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

std::string serialize_agent_run_result(
    const std::expected<liate::AgentRunResult, liate::OrchestrationError>& res) {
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
  return obj.dump();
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

liate_agent_t* liate_agent_create_from_spec(const char* aum_json) {
  auto res = liate::Agent::from_spec_source(aum_json ? aum_json : "{}");
  if (!res) return nullptr;
  auto* handle = new liate_agent_t();
  handle->impl = std::move(*res);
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
  return dup_cstr(serialize_agent_run_result(agent->impl.run(prompt ? prompt : "", std::move(opts))));
}

char* liate_cpp_run_spec(const char* spec_json, const char* prompt, const char* model_tag) {
  auto ag_res = liate::Agent::from_spec_source(spec_json ? spec_json : "{}");
  if (!ag_res) {
    liate::Json err = liate::Json::object();
    err["ok"] = liate::Json(false);
    err["error"] = liate::Json(ag_res.error().message);
    return dup_cstr(err.dump());
  }
  liate::Agent agent = std::move(*ag_res);
  liate::AgentRunOptions opts;
  if (model_tag && *model_tag) opts.model_tag = model_tag;
  return dup_cstr(serialize_agent_run_result(agent.run(prompt ? prompt : "", std::move(opts))));
}

char* liate_cpp_run_dag_json(const char* dag_json, const char* input, const char* vars_json) {
  auto parsed = liate::Json::parse(dag_json ? dag_json : "{}");
  if (!parsed || !parsed->is_object()) {
    return dup_cstr(R"({"ok":false,"error":"Invalid JSON object for DAG"})");
  }
  const liate::Json& nodes_val = (*parsed)["nodes"];
  if (!nodes_val.is_object()) {
    return dup_cstr(R"({"ok":false,"error":"DAG JSON requires a 'nodes' object"})");
  }

  liate::DAG dag;
  if (const liate::Json* mc = parsed->find("maxConcurrency"); mc && mc->is_number()) {
    dag.max_concurrency = static_cast<size_t>(std::max<int64_t>(0, mc->as_int(0)));
  }

  for (const auto& [node_id, spec] : nodes_val.as_object()) {
    std::vector<std::string> deps;
    if (const liate::Json* arr = spec.find("dependsOn"); arr && arr->is_array()) {
      for (const auto& d : arr->as_array()) {
        if (d.is_string()) deps.push_back(d.as_string());
      }
    }
    liate::Step st = liate::Step::make_fn(node_id, [node_id, spec](liate::OrchestrationContext& ctx) -> std::expected<liate::Json, liate::OrchestrationError> {
      if (const liate::Json* v = spec.find("value"); v && !v->is_null()) {
        if (v->is_string()) return liate::Json(liate::TemplateEngine::interpolate(v->as_string(), ctx));
        return *v;
      }
      if (const liate::Json* t = spec.find("template"); t && t->is_string()) {
        return liate::Json(liate::TemplateEngine::interpolate(t->as_string(), ctx));
      }
      liate::Json summary = liate::Json::object();
      summary["nodeId"] = liate::Json(node_id);
      summary["input"] = liate::Json(ctx.goal);
      return summary;
    });
    dag.add_node(std::move(st), std::move(deps));
  }

  liate::OrchestrationContext ctx;
  ctx.goal = input ? input : "";
  if (vars_json && *vars_json) {
    if (auto vp = liate::Json::parse(vars_json); vp && vp->is_object()) {
      ctx.state["vars"] = std::move(*vp);
    }
  }

  auto res = dag.run(ctx);
  liate::Json out = liate::Json::object();
  if (!res) {
    out["ok"] = liate::Json(false);
    out["error"] = liate::Json(res.error().message);
    return dup_cstr(out.dump());
  }

  out["ok"] = liate::Json(true);
  out["runId"] = liate::Json(res->run_id);
  out["durationMs"] = liate::Json(res->duration_ms);
  liate::Json waves_arr = liate::Json::array();
  for (const auto& w : res->waves) {
    liate::Json row = liate::Json::array();
    for (const auto& id : w) row.push_back(liate::Json(id));
    waves_arr.push_back(std::move(row));
  }
  out["waves"] = std::move(waves_arr);
  liate::Json visited = liate::Json::array();
  for (const auto& id : res->visited_nodes) visited.push_back(liate::Json(id));
  out["visitedNodes"] = std::move(visited);
  liate::Json outputs_obj = liate::Json::object();
  for (const auto& [k, v] : res->node_outputs) outputs_obj[k] = v;
  out["nodeOutputs"] = std::move(outputs_obj);
  return dup_cstr(out.dump());
}

char* liate_cpp_eval_sandbox_url(const char* url, const char* sandbox_json) {
  liate::Json cfg = liate::Json::object();
  if (sandbox_json && *sandbox_json) {
    if (auto parsed = liate::Json::parse(sandbox_json); parsed && parsed->is_object()) {
      cfg = std::move(*parsed);
    }
  }
  liate::SandboxConfig sb;
  sb.deny_network = cfg["denyNetwork"].as_bool(false);
  if (const liate::Json* arr = cfg.find("allowedDomains"); arr && arr->is_array()) {
    for (const auto& h : arr->as_array()) {
      if (h.is_string()) sb.allowed_domains.push_back(h.as_string());
    }
  }
  auto res = liate::SandboxGuard::assert_network_allowed(url ? url : "", sb);
  liate::Json out = liate::Json::object();
  out["ok"] = liate::Json(res.has_value());
  if (!res) out["error"] = liate::Json(res.error().message);
  return dup_cstr(out.dump());
}

char* liate_cpp_build_a2a_card(const char* spec_json, const char* base_url) {
  auto parsed = liate::Json::parse(spec_json ? spec_json : "{}");
  if (!parsed || !parsed->is_object()) {
    return dup_cstr(R"({"ok":false,"error":"Invalid JSON for A2A card"})");
  }
  liate::Json card = liate::A2A::build_agent_card(*parsed, base_url && *base_url ? base_url : "http://localhost:7071");
  liate::Json out = liate::Json::object();
  out["ok"] = liate::Json(true);
  out["data"] = std::move(card);
  return dup_cstr(out.dump());
}

}  // extern "C"
