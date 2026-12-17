#include "liate/orchestrator.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <ctime>
#include <iomanip>
#include <mutex>
#include <sstream>
#include <thread>

namespace liate {

namespace {

std::string utc_now_iso() {
  auto t = std::chrono::system_clock::to_time_t(std::chrono::system_clock::now());
  std::tm tm_utc{};
#ifdef _WIN32
  gmtime_s(&tm_utc, &t);
#else
  gmtime_r(&t, &tm_utc);
#endif
  char buf[32];
  std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%SZ", &tm_utc);
  return std::string(buf);
}

double percentile(const std::vector<double>& sorted, double p) {
  if (sorted.empty()) return 0.0;
  size_t raw = static_cast<size_t>(std::ceil((p / 100.0) * static_cast<double>(sorted.size())));
  size_t idx = raw == 0 ? 0 : std::min(sorted.size() - 1, raw - 1);
  return std::round(sorted[idx] * 1000.0) / 1000.0;
}

}  // namespace

MultiAgent& MultiAgent::add_member(std::string key, MultiAgentMemberFn fn) {
  if (!members_.contains(key)) {
    order_.push_back(key);
  }
  members_.insert_or_assign(std::move(key), std::move(fn));
  return *this;
}

MultiAgent& MultiAgent::add_a2a_member(std::string key, std::string a2a_url, const SandboxConfig* sandbox) {
  SandboxConfig sb = sandbox ? *sandbox : SandboxConfig{};
  return add_member(std::move(key),
                    [url = std::move(a2a_url), sb](const std::string& input, MultiAgentContext&)
                        -> std::expected<std::string, OrchestrationError> {
                      auto rpc = A2A::send_message(url, input, &sb);
                      if (!rpc) return std::unexpected(rpc.error());
                      const Json& res = (*rpc)["result"];
                      if (res.is_object()) {
                        const Json& parts = res["status"]["message"]["parts"];
                        if (parts.is_array() && !parts.as_array().empty()) {
                          return parts.at(0)["text"].as_string_or(res.dump());
                        }
                        if (res["parts"].is_array() && !res["parts"].as_array().empty()) {
                          return res["parts"].at(0)["text"].as_string_or(res.dump());
                        }
                      }
                      return rpc->dump();
                    });
}

MultiAgent& MultiAgent::set_supervisor(std::string key) {
  supervisor_key_ = std::move(key);
  return *this;
}

MultiAgent& MultiAgent::set_synthesizer(std::string key) {
  synthesizer_key_ = std::move(key);
  return *this;
}

std::expected<MultiAgentResult, OrchestrationError> MultiAgent::run(std::string_view goal, Json initial_state) const {
  if (members_.empty()) {
    return std::unexpected(OrchestrationError{"[Liate MultiAgent Error]: Team must register at least one member."});
  }
  auto t_all = std::chrono::steady_clock::now();

  MultiAgentContext mctx;
  mctx.mode = mode;
  mctx.goal = std::string(goal);
  mctx.blackboard_state = initial_state.is_object() ? std::move(initial_state) : Json::object();

  MultiAgentResult res;
  res.name = name;
  res.mode = mode;

  auto call_member = [&](const std::string& key, const std::string& input, int round)
      -> std::expected<std::string, OrchestrationError> {
    auto it = members_.find(key);
    if (it == members_.end()) {
      return std::unexpected(OrchestrationError{"[Liate MultiAgent Error]: Unknown member '" + key + "'"});
    }
    mctx.member_key = key;
    mctx.round = round;
    auto t0 = std::chrono::steady_clock::now();
    auto out = it->second(input, mctx);
    double dur = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    if (!out) return std::unexpected(out.error());

    mctx.outputs.insert_or_assign(key, *out);
    mctx.messages.push_back(
        BlackboardMessage{.from = key, .content = *out, .round = round, .timestamp = utc_now_iso()});
    res.outputs.insert_or_assign(key, *out);
    res.turns.push_back(
        MultiAgentTurn{.member = key, .round = round, .input = input, .output = *out, .duration_ms = dur});
    res.final_text = *out;
    return *out;
  };

  if (mode == MultiAgentMode::Parallel) {
    std::mutex mtx;
    std::optional<OrchestrationError> first_err;
    {
      std::vector<std::jthread> workers;
      for (const auto& key : order_) {
        if (key == synthesizer_key_) continue;
        auto it = members_.find(key);
        if (it == members_.end()) continue;
        MultiAgentContext local_ctx = mctx;
        local_ctx.member_key = key;
        workers.emplace_back([&, key, fn = it->second, local_ctx]() mutable {
          auto t0 = std::chrono::steady_clock::now();
          auto out = fn(local_ctx.goal, local_ctx);
          double dur = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
          std::lock_guard lock(mtx);
          if (!out) {
            if (!first_err) first_err = out.error();
            return;
          }
          mctx.outputs.insert_or_assign(key, *out);
          mctx.messages.push_back(
              BlackboardMessage{.from = key, .content = *out, .round = 1, .timestamp = utc_now_iso()});
          res.outputs.insert_or_assign(key, *out);
          res.turns.push_back(MultiAgentTurn{
              .member = key, .round = 1, .input = local_ctx.goal, .output = *out, .duration_ms = dur});
        });
      }
    }
    if (first_err) return std::unexpected(*first_err);

    std::string combined;
    for (const auto& [k, v] : res.outputs) {
      if (!combined.empty()) combined += "\n\n";
      combined += "[" + k + "]: " + v;
    }
    res.final_text = combined;
    if (!synthesizer_key_.empty() && members_.contains(synthesizer_key_)) {
      auto syn = call_member(synthesizer_key_, combined, 2);
      if (!syn) return std::unexpected(syn.error());
    }
  } else if (mode == MultiAgentMode::Debate || mode == MultiAgentMode::Consensus) {
    int rounds = std::max(1, max_rounds);
    std::string shared = mctx.goal;
    for (int r = 1; r <= rounds; ++r) {
      for (const auto& key : order_) {
        if (key == synthesizer_key_) continue;
        std::string prompt = "Goal: " + mctx.goal + "\nRound " + std::to_string(r) + "\nContext:\n" + shared;
        auto out = call_member(key, prompt, r);
        if (!out) return std::unexpected(out.error());
        shared += "\n[" + key + "]: " + *out;
      }
    }
    if (!synthesizer_key_.empty() && members_.contains(synthesizer_key_)) {
      auto syn = call_member(synthesizer_key_, shared, rounds + 1);
      if (!syn) return std::unexpected(syn.error());
    }
  } else if (mode == MultiAgentMode::Supervisor) {
    std::string sup = supervisor_key_.empty() ? order_.front() : supervisor_key_;
    auto sup_plan = call_member(sup, mctx.goal, 1);
    if (!sup_plan) return std::unexpected(sup_plan.error());
    std::string worker_outputs;
    for (const auto& key : order_) {
      if (key == sup || key == synthesizer_key_) continue;
      auto out = call_member(key, "Goal: " + mctx.goal + "\nSupervisor Plan:\n" + *sup_plan, 1);
      if (!out) return std::unexpected(out.error());
      if (!worker_outputs.empty()) worker_outputs += "\n\n";
      worker_outputs += "[" + key + "]: " + *out;
    }
    std::string synth_target = !synthesizer_key_.empty() ? synthesizer_key_ : sup;
    auto final_out = call_member(synth_target, "Synthesize final answer for:\n" + worker_outputs, 2);
    if (!final_out) return std::unexpected(final_out.error());
  } else {
    // Sequential / Router
    std::string current_input = mctx.goal;
    for (const auto& key : order_) {
      auto out = call_member(key, current_input, 1);
      if (!out) return std::unexpected(out.error());
      current_input = *out;
    }
  }

  res.blackboard_messages = std::move(mctx.messages);
  res.blackboard_state = std::move(mctx.blackboard_state);
  res.duration_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t_all).count();
  return res;
}

