#include "liate/agent.hpp"

#include <cstdio>
#include <fstream>
#include <sstream>

namespace liate {

namespace fs = std::filesystem;

namespace {

std::string json_esc(const std::string& s) {
  std::string out = "\"";
  for (unsigned char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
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

std::string map_to_json(const std::map<std::string, std::string>& m) {
  std::string out = "{";
  bool first = true;
  for (const auto& [k, v] : m) {
    if (!first) out += ',';
    first = false;
    out += json_esc(k) + ':' + json_esc(v);
  }
  out += '}';
  return out;
}

std::string load_skills_text(const std::vector<std::string>& skills, const fs::path& base_dir) {
  std::string out;
  std::error_code ec;
  for (const auto& item : skills) {
    fs::path p1 = fs::path(item).is_absolute() ? fs::path(item) : (base_dir / item);
    fs::path p2 = fs::current_path(ec) / item;
    fs::path chosen;
    if (fs::exists(p1, ec) && fs::is_regular_file(p1, ec)) chosen = p1;
    else if (fs::exists(p2, ec) && fs::is_regular_file(p2, ec)) chosen = p2;
    if (!chosen.empty()) {
      std::ifstream ifs(chosen, std::ios::binary);
      if (ifs) {
        std::ostringstream oss;
        oss << ifs.rdbuf();
        if (!out.empty()) out += "\n\n";
        out += "[Skill: " + item + "]\n" + oss.str();
      }
    }
  }
  return out;
}

}  // namespace

std::expected<Agent, RustError> Agent::from_file(const fs::path& path) {
  std::error_code ec;
  fs::path resolved = fs::absolute(path, ec);
  if (fs::is_directory(resolved, ec)) {
    for (const char* candidate : {"liate.json", "agent.json", "agent.cpp", "agent.ts"}) {
      fs::path p = resolved / candidate;
      if (fs::exists(p, ec)) {
        resolved = p;
        break;
      }
    }
  }
  std::ifstream ifs(resolved, std::ios::binary);
  if (!ifs) {
    return std::unexpected(RustError{"Failed to open agent file: " + resolved.string()});
  }
  std::ostringstream oss;
  oss << ifs.rdbuf();
  return from_spec_source(oss.str(), resolved.parent_path());
}

std::expected<Agent, RustError> Agent::from_spec_source(std::string_view spec_or_ts, const fs::path& base_dir) {
  auto parsed_ffi = RustBridge::aum_parse(std::string(spec_or_ts));
  if (!parsed_ffi) return std::unexpected(parsed_ffi.error());

  auto envelope = Json::parse(*parsed_ffi);
  if (!envelope || !envelope->is_object()) {
    return std::unexpected(RustError{"Invalid JSON returned from Rust AUM parse"});
  }
  const Json& mod = (*envelope)["data"];
  Agent ag;
  ag.base_dir = base_dir.empty() ? fs::current_path() : base_dir;

  if (const Json* l = mod.find("L")) {
    if (l->is_string()) {
      ag.llm = l->as_string();
    } else if (!l->is_null()) {
      ag.llm_config = *l;
      if (l->is_object()) {
        ag.llm = (*l)["default"].as_string_or((*l)["model"].as_string_or(""));
      }
    }
  }
  if (const Json* i = mod.find("I"); i && i->is_object()) {
    for (const auto& [k, v] : i->as_object()) {
      ag.integration.insert_or_assign(k, v.is_string() ? v.as_string() : v.dump());
    }
  }
  if (const Json* a = mod.find("A"); a && a->is_object()) {
    ag.agent.name = (*a)["name"].as_string_or("LiateAgent");
    ag.agent.version = (*a)["version"].as_string_or("0.1.0");
    ag.agent.intent = (*a)["intent"].as_string_or("Autonomous AI Agent");
    ag.agent.max_steps = static_cast<int>((*a)["maxSteps"].as_int(10));
    ag.agent.strategy = (*a)["strategy"].as_string_or("react");
    if (const Json* sk = a->find("skills"); sk && sk->is_array()) {
      for (const auto& s : sk->as_array()) {
        if (s.is_string()) ag.agent.skills.push_back(s.as_string());
      }
    }
  }
  if (const Json* t = mod.find("T"); t && !t->is_null()) {
    ag.raw_tools = *t;
    if (t->is_array()) {
      for (const auto& item : t->as_array()) {
        if (item.is_string()) ag.tools.push_back(item.as_string());
      }
    }
  }
  if (const Json* e = mod.find("E"); e && e->is_object()) {
    for (const auto& [k, v] : e->as_object()) {
      ag.environment.insert_or_assign(k, v.is_string() ? v.as_string() : v.dump());
    }
  }
  return ag;
}

std::string Agent::to_spec_json() const {
  std::string out = "{";
  bool need_comma = false;
  if (!llm_config.is_null()) {
    out += "\"L\":" + llm_config.dump();
    need_comma = true;
  } else if (!llm.empty()) {
    out += "\"L\":" + json_esc(llm);
    need_comma = true;
  }
  if (!integration.empty()) {
    if (need_comma) out += ',';
    out += "\"I\":" + map_to_json(integration);
    need_comma = true;
  }
  if (need_comma) out += ',';
  out += "\"A\":{\"name\":" + json_esc(agent.name) +
         ",\"version\":" + json_esc(agent.version) +
         ",\"intent\":" + json_esc(agent.intent) +
         ",\"maxSteps\":" + std::to_string(agent.max_steps);
  if (!agent.strategy.empty() && agent.strategy != "react") {
    out += ",\"strategy\":" + json_esc(agent.strategy);
  }
  if (!agent.skills.empty()) {
    out += ",\"skills\":[";
    for (size_t i = 0; i < agent.skills.size(); ++i) {
      if (i > 0) out += ',';
      out += json_esc(agent.skills[i]);
    }
    out += ']';
  }
  out += "}";

  if (!raw_tools.is_null()) {
    out += ",\"T\":" + raw_tools.dump();
  } else if (!tools.empty()) {
    out += ",\"T\":[";
    for (size_t i = 0; i < tools.size(); ++i) {
      if (i > 0) out += ',';
      out += json_esc(tools[i]);
    }
    out += ']';
  }
  if (!environment.empty()) {
    out += ",\"E\":" + map_to_json(environment);
  }
  out += '}';
  return out;
}

std::expected<std::string, RustError> Agent::normalized_aum() const {
  return RustBridge::aum_normalize(to_spec_json());
}

std::expected<std::string, RustError> Agent::prepare_run(const std::string& env_json,
                                                         const std::string& model_tag) const {
  return RustBridge::om_prepare_run(to_spec_json(), env_json, model_tag);
}

std::expected<void, OrchestrationError> Agent::initialize() {
  if (initialized_) return {};

  env_layer.load_dotenv(base_dir);
  env_layer.create_sandbox(environment);

  if (!memory) {
    auto mem_it = integration.find("memory");
    std::string target = mem_it != integration.end() ? mem_it->second : ":memory:";
    if (target != ":memory:" && target.rfind("sqlite://", 0) != 0 && target.rfind("libsql://", 0) != 0 &&
        !fs::path(target).is_absolute() && !target.ends_with(".json")) {
      target = (LiateFs::workspace_liate_root(base_dir) / (target + ".json")).string();
    }
    memory = std::make_shared<Session>(target);
  }

  ToolContext tctx{
      .sandbox = env_layer.sandbox,
      .env = env_layer.sandbox.env,
      .base_dir = base_dir,
      .logger = env_layer.logger,
  };

  if (!raw_tools.is_null()) {
    auto tr = tool_registry.register_json_specs(raw_tools, tctx);
    if (!tr) return std::unexpected(OrchestrationError{tr.error().message});
  } else {
    for (const auto& t : tools) {
      auto tr = tool_registry.register_spec(t, tctx);
      if (!tr) return std::unexpected(OrchestrationError{tr.error().message});
    }
  }

  initialized_ = true;
  return {};
}

std::expected<LlmChatResponse, LlmError> Agent::chat(std::string_view prompt, LlmChatOptions options) {
  if (env_layer.resolved_env.empty()) {
    env_layer.load_dotenv(base_dir);
  }
  env_layer.create_sandbox(environment, options.sandbox);

  if (options.model.empty()) options.model = llm;
  if (options.system_prompt.empty() && !agent.intent.empty()) {
    options.system_prompt = "You are " + (agent.name.empty() ? "LiateAgent" : agent.name) + ". " + agent.intent;
  }
  if (!options.logger) options.logger = env_layer.logger;
  if (!options.tracer) options.tracer = env_layer.tracer;
  options.agent_name = agent.name.empty() ? "LiateAgent" : agent.name;
  options.sandbox = env_layer.sandbox;

  LlmClient client(env_layer.sandbox.env, options.api_key);
  return client.chat({LlmMessage{.role = "user", .content = std::string(prompt)}}, options);
}

std::expected<std::string, LlmError> Agent::run_prompt(std::string_view prompt, std::string_view model_tag) {
  if (env_layer.resolved_env.empty()) {
    env_layer.load_dotenv(base_dir);
  }
  Json env_json = Json::object();
  for (const auto& [k, v] : env_layer.resolved_env) {
    env_json[k] = Json(v);
  }
  auto plan = prepare_run(env_json.dump(), std::string(model_tag));
  if (!plan) {
    return std::unexpected(LlmError{"[Liate OM Error]: " + plan.error().message});
  }

  LlmChatOptions opts;
  if (auto parsed = Json::parse(*plan); parsed && parsed->is_object()) {
    if (const Json* data = parsed->find("data"); data && data->is_object()) {
      std::string active_model = (*data)["model"].as_string_or(llm);
      if (!active_model.empty()) opts.model = std::move(active_model);
    }
  }
  auto res = chat(prompt, std::move(opts));
  if (!res) return std::unexpected(res.error());
  return res->text;
}

std::expected<AgentRunResult, OrchestrationError> Agent::run(std::string_view prompt, AgentRunOptions options) {
  auto init = initialize();
  if (!init) return std::unexpected(init.error());

  if (options.model.empty()) {
    Json env_json = Json::object();
    for (const auto& [k, v] : env_layer.sandbox.env) env_json[k] = Json(v);
    auto plan = prepare_run(env_json.dump(), options.model_tag);
    if (plan) {
      if (auto parsed = Json::parse(*plan); parsed && parsed->is_object()) {
        options.model = (*parsed)["data"]["model"].as_string_or(llm);
      }
    } else if (!options.llm_caller) {
      return std::unexpected(OrchestrationError{plan.error().message});
    }
  }

  if (options.max_steps <= 0) options.max_steps = agent.max_steps;
  if (options.system_prompt.empty()) {
    std::string sys = "You are " + (agent.name.empty() ? "LiateAgent" : agent.name) + ". " + agent.intent;
    std::string skill_txt = load_skills_text(agent.skills, base_dir);
    if (!skill_txt.empty()) {
      sys += "\n\n" + skill_txt;
    }
    options.system_prompt = std::move(sys);
  }

  AgentStrategy resolved_strategy = options.strategy;
  if (resolved_strategy == AgentStrategy::Auto) {
    resolved_strategy = parse_agent_strategy(agent.strategy).value_or(AgentStrategy::ReAct);
  }
  if (resolved_strategy == AgentStrategy::CodeAct) {
    return CodeActLoop::run(prompt, tool_registry, *memory, env_layer, checkpoints, base_dir, options);
  }
  return ReActLoop::run(prompt, tool_registry, *memory, env_layer, checkpoints, base_dir, options);
}

std::expected<AgentRunResult, OrchestrationError> Agent::resume(std::string_view checkpoint_id,
                                                                 const ApprovalDecision& decision,
                                                                 AgentRunOptions options) {
  auto init = initialize();
  if (!init) return std::unexpected(init.error());

  AgentStrategy resolved_strategy = options.strategy;
  if (resolved_strategy == AgentStrategy::Auto) {
    if (auto snap = checkpoints.get(checkpoint_id); snap && snap->has_value()) {
      resolved_strategy = parse_agent_strategy((*snap)->strategy).value_or(AgentStrategy::ReAct);
    } else {
      resolved_strategy = parse_agent_strategy(agent.strategy).value_or(AgentStrategy::ReAct);
    }
  }
  if (resolved_strategy == AgentStrategy::CodeAct) {
    return CodeActLoop::resume(checkpoint_id, decision, tool_registry, *memory, env_layer, checkpoints, base_dir, options);
  }
  return ReActLoop::resume(checkpoint_id, decision, tool_registry, *memory, env_layer, checkpoints, base_dir, options);
}

Json Agent::a2a_card(std::string_view base_url) const {
  auto spec = Json::parse(to_spec_json()).value_or(Json::object());
  return A2A::build_agent_card(spec, base_url);
}

}  // namespace liate
