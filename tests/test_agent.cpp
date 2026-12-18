#include "liate/agent.hpp"

#include <cassert>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <set>

using namespace liate;

int main() {
  // 1. ReActLoop multi-step tool dispatch + HITL pause/resume with updated arguments
  auto tmp_dir = std::filesystem::temp_directory_path() / "liate_cpp_agent_test";
  std::filesystem::remove_all(tmp_dir);
  std::filesystem::create_directories(tmp_dir);

  Agent agent;
  agent.agent.name = "ReactTestAgent";
  agent.agent.intent = "Compute expressions accurately.";
  agent.llm = "sarvam/sarvam-105b";
  agent.tools = {"builtin:math"};
  agent.base_dir = tmp_dir;

  int call_count = 0;
  AgentRunOptions opts;
  opts.require_approval_tools = {"math"};
  opts.extract_structured_json = true;
  opts.llm_caller = [&](const std::vector<LlmMessage>& msgs, const LlmChatOptions&) -> std::expected<LlmChatResponse, LlmError> {
    ++call_count;
    LlmChatResponse r;
    r.model = "sarvam-105b";
    if (call_count == 1) {
      r.tool_calls.push_back(LlmToolCall{
          .id = "tc_1",
          .name = "math",
          .arguments = Json::parse(R"({"expression":"10 * 2"})").value(),
      });
      return r;
    }
    // Second LLM turn must see the approved/edited math tool result (50, not 20!)
    const std::string& last_tool_out = msgs.back().content;
    r.text = "```json\n{\"answer\":" + std::to_string(Json::parse(last_tool_out).value()["result"].as_int()) + "}\n```";
    return r;
  };

  auto paused_res = agent.run("Compute with approval", opts);
  assert(paused_res.has_value());
  assert(paused_res->paused == true);
  assert(!paused_res->checkpoint_id.empty());

  ApprovalDecision decision;
  decision.approved = true;
  decision.updated_args["math"] = Json::parse(R"({"expression":"10 * 5"})").value();

  AgentRunOptions resume_opts;
  resume_opts.llm_caller = opts.llm_caller;
  resume_opts.extract_structured_json = true;
  auto resumed = agent.resume(paused_res->checkpoint_id, decision, resume_opts);
  assert(resumed.has_value());
  assert(resumed->paused == false);
  assert(resumed->structured_data.has_value());
  assert((*resumed->structured_data)["answer"].as_int() == 50);

  // 2. Durable Workflow (single + parallel std::jthread + branch + idempotent SQLite resume)
  DurableRunStore durable(":memory:");
  OrchestrationContext wctx;
  wctx.goal = "Build Liate";
  wctx.state["tier"] = Json("enterprise");

  int s1_runs = 0;
  Workflow wf;
  wf.name = "DurableTestWF";
  wf.add(Step::make_fn("s1", [&](OrchestrationContext& c) {
    ++s1_runs;
    c.state["step1"] = Json("done");
    return Json("ok-1");
  }));
  wf.add_parallel({
      Step::make_fn("p1", [](OrchestrationContext&) { return Json(10); }),
      Step::make_fn("p2", [](OrchestrationContext&) { return Json(20); }),
  });
  wf.add_branch([](const OrchestrationContext& c) { return c.state["tier"].as_string() == "enterprise"; },
                {Step::make_fn("b_yes", [](OrchestrationContext&) { return Json("vip"); })});

  auto wf_res1 = wf.run(wctx, &durable, "run-durable-1");
  assert(wf_res1.has_value() && s1_runs == 1);
  assert(wf_res1->step_outputs["b_yes"].as_string() == "vip");

  // Re-running same durable run_id must skip already-completed steps idempotently
  OrchestrationContext wctx2;
  auto wf_res2 = wf.run(wctx2, &durable, "run-durable-1");
  assert(wf_res2.has_value() && s1_runs == 1);

  // 3. DAG validated through Rust AUM + std::jthread waves + cycle rejection
  DAG dag;
  dag.add_node(Step::make_fn("fetch_a", [](OrchestrationContext&) { return Json("A"); }));
  dag.add_node(Step::make_fn("fetch_b", [](OrchestrationContext&) { return Json("B"); }));
  dag.add_node(
      Step::make_fn("merge", [](OrchestrationContext& c) {
        return Json(c.steps["fetch_a"].as_string() + "+" + c.steps["fetch_b"].as_string());
      }),
      {"fetch_a", "fetch_b"});

  OrchestrationContext dctx;
  auto dag_res = dag.run(dctx);
  assert(dag_res.has_value());
  assert(dag_res->waves.size() == 2);
  assert(dag_res->waves[0].size() == 2);
  assert(dag_res->node_outputs["merge"].as_string() == "A+B");

  DAG cyclic;
  cyclic.add_node(Step::make_fn("a", [](OrchestrationContext&) { return Json(1); }), {"b"});
  cyclic.add_node(Step::make_fn("b", [](OrchestrationContext&) { return Json(2); }), {"a"});
  assert(!cyclic.validate().has_value());

  // 4. Graph cyclic state machine -> END + Plan HITL approval
  Graph g;
  g.set_entry("inc");
  g.add_node(Step::make_fn("inc", [](OrchestrationContext& c) {
    int64_t n = c.state["count"].as_int(0) + 1;
    c.state["count"] = Json(n);
    return Json(n);
  }));
  g.add_conditional_edges("inc", [](const OrchestrationContext& c) {
    return c.state["count"].as_int(0) >= 3 ? std::string(Graph::END) : std::string("inc");
  });
  OrchestrationContext gctx;
  auto g_res = g.run(gctx);
  assert(g_res.has_value());
  assert(g_res->visited_nodes.size() == 3);
  assert(g_res->final_state["count"].as_int() == 3);

  CheckpointStore plan_chk;
  OrchestrationContext pctx;
  auto p_wait = Plan::run("Ship C++", {Step::make_fn("build", [](OrchestrationContext&) { return Json("ok"); })},
                          pctx, true, false, &plan_chk);
  assert(p_wait.has_value() && p_wait->waiting_approval == true && !p_wait->checkpoint_id.empty());

  // 5. MultiAgent Parallel + Synthesizer
  MultiAgent team;
  team.name = "LiateCoreTeam";
  team.mode = MultiAgentMode::Parallel;
  team.add_member("rust_dev", [](const std::string&, MultiAgentContext&) { return std::string("AUM+OM+rmcp ready"); });
  team.add_member("cpp_dev", [](const std::string&, MultiAgentContext&) { return std::string("C++23 L·I·A·T·E ready"); });
  team.set_synthesizer("lead");
  team.add_member("lead", [](const std::string& input, MultiAgentContext&) { return "FINAL: " + input; });

  auto ma_res = team.run("Ship v0.5.1");
  assert(ma_res.has_value());
  assert(ma_res->final_text.find("AUM+OM+rmcp ready") != std::string::npos);
  assert(ma_res->final_text.find("C++23 L·I·A·T·E ready") != std::string::npos);

  // 6. EvalRunner + Scorers + A2A AgentCard + Agent::from_file(agent.json)
  auto rep = EvalRunner::run(
      "LayerA Eval",
      [](const std::string& q) -> std::expected<std::string, OrchestrationError> { return "Echo: " + q; },
      {EvalCase{.id = "c1",
                .name = "Echo test",
                .input = "Liate",
                .expected = "Echo: Liate",
                .scorers = {EvalScorers::exact_match(), EvalScorers::latency_under_ms(1000.0)}}},
      1.0, 2);
  assert(rep.passed_threshold && rep.passed_cases == 1);

  std::filesystem::path agent_json_path = tmp_dir / "agent.json";
  {
    std::ofstream ofs(agent_json_path);
    ofs << R"({
      "llm": { "default": "sarvam/sarvam-105b", "fast": "groq/llama-3.3-70b" },
      "agent": { "name": "FileAgent", "intent": "Loaded from JSON" },
      "tools": { "builtin": ["math", "datetime"] }
    })";
  }
  auto loaded_agent = Agent::from_file(agent_json_path);
  assert(loaded_agent.has_value());
  assert(loaded_agent->agent.name == "FileAgent");
  assert(loaded_agent->initialize().has_value());
  assert(loaded_agent->tool_registry.has_tool("math"));
  assert(loaded_agent->tool_registry.has_tool("datetime"));
  Json card = loaded_agent->a2a_card("https://agents.liate.dev");
  assert(card["name"].as_string() == "FileAgent");
  assert(card["protocolVersion"].as_string() == "1.0");

  // 7. CodeAct Strategy: persistent Python REPL + Layer [T] RPC bridge + doc() + return_result()
  {
    auto cpp_spec_agent = Agent::from_spec_source(R"(
      #include "liate/agent.hpp"
      class CodeActOpsAgent : public liate::Agent {
       public:
        CodeActOpsAgent() {
          llm = "sarvam/sarvam-105b";
          agent = {
              .name = "CodeActOpsAgent",
              .intent = "Solve tasks by writing Python code cells.",
              .max_steps = 6,
              .strategy = "codeact",
          };
          tools = {"builtin:math"};
        }
      };
    )", tmp_dir);
    assert(cpp_spec_agent.has_value());
    assert(cpp_spec_agent->agent.strategy == "codeact");

    int step_num = 0;
    AgentRunOptions ca_opts;
    ca_opts.extract_structured_json = true;
    ca_opts.llm_caller = [&](const std::vector<LlmMessage>& msgs, const LlmChatOptions& lo)
        -> std::expected<LlmChatResponse, LlmError> {
      ++step_num;
      // Ensure CodeAct system instructions and execute_code tool schema are active
      assert(lo.system_prompt.find("CodeAct Strategy") != std::string::npos);
      assert(lo.tools.is_array() && lo.tools.as_array().size() >= 1);
      assert(lo.tools.at(0)["function"]["name"].as_string() == "execute_code");

      LlmChatResponse r;
      r.model = "sarvam-105b";
      if (step_num == 1) {
        Json args = Json::object();
        args["code"] = Json(
            "d = doc('math')\n"
            "res = self.math(expression='6 * 7')\n"
            "cached = res['result']\n"
            "print('computed', cached)\n");
        r.tool_calls.push_back(LlmToolCall{.id = "ca_1", .name = "execute_code", .arguments = std::move(args)});
        return r;
      }
      // Step 2 verifies prior REPL output arrived cleanly, then reuses `cached` and `d` across steps
      auto tool_msg = Json::parse(msgs.back().content);
      assert(tool_msg.has_value() && (*tool_msg)["ok"].as_bool() == true);
      assert((*tool_msg)["stdout"].as_string().find("computed 42") != std::string::npos);

      Json args = Json::object();
      args["code"] = Json("return_result({'docHasMath': 'math' in d, 'final': cached + 8})\n");
      r.tool_calls.push_back(LlmToolCall{.id = "ca_2", .name = "execute_code", .arguments = std::move(args)});
      return r;
    };

    auto ca_res = cpp_spec_agent->run("Compute 6*7 via math tool and add 8", ca_opts);
    assert(ca_res.has_value());
    assert(!ca_res->paused);
    assert(ca_res->steps.size() == 2);
    assert(ca_res->structured_data.has_value());
    assert((*ca_res->structured_data)["docHasMath"].as_bool() == true);
    assert((*ca_res->structured_data)["final"].as_int() == 50);
  }

  // 8. CodeActValidator blocked constructs + CodeActLoopGuard nudge/stop + HITL checkpoint resume
  {
    CodeActConfig cfg;
    SandboxConfig sb;
    auto bad_issues = CodeActValidator::validate("import os\nos.system('rm -rf /')", cfg, sb);
    assert(!bad_issues.empty());

    CodeActLoopGuard guard(6);
    std::string fp = CodeActLoopGuard::fingerprint("execute_code", Json::parse(R"({"code":"x = 1\n# comment"})").value());
    std::string fp2 = CodeActLoopGuard::fingerprint("execute_code", Json::parse(R"({"code":"  x = 1  "})").value());
    assert(fp == fp2);
    assert(guard.before(fp).verdict == CodeActLoopGuard::Verdict::Allow);
    guard.record(fp, "err1", true);
    assert(guard.before(fp).verdict == CodeActLoopGuard::Verdict::Allow);
    guard.record(fp, "err1", true);
    assert(guard.before(fp).verdict == CodeActLoopGuard::Verdict::Nudge);
    assert(guard.before(fp).verdict == CodeActLoopGuard::Verdict::Stop);

    Agent hitl_ca;
    hitl_ca.agent.name = "HitlCodeActAgent";
    hitl_ca.agent.strategy = "codeact";
    hitl_ca.llm = "sarvam/sarvam-105b";
    hitl_ca.base_dir = tmp_dir;

    AgentRunOptions h_opts;
    h_opts.require_approval_tools = {"execute_code"};
    h_opts.llm_caller = [](const std::vector<LlmMessage>&, const LlmChatOptions&)
        -> std::expected<LlmChatResponse, LlmError> {
      LlmChatResponse r;
      r.model = "sarvam-105b";
      Json args = Json::object();
      args["code"] = Json("return_result(10)");
      r.tool_calls.push_back(LlmToolCall{.id = "ca_hitl", .name = "execute_code", .arguments = std::move(args)});
      return r;
    };

    auto paused_ca = hitl_ca.run("Run supervised code", h_opts);
    assert(paused_ca.has_value() && paused_ca->paused == true && !paused_ca->checkpoint_id.empty());

    ApprovalDecision ca_dec;
    ca_dec.approved = true;
    ca_dec.updated_args["execute_code"] = Json::parse(R"json({"code":"return_result(99)"})json").value();

    AgentRunOptions h_resume;
    h_resume.llm_caller = h_opts.llm_caller;
    auto resumed_ca = hitl_ca.resume(paused_ca->checkpoint_id, ca_dec, h_resume);
    assert(resumed_ca.has_value() && !resumed_ca->paused);
    assert(resumed_ca->text == "99");
  }

  // 9. Zero-Python Embedded C++23 CodeAct VM (def, for, if, in, persistent state, RPC tool bridge, loop budget)
  {
    Agent emb_agent;
    emb_agent.agent.name = "EmbeddedCodeActAgent";
    emb_agent.agent.strategy = "codeact";
    emb_agent.llm = "sarvam/sarvam-105b";
    emb_agent.tools = {"builtin:math"};
    emb_agent.base_dir = tmp_dir;

    int emb_step = 0;
    AgentRunOptions e_opts;
    e_opts.codeact.runtime = "embedded";
    e_opts.extract_structured_json = true;
    e_opts.llm_caller = [&](const std::vector<LlmMessage>& msgs, const LlmChatOptions&)
        -> std::expected<LlmChatResponse, LlmError> {
      ++emb_step;
      LlmChatResponse r;
      r.model = "sarvam-105b";
      if (emb_step == 1) {
        Json args = Json::object();
        args["code"] = Json(
            "d = doc('math')\n"
            "def add_bonus(n, b):\n"
            "    total = n\n"
            "    for k in range(b):\n"
            "        total += 1\n"
            "    return total\n"
            "res = self.math(expression='6 * 7')\n"
            "cached = res['result']\n"
            "print('emb_ok', cached)\n");
        r.tool_calls.push_back(LlmToolCall{.id = "emb_1", .name = "execute_code", .arguments = std::move(args)});
        return r;
      }
      auto msg_json = Json::parse(msgs.back().content);
      assert(msg_json.has_value() && (*msg_json)["ok"].as_bool() == true);
      assert((*msg_json)["stdout"].as_string().find("emb_ok 42") != std::string::npos);

      Json args = Json::object();
      args["code"] = Json(
          "ans = add_bonus(cached, 8)\n"
          "return_result({'docHasMath': 'math' in d, 'final': ans})\n");
      r.tool_calls.push_back(LlmToolCall{.id = "emb_2", .name = "execute_code", .arguments = std::move(args)});
      return r;
    };

    auto emb_res = emb_agent.run("Run zero-Python embedded CodeAct VM", e_opts);
    assert(emb_res.has_value() && !emb_res->paused);
    assert(emb_res->steps.size() == 2);
    assert(emb_res->structured_data.has_value());
    assert((*emb_res->structured_data)["docHasMath"].as_bool() == true);
    assert((*emb_res->structured_data)["final"].as_int() == 50);

    // Infinite loop must halt cleanly via kMaxOps step budget
    auto vm_exec = CodeActRuntime::create_embedded_executor();
    CodeExecutionOutcome inf_out = vm_exec(CodeExecutionRequest{.code = "while True:\n    pass\n"});
    assert(!inf_out.ok);
    assert(inf_out.error_message.find("ExecutionLimitExceeded") != std::string::npos);
  }

  std::filesystem::remove_all(tmp_dir);
  std::cout << "Layer [A] Agent, ReAct, CodeAct, HITL, DAG, Graph, MultiAgent, Eval & A2A C++23 tests passed cleanly!\n";
  return 0;
}