EvalScorerFn EvalScorers::exact_match() {
  return [](const std::string&, const std::string& expected, const std::string& actual, double) {
    bool ok = actual == expected;
    return EvalScoreResult{.scorer = "exact_match", .score = ok ? 1.0 : 0.0, .passed = ok, .reason = ok ? "matched" : "mismatch"};
  };
}

EvalScorerFn EvalScorers::contains_expected() {
  return [](const std::string&, const std::string& expected, const std::string& actual, double) {
    bool ok = actual.find(expected) != std::string::npos;
    return EvalScoreResult{
        .scorer = "contains_expected", .score = ok ? 1.0 : 0.0, .passed = ok, .reason = ok ? "contained" : "missing expected text"};
  };
}

EvalScorerFn EvalScorers::valid_json() {
  return [](const std::string&, const std::string&, const std::string& actual, double) {
    bool ok = Json::parse(actual).has_value();
    return EvalScoreResult{.scorer = "valid_json", .score = ok ? 1.0 : 0.0, .passed = ok, .reason = ok ? "valid" : "invalid JSON"};
  };
}

EvalScorerFn EvalScorers::latency_under_ms(double budget_ms) {
  return [budget_ms](const std::string&, const std::string&, const std::string&, double latency_ms) {
    bool ok = latency_ms <= budget_ms;
    return EvalScoreResult{.scorer = "latency_under_ms",
                           .score = ok ? 1.0 : 0.0,
                           .passed = ok,
                           .reason = std::to_string(latency_ms) + "ms vs " + std::to_string(budget_ms) + "ms"};
  };
}

