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

  std::filesystem::remove_all(tmp_dir);
  std::cout << "Layer [A] Agent, ReAct, HITL, DAG, Graph, MultiAgent, Eval & A2A C++23 tests passed cleanly!\n";
  return 0;
}
