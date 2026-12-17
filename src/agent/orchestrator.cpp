#include "liate/agent.hpp"
#include "liate/orchestrator.hpp"

#include <chrono>
#include <mutex>
#include <thread>

namespace liate {

namespace {

const Json* lookup_state_path(const OrchestrationContext& ctx, std::string_view key) {
  if (key == "goal" || key == "input") return nullptr;
  std::string_view rem = key;
  if (rem.starts_with("state.")) rem.remove_prefix(6);

  if (rem.starts_with("steps.") || rem.starts_with("nodes.")) {
    rem.remove_prefix(6);
    size_t dot = rem.find('.');
    std::string step_id(dot == std::string_view::npos ? rem : rem.substr(0, dot));
    auto it = ctx.steps.find(step_id);
    if (it == ctx.steps.end()) return nullptr;
    const Json* cur = &it->second;
    if (dot != std::string_view::npos) {
      std::string_view sub = rem.substr(dot + 1);
      while (!sub.empty() && cur) {
        size_t d = sub.find('.');
        std::string_view seg = (d == std::string_view::npos) ? sub : sub.substr(0, d);
        cur = cur->find(seg);
        sub = (d == std::string_view::npos) ? std::string_view() : sub.substr(d + 1);
      }
    }
    return cur;
  }

  const Json* cur = &ctx.state;
  while (!rem.empty() && cur) {
    size_t d = rem.find('.');
    std::string_view seg = (d == std::string_view::npos) ? rem : rem.substr(0, d);
    cur = cur->find(seg);
    rem = (d == std::string_view::npos) ? std::string_view() : rem.substr(d + 1);
  }
  return cur;
}

std::string json_to_scalar(const Json& v) {
  if (v.is_string()) return v.as_string();
  if (v.is_null()) return "";
  return v.dump();
}

}  // namespace

std::string TemplateEngine::interpolate(std::string_view tpl, const OrchestrationContext& ctx) {
  std::string out(tpl);
  size_t pos = 0;
  while ((pos = out.find("{{", pos)) != std::string::npos) {
    size_t end = out.find("}}", pos + 2);
    if (end == std::string::npos) break;
    std::string key = out.substr(pos + 2, end - (pos + 2));
    while (!key.empty() && std::isspace(static_cast<unsigned char>(key.front()))) key.erase(key.begin());
    while (!key.empty() && std::isspace(static_cast<unsigned char>(key.back()))) key.pop_back();

    std::string replacement;
    if (key == "goal" || key == "input") {
      replacement = ctx.goal;
    } else if (const Json* val = lookup_state_path(ctx, key)) {
      replacement = json_to_scalar(*val);
    }
    out.replace(pos, (end + 2) - pos, replacement);
    pos += replacement.size();
  }
  return out;
}

Json TemplateEngine::resolve_json(const Json& val, const OrchestrationContext& ctx) {
  if (val.is_string()) {
    return Json(interpolate(val.as_string(), ctx));
  }
  if (val.is_array()) {
    Json arr = Json::array();
    for (const auto& item : val.as_array()) arr.push_back(resolve_json(item, ctx));
    return arr;
  }
  if (val.is_object()) {
    Json obj = Json::object();
    for (const auto& [k, v] : val.as_object()) obj[k] = resolve_json(v, ctx);
    return obj;
  }
  return val;
}

bool TemplateEngine::evaluate_condition(std::string_view expr, const OrchestrationContext& ctx) {
  std::string s(expr);
  for (std::string_view op : {"==", "!=", ">=", "<=", ">", "<"}) {
    size_t pos = s.find(op);
    if (pos != std::string::npos) {
      std::string lhs = s.substr(0, pos);
      std::string rhs = s.substr(pos + op.size());
      auto trim = [](std::string& x) {
        while (!x.empty() && std::isspace(static_cast<unsigned char>(x.front()))) x.erase(x.begin());
        while (!x.empty() && std::isspace(static_cast<unsigned char>(x.back()))) x.pop_back();
      };
      trim(lhs);
      trim(rhs);
      if (rhs.size() >= 2 && ((rhs.front() == '"' && rhs.back() == '"') || (rhs.front() == '\'' && rhs.back() == '\''))) {
        rhs = rhs.substr(1, rhs.size() - 2);
      }
      const Json* lval = lookup_state_path(ctx, lhs);
      std::string lstr = lval ? json_to_scalar(*lval) : lhs;
      if (op == "==") return lstr == rhs;
      if (op == "!=") return lstr != rhs;
      double ln = std::strtod(lstr.c_str(), nullptr);
      double rn = std::strtod(rhs.c_str(), nullptr);
      if (op == ">=") return ln >= rn;
      if (op == "<=") return ln <= rn;
      if (op == ">") return ln > rn;
      if (op == "<") return ln < rn;
    }
  }
  const Json* direct = lookup_state_path(ctx, s);
  if (!direct) return false;
  if (direct->is_bool()) return direct->as_bool();
  if (direct->is_number()) return direct->as_number() != 0.0;
  if (direct->is_string()) return !direct->as_string().empty();
  return !direct->is_null();
}

Step Step::make_fn(std::string id, StepFn fn, int retries) {
  Step s;
  s.id = std::move(id);
  s.kind = Kind::Function;
  s.fn = std::move(fn);
  s.retries = retries;
  return s;
}

Step Step::make_prompt(std::string id, std::string prompt_template, std::string model, int retries) {
  Step s;
  s.id = std::move(id);
  s.kind = Kind::Prompt;
  s.prompt_template = std::move(prompt_template);
  s.model = std::move(model);
  s.retries = retries;
  return s;
}

Step Step::make_tool(std::string id, std::string tool_name, Json tool_args, int retries) {
  Step s;
  s.id = std::move(id);
  s.kind = Kind::Tool;
  s.tool_name = std::move(tool_name);
  s.tool_args = std::move(tool_args);
  s.retries = retries;
  return s;
}

Step Step::make_sleep(std::string id, int64_t ms) {
  Step s;
  s.id = std::move(id);
  s.kind = Kind::Sleep;
  s.sleep_ms = ms;
  return s;
}

std::expected<Json, OrchestrationError> Step::execute(OrchestrationContext& ctx) const {
  auto run_once = [&]() -> std::expected<Json, OrchestrationError> {
    if (kind == Kind::Sleep) {
      if (sleep_ms > 0) std::this_thread::sleep_for(std::chrono::milliseconds(sleep_ms));
      Json out = Json::object();
      out["sleptMs"] = Json(sleep_ms);
      return out;
    }
    if (kind == Kind::Function) {
      if (!fn) return std::unexpected(OrchestrationError{"Step '" + id + "' has no callable handler"});
      return fn(ctx);
    }
    if (kind == Kind::Tool) {
      if (!ctx.tools) return std::unexpected(OrchestrationError{"Step '" + id + "' requires ToolRegistry"});
      Json resolved_args = TemplateEngine::resolve_json(tool_args, ctx);
      ToolContext tctx;
      if (ctx.env_layer) {
        tctx.sandbox = ctx.env_layer->sandbox;
        tctx.env = ctx.env_layer->resolved_env;
        tctx.logger = ctx.env_layer->logger;
      }
      auto res = ctx.tools->execute(tool_name, resolved_args, tctx);
      if (!res) return std::unexpected(OrchestrationError{res.error().message});
      if (auto pj = Json::parse(*res)) return *pj;
      return Json(*res);
    }
    // Prompt step via LLM caller / router
    std::string rendered = TemplateEngine::interpolate(prompt_template, ctx);
    std::string active_model = model.empty() ? ctx.default_model : model;
    LlmChatOptions opts;
    opts.model = active_model;
    if (ctx.env_layer) {
      opts.logger = ctx.env_layer->logger;
      opts.tracer = ctx.env_layer->tracer;
      opts.sandbox = ctx.env_layer->sandbox;
    }
    auto res = ctx.llm_caller
                   ? ctx.llm_caller({LlmMessage{.role = "user", .content = rendered}}, opts)
                   : LLMRouter::chat({LlmMessage{.role = "user", .content = rendered}}, opts,
                                     ctx.env_layer ? ctx.env_layer->resolved_env : std::map<std::string, std::string>{});
    if (!res) return std::unexpected(OrchestrationError{res.error().message});
    Json out = Json::object();
    out["text"] = Json(res->text);
    out["model"] = Json(res->model);
    return out;
  };

  int attempts = std::max(0, retries) + 1;
  std::expected<Json, OrchestrationError> last_res = std::unexpected(OrchestrationError{"Step did not execute"});
  for (int attempt = 0; attempt < attempts; ++attempt) {
    last_res = run_once();
    if (last_res.has_value()) return last_res;
  }
  return last_res;
}

Workflow& Workflow::add(Step step) {
  WorkflowItem item;
  item.type = WorkflowItem::Type::Single;
  item.single = std::move(step);
  items.push_back(std::move(item));
  return *this;
}

Workflow& Workflow::add_parallel(std::vector<Step> steps) {
  WorkflowItem item;
  item.type = WorkflowItem::Type::Parallel;
  item.parallel = std::move(steps);
  items.push_back(std::move(item));
  return *this;
}

Workflow& Workflow::add_branch(Step::CondFn cond, std::vector<Step> then_steps, std::vector<Step> else_steps) {
  WorkflowItem item;
  item.type = WorkflowItem::Type::Branch;
  item.branch_cond = std::move(cond);
  item.then_steps = std::move(then_steps);
  item.else_steps = std::move(else_steps);
  items.push_back(std::move(item));
  return *this;
}

std::expected<WorkflowResult, OrchestrationError> Workflow::run(OrchestrationContext& ctx,
                                                                DurableRunStore* durable,
                                                                std::string run_id) const {
  auto t0 = std::chrono::steady_clock::now();
  WorkflowResult res;
  res.run_id = run_id.empty() ? ("wf_" + std::to_string(t0.time_since_epoch().count())) : std::move(run_id);

  DurableRunRecord drec;
  drec.run_id = res.run_id;
  drec.kind = "workflow";
  drec.name = name;
  drec.status = "running";
  drec.state = ctx.state;

  if (durable) {
    auto existing = durable->load(res.run_id);
    if (!existing) return std::unexpected(existing.error());
    if (existing->has_value()) {
      drec = **existing;
      if (drec.state.is_object()) ctx.state = drec.state;
      for (const auto& [k, v] : drec.completed_steps.as_object()) {
        ctx.steps.insert_or_assign(k, v);
        res.step_outputs.insert_or_assign(k, v);
      }
    }
  }

  auto exec_step = [&](const Step& st) -> std::expected<void, OrchestrationError> {
    if (ctx.steps.contains(st.id) && res.step_outputs.contains(st.id)) {
      res.final_output = res.step_outputs[st.id];
      return {};
    }
    if (st.when && !st.when(ctx)) return {};
    auto out = st.execute(ctx);
    if (!out) return std::unexpected(out.error());
    ctx.steps.insert_or_assign(st.id, *out);
    res.step_outputs.insert_or_assign(st.id, *out);
    res.final_output = *out;
    if (durable) {
      drec.state = ctx.state;
      drec.completed_steps[st.id] = *out;
      (void)durable->save(drec);
    }
    return {};
  };

  for (const auto& item : items) {
    if (item.type == WorkflowItem::Type::Single) {
      auto ok = exec_step(item.single);
      if (!ok) return std::unexpected(ok.error());
    } else if (item.type == WorkflowItem::Type::Branch) {
      const auto& chosen = (item.branch_cond && item.branch_cond(ctx)) ? item.then_steps : item.else_steps;
      for (const auto& st : chosen) {
        auto ok = exec_step(st);
        if (!ok) return std::unexpected(ok.error());
      }
    } else if (item.type == WorkflowItem::Type::Parallel) {
      std::mutex mtx;
      std::optional<OrchestrationError> first_err;
      {
        std::vector<std::jthread> workers;
        workers.reserve(item.parallel.size());
        for (const auto& st : item.parallel) {
          OrchestrationContext local_ctx = ctx;
          workers.emplace_back([&, st, local_ctx]() mutable {
            if (st.when && !st.when(local_ctx)) return;
            auto out = st.execute(local_ctx);
            std::lock_guard lock(mtx);
            if (!out) {
              if (!first_err) first_err = out.error();
            } else {
              ctx.steps.insert_or_assign(st.id, *out);
              res.step_outputs.insert_or_assign(st.id, *out);
              res.final_output = *out;
              if (durable) drec.completed_steps[st.id] = *out;
            }
          });
        }
      }
      if (first_err) return std::unexpected(*first_err);
      if (durable) {
        drec.state = ctx.state;
        (void)durable->save(drec);
      }
    }
  }

  res.state = ctx.state;
  res.duration_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
  if (durable) {
    drec.status = "completed";
    drec.state = ctx.state;
    (void)durable->save(drec);
  }
  return res;
}

DAG& DAG::add_node(Step step, std::vector<std::string> depends_on) {
  std::string id = step.id;
  nodes_.insert_or_assign(id, Node{.step = std::move(step), .depends_on = std::move(depends_on)});
  return *this;
}

DAG& DAG::add_edge(std::string from, std::string to) {
  edges_.emplace_back(std::move(from), std::move(to));
  return *this;
}

std::expected<DagTopology, OrchestrationError> DAG::validate() const {
  if (nodes_.empty()) {
    return std::unexpected(OrchestrationError{"[Liate DAG Error]: DAG must define at least one node."});
  }

  Json nodes_obj = Json::object();
  for (const auto& [id, node] : nodes_) {
    Json n = Json::object();
    if (!node.depends_on.empty()) {
      Json deps = Json::array();
      for (const auto& d : node.depends_on) deps.push_back(Json(d));
      n["dependsOn"] = std::move(deps);
    }
    nodes_obj[id] = std::move(n);
  }

  Json edges_arr = Json::array();
  for (const auto& [from, to] : edges_) {
    Json e = Json::object();
    e["from"] = Json(from);
    e["to"] = Json(to);
    edges_arr.push_back(std::move(e));
  }

  Json dag_json = Json::object();
  dag_json["nodes"] = std::move(nodes_obj);
  dag_json["edges"] = std::move(edges_arr);

  auto rust_res = RustBridge::aum_validate_dag(dag_json.dump());
  if (!rust_res) {
    return std::unexpected(OrchestrationError{"[Liate DAG Error]: " + rust_res.error().message});
  }
  auto parsed = Json::parse(*rust_res);
  if (!parsed || !parsed->is_object()) {
    return std::unexpected(OrchestrationError{"Invalid JSON returned by Rust AUM DAG validator"});
  }
  const Json& data = (*parsed)["data"];
  DagTopology topo;
  for (const auto& id : data["order"].as_array()) {
    topo.order.push_back(id.as_string_or(""));
  }
  for (const auto& wave : data["waves"].as_array()) {
    std::vector<std::string> w;
    for (const auto& id : wave.as_array()) w.push_back(id.as_string_or(""));
    topo.waves.push_back(std::move(w));
  }
  for (const auto& [k, v] : data["parents"].as_object()) {
    std::vector<std::string> ps;
    for (const auto& item : v.as_array()) ps.push_back(item.as_string_or(""));
    topo.parents.insert_or_assign(k, std::move(ps));
  }
  for (const auto& [k, v] : data["children"].as_object()) {
    std::vector<std::string> cs;
    for (const auto& item : v.as_array()) cs.push_back(item.as_string_or(""));
    topo.children.insert_or_assign(k, std::move(cs));
  }
  for (const auto& t : data["terminals"].as_array()) {
    topo.terminals.push_back(t.as_string_or(""));
  }
  return topo;
}

std::expected<DagResult, OrchestrationError> DAG::run(OrchestrationContext& ctx,
                                                      DurableRunStore* durable,
                                                      std::string run_id) const {
  auto t0 = std::chrono::steady_clock::now();
  auto topo_res = validate();
  if (!topo_res) return std::unexpected(topo_res.error());
  const DagTopology& topo = *topo_res;

  DagResult res;
  res.run_id = run_id.empty() ? ("dag_" + std::to_string(t0.time_since_epoch().count())) : std::move(run_id);
  res.waves = topo.waves;

  DurableRunRecord drec;
  drec.run_id = res.run_id;
  drec.kind = "dag";
  drec.name = "DAG";
  drec.status = "running";
  drec.state = ctx.state;

  if (durable) {
    auto loaded = durable->load(res.run_id);
    if (!loaded) return std::unexpected(loaded.error());
    if (loaded->has_value()) {
      drec = **loaded;
      if (drec.state.is_object()) ctx.state = drec.state;
      for (const auto& [k, v] : drec.completed_steps.as_object()) {
        ctx.steps.insert_or_assign(k, v);
        res.node_outputs.insert_or_assign(k, v);
        res.visited_nodes.push_back(k);
      }
    }
  }

  // Execute waves in topological order; every wave's independent nodes run concurrently across std::jthread
  for (const auto& wave : topo.waves) {
    std::mutex mtx;
    std::optional<OrchestrationError> first_err;
    {
      std::vector<std::jthread> workers;
      for (const auto& node_id : wave) {
        if (res.node_outputs.contains(node_id)) continue;
        auto it = nodes_.find(node_id);
        if (it == nodes_.end()) continue;
        const Step& step = it->second.step;
        OrchestrationContext local_ctx = ctx;

        workers.emplace_back([&, node_id, step, local_ctx]() mutable {
          if (step.when && !step.when(local_ctx)) {
            std::lock_guard lock(mtx);
            res.skipped_nodes.push_back(node_id);
            return;
          }
          auto out = step.execute(local_ctx);
          std::lock_guard lock(mtx);
          if (!out) {
            if (!first_err) first_err = out.error();
          } else {
            ctx.steps.insert_or_assign(node_id, *out);
            res.node_outputs.insert_or_assign(node_id, *out);
            res.visited_nodes.push_back(node_id);
            if (durable) drec.completed_steps[node_id] = *out;
          }
        });
      }
    }
    if (first_err) return std::unexpected(*first_err);
    if (durable) {
      drec.state = ctx.state;
      (void)durable->save(drec);
    }
  }

  res.state = ctx.state;
  res.duration_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
  if (durable) {
    drec.status = "completed";
    (void)durable->save(drec);
  }
  return res;
}

Graph& Graph::add_node(Step step) {
  std::string id = step.id;
  nodes_.insert_or_assign(id, std::move(step));
  return *this;
}

Graph& Graph::set_entry(std::string node_id) {
  entry = std::move(node_id);
  return *this;
}

Graph& Graph::add_edge(std::string from, std::string to) {
  static_edges_.insert_or_assign(std::move(from), std::move(to));
  return *this;
}

Graph& Graph::add_conditional_edges(std::string from, RouterFn router) {
  cond_edges_.insert_or_assign(std::move(from), ConditionalEdge{.router = std::move(router)});
  return *this;
}

std::expected<GraphResult, OrchestrationError> Graph::run(OrchestrationContext& ctx) const {
  auto t0 = std::chrono::steady_clock::now();
  if (entry.empty() || !nodes_.contains(entry)) {
    return std::unexpected(OrchestrationError{"[Liate Graph Error]: Entry node '" + entry + "' not found."});
  }

  GraphResult res;
  std::string current = entry;
  for (int i = 0; i < std::max(1, max_steps) && current != END; ++i) {
    auto it = nodes_.find(current);
    if (it == nodes_.end()) {
      return std::unexpected(OrchestrationError{"[Liate Graph Error]: Unknown graph node '" + current + "'"});
    }
    auto out = it->second.execute(ctx);
    if (!out) return std::unexpected(out.error());
    ctx.steps.insert_or_assign(current, *out);
    res.node_outputs.insert_or_assign(current, *out);
    res.visited_nodes.push_back(current);

    if (auto cit = cond_edges_.find(current); cit != cond_edges_.end() && cit->second.router) {
      current = cit->second.router(ctx);
    } else if (auto sit = static_edges_.find(current); sit != static_edges_.end()) {
      current = sit->second;
    } else {
      current = END;
    }
  }

  if (current != END) {
    return std::unexpected(OrchestrationError{"[Liate Graph Error]: Exceeded max_steps without reaching END."});
  }

  res.final_state = ctx.state;
  res.duration_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
  return res;
}

std::expected<PlanResult, OrchestrationError> Plan::run(std::string_view goal,
                                                        const std::vector<Step>& proposed_steps,
                                                        OrchestrationContext& ctx,
                                                        bool require_approval,
                                                        bool approved,
                                                        CheckpointStore* checkpoints) {
  PlanResult res;
  res.goal = std::string(goal);
  res.plan_steps = proposed_steps;
  ctx.goal = res.goal;

  if (require_approval && !approved) {
    res.waiting_approval = true;
    if (checkpoints) {
      CheckpointSnapshot snap;
      snap.checkpoint_id = CheckpointStore::create_id();
      snap.agent_name = "Planner";
      snap.status = CheckpointStatus::Paused;
      auto saved = checkpoints->save(snap);
      if (saved) res.checkpoint_id = saved->checkpoint_id;
    }
    return res;
  }

  for (const auto& step : proposed_steps) {
    auto out = step.execute(ctx);
    if (!out) return std::unexpected(out.error());
    ctx.steps.insert_or_assign(step.id, *out);
    res.step_outputs.insert_or_assign(step.id, *out);
    res.final_output = *out;
  }
  return res;
}

}  // namespace liate