std::string EvalReport::to_markdown() const {
  std::ostringstream oss;
  oss << "# " << suite_name << "\n\n"
      << "- Cases: " << passed_cases << "/" << total_cases << " passed (" << std::fixed << std::setprecision(1)
      << (pass_rate * 100.0) << "%)\n"
      << "- Latency: avg=" << avg_ms << "ms p50=" << p50_ms << "ms p95=" << p95_ms << "ms\n"
      << "- Threshold (" << (min_pass_rate * 100.0) << "%): " << (passed_threshold ? "PASS" : "FAIL") << "\n";
  return oss.str();
}

EvalReport EvalRunner::run(const std::string& suite_name,
                           const TargetFn& target,
                           const std::vector<EvalCase>& cases,
                           double min_pass_rate,
                           size_t concurrency,
                           Tracer* tracer) {
  EvalReport rep;
  rep.suite_name = suite_name;
  rep.total_cases = cases.size();
  rep.min_pass_rate = min_pass_rate;
  rep.results.resize(cases.size());

  std::mutex mtx;
  size_t next_idx = 0;
  size_t workers_n = std::clamp<size_t>(concurrency, 1, std::max<size_t>(1, cases.size()));

  auto worker = [&]() {
    while (true) {
      size_t idx = 0;
      {
        std::lock_guard lock(mtx);
        if (next_idx >= cases.size()) return;
        idx = next_idx++;
      }
      const EvalCase& c = cases[idx];
      std::unique_ptr<ActiveSpan> sp = tracer ? tracer->start_span("eval." + c.id, SpanKind::Eval) : nullptr;
      auto t0 = std::chrono::steady_clock::now();
      auto out = target(c.input);
      double dur = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();

      EvalCaseResult cr;
      cr.id = c.id.empty() ? ("case_" + std::to_string(idx + 1)) : c.id;
      cr.name = c.name.empty() ? cr.id : c.name;
      cr.input = c.input;
      cr.duration_ms = std::round(dur * 1000.0) / 1000.0;

      if (!out) {
        cr.error = out.error().message;
        cr.passed = false;
        if (sp) sp->end("error", cr.error);
      } else {
        cr.output = *out;
        if (sp) sp->end("ok");
        const std::vector<EvalScorerFn>& scorers =
            c.scorers.empty() ? std::vector<EvalScorerFn>{EvalScorers::contains_expected()} : c.scorers;
        double sum = 0.0;
        bool all_ok = true;
        for (const auto& sc : scorers) {
          EvalScoreResult sr = sc(c.input, c.expected, cr.output, cr.duration_ms);
          sum += sr.score;
          if (!sr.passed) all_ok = false;
          cr.scores.push_back(std::move(sr));
        }
        cr.avg_score = scorers.empty() ? 1.0 : (sum / static_cast<double>(scorers.size()));
        cr.passed = all_ok;
      }
      rep.results[idx] = std::move(cr);
    }
  };

  {
    std::vector<std::jthread> pool;
    pool.reserve(workers_n);
    for (size_t i = 0; i < workers_n; ++i) pool.emplace_back(worker);
  }

  std::vector<double> durs;
  double total_dur = 0.0;
  for (const auto& r : rep.results) {
    durs.push_back(r.duration_ms);
    total_dur += r.duration_ms;
    if (r.passed) ++rep.passed_cases;
    else ++rep.failed_cases;
  }
  std::sort(durs.begin(), durs.end());
  rep.pass_rate = cases.empty() ? 1.0 : static_cast<double>(rep.passed_cases) / static_cast<double>(cases.size());
  rep.passed_threshold = rep.pass_rate >= min_pass_rate;
  rep.avg_ms = cases.empty() ? 0.0 : (total_dur / static_cast<double>(cases.size()));
  rep.p50_ms = percentile(durs, 50.0);
  rep.p95_ms = percentile(durs, 95.0);
  return rep;
}

Json A2A::build_agent_card(const Json& aum_spec, std::string_view base_url) {
  std::string clean_base(base_url);
  while (!clean_base.empty() && clean_base.back() == '/') clean_base.pop_back();
  std::string a2a_url = clean_base + "/a2a";

  const Json& a = aum_spec["A"];
  std::string name = a.is_object() ? a["name"].as_string_or("LiateAgent") : a.as_string_or("LiateAgent");
  std::string desc = a.is_object() ? a["intent"].as_string_or("Headless Object-Oriented AI Agent") : "Liate Agent";
  std::string ver = a.is_object() ? a["version"].as_string_or("0.1.0") : "0.1.0";

  Json skills = Json::array();
  if (const Json* sk = a.find("skills"); sk && sk->is_array()) {
    for (const auto& s : sk->as_array()) {
      std::string sid = s.as_string_or("");
      if (sid.empty()) continue;
      Json obj = Json::object();
      obj["id"] = Json(sid);
      obj["name"] = Json(sid);
      obj["description"] = Json("Skill: " + sid);
      skills.push_back(std::move(obj));
    }
  }

  Json iface1 = Json::object();
  iface1["url"] = Json(a2a_url);
  iface1["protocolBinding"] = Json("JSONRPC");
  iface1["protocolVersion"] = Json("1.0");
  Json ifaces = Json::array();
  ifaces.push_back(std::move(iface1));

  Json caps = Json::object();
  caps["streaming"] = Json(true);
  caps["pushNotifications"] = Json(false);
  caps["stateTransitionHistory"] = Json(true);

  Json card = Json::object();
  card["name"] = Json(name);
  card["description"] = Json(desc);
  card["url"] = Json(a2a_url);
  card["version"] = Json(ver);
  card["protocolVersion"] = Json("1.0");
  card["supportedInterfaces"] = std::move(ifaces);
  card["capabilities"] = std::move(caps);
  card["skills"] = std::move(skills);
  card["supportsAuthenticatedExtendedCard"] = Json(false);
  return card;
}

std::expected<Json, OrchestrationError> A2A::send_message(std::string_view a2a_url,
                                                          std::string_view text,
                                                          const SandboxConfig* sandbox,
                                                          const std::map<std::string, std::string>& headers) {
  Json part = Json::object();
  part["kind"] = Json("text");
  part["text"] = Json(text);
  Json parts = Json::array();
  parts.push_back(std::move(part));

  Json msg = Json::object();
  msg["role"] = Json("user");
  msg["parts"] = std::move(parts);

  Json params = Json::object();
  params["message"] = std::move(msg);

  Json req = Json::object();
  req["jsonrpc"] = Json("2.0");
  req["id"] = Json(1);
  req["method"] = Json("message/send");
  req["params"] = std::move(params);

  std::map<std::string, std::string> hdrs = headers;
  hdrs["Content-Type"] = "application/json";

  auto http_res = HttpClient::request("POST", a2a_url, hdrs, req.dump(), 30000, sandbox);
  if (!http_res) return std::unexpected(OrchestrationError{http_res.error().message});
  if (http_res->status_code < 200 || http_res->status_code >= 300) {
    return std::unexpected(
        OrchestrationError{"A2A HTTP " + std::to_string(http_res->status_code) + ": " + http_res->body});
  }
  auto parsed = Json::parse(http_res->body);
  if (!parsed) return std::unexpected(OrchestrationError{"Invalid A2A JSON-RPC response"});
  return *parsed;
}

}  // namespace liate
