#include "liate/agent.hpp"
#include "liate/orchestrator.hpp"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <random>

namespace liate {

namespace {

std::string to_lower_copy(std::string_view s) {
  std::string out(s);
  std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return out;
}

std::string gen_run_id() {
  static thread_local std::mt19937_64 rng(std::random_device{}());
  static constexpr char kHex[] = "0123456789abcdef";
  std::string out = "run_";
  for (int i = 0; i < 16; ++i) {
    out.push_back(kHex[rng() & 0xF]);
  }
  return out;
}

bool needs_approval(const std::vector<LlmToolCall>& calls, const AgentRunOptions& opts) {
  if (calls.empty()) return false;
  if (opts.require_approval_all) return true;
  if (opts.require_approval_tools.empty()) return false;
  for (const auto& tc : calls) {
    std::string ln = to_lower_copy(tc.name);
    for (const auto& rule : opts.require_approval_tools) {
      if (to_lower_copy(rule) == ln) return true;
    }
  }
  return false;
}

std::vector<AgentStepResult> run_tool_batch(const std::vector<LlmToolCall>& calls,
                                            const ToolRegistry& tools,
                                            Session& memory,
                                            const ToolContext& tool_ctx,
                                            const std::shared_ptr<AgentLogger>& logger,
                                            std::string_view agent_name,
                                            const std::string& run_id,
                                            const std::string& trace_id) {
  std::vector<AgentStepResult> results;
  for (const auto& tc : calls) {
    auto res = tools.execute(tc.name, tc.arguments, tool_ctx);
    AgentStepResult item;
    item.tool_call_id = tc.id;
    item.tool_name = tc.name;
    if (res) {
      item.result = *res;
      item.is_error = false;
      if (logger) {
        Json meta = Json::object();
        meta["tool"] = Json(tc.name);
        meta["toolCallId"] = Json(tc.id);
        (void)logger->log(LogLevel::Info, std::string(agent_name), "tool.result", item.result, meta, run_id, trace_id);
      }
    } else {
      item.result = "Error executing tool '" + tc.name + "': " + res.error().message;
      item.is_error = true;
      if (logger) {
        (void)logger->log(LogLevel::Error, std::string(agent_name), "tool.error", item.result, Json(), run_id, trace_id);
      }
    }
    (void)memory.append(LlmMessage{.role = "tool", .content = item.result, .tool_call_id = tc.id});
    results.push_back(std::move(item));
  }
  return results;
}

LlmChatOptions build_llm_opts(const AgentRunOptions& opts,
                              const ToolRegistry& tools,
                              LayerE& env_layer,
                              std::string_view trace_id) {
  LlmChatOptions lo;
  lo.model = opts.model;
  lo.system_prompt = opts.system_prompt;
  lo.api_key = opts.api_key;
  lo.base_url = opts.base_url;
  lo.endpoint = opts.endpoint;
  lo.temperature = opts.temperature;
  lo.max_tokens = opts.max_tokens;
  lo.stream = opts.stream;
  lo.on_token = opts.on_token;
  lo.on_reasoning_token = opts.on_reasoning_token;
  lo.logger = env_layer.logger;
  lo.tracer = env_layer.tracer;
  lo.sandbox = env_layer.sandbox;
  lo.trace_id = std::string(trace_id);

  Json tools_arr = tools.to_openai_tools();
  if (tools_arr.is_array() && !tools_arr.as_array().empty()) {
    lo.tools = std::move(tools_arr);
  }
  return lo;
}

std::expected<AgentRunResult, OrchestrationError> execute_loop_steps(
    int start_step,
    const std::string& resolved_model,
    const std::string& run_id,
    const std::string& trace_id,
    const std::string& agent_name,
    std::vector<AgentStepRecord> existing_steps,
    const ToolRegistry& tools,
    Session& memory,
    LayerE& env_layer,
    CheckpointStore& checkpoints,
    const std::filesystem::path& base_dir,
    const AgentRunOptions& options) {
  auto t_start = std::chrono::steady_clock::now();
  ToolContext tool_ctx{
      .sandbox = env_layer.sandbox,
      .env = env_layer.resolved_env,
      .base_dir = base_dir,
      .logger = env_layer.logger,
  };

  LlmCallerFn caller = options.llm_caller
                           ? options.llm_caller
                           : LlmCallerFn([&](const std::vector<LlmMessage>& msgs, const LlmChatOptions& lo) {
                               return LLMRouter::chat(msgs, lo, env_layer.resolved_env);
                             });

  AgentRunResult final_res;
  final_res.model = resolved_model;
  final_res.run_id = run_id;
  final_res.trace_id = trace_id;
  final_res.steps = std::move(existing_steps);

  for (int step = start_step; step <= std::max(1, options.max_steps); ++step) {
    LlmChatOptions lo = build_llm_opts(options, tools, env_layer, trace_id);
    lo.model = resolved_model;
    lo.agent_name = agent_name;

    auto llm_res = caller(memory.messages(), lo);
    if (!llm_res) {
      return std::unexpected(OrchestrationError{llm_res.error().message});
    }
    if (!llm_res->model.empty()) final_res.model = llm_res->model;
    if (llm_res->usage) {
      final_res.total_usage.prompt_tokens += llm_res->usage->prompt_tokens;
      final_res.total_usage.completion_tokens += llm_res->usage->completion_tokens;
      final_res.total_usage.total_tokens += llm_res->usage->total_tokens;
    }

    (void)memory.append(LlmMessage{
        .role = "assistant",
        .content = llm_res->text,
        .tool_calls = llm_res->tool_calls,
    });

    AgentStepRecord step_rec;
    step_rec.step = step;
    step_rec.thought = llm_res->text;
    step_rec.tool_calls = llm_res->tool_calls;

    if (llm_res->tool_calls.empty()) {
      final_res.steps.push_back(step_rec);
      if (options.on_step) options.on_step(step_rec);
      final_res.text = llm_res->text;
      if (options.extract_structured_json && !llm_res->text.empty()) {
        auto ext = RustBridge::om_extract_json(llm_res->text);
        if (ext) {
          if (auto pj = Json::parse(*ext); pj && pj->contains("data")) {
            final_res.structured_data = (*pj)["data"];
          }
        }
      }
      final_res.duration_ms =
          std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t_start).count();
      return final_res;
    }

    // Check HITL approval gate BEFORE running pending tool calls
    if (needs_approval(llm_res->tool_calls, options)) {
      CheckpointSnapshot snap;
      snap.checkpoint_id = CheckpointStore::create_id();
      snap.agent_name = agent_name;
      snap.session_id = memory.session_id();
      snap.step = step;
      snap.max_steps = options.max_steps;
      snap.model = final_res.model;
      snap.system_instruction = options.system_prompt;
      snap.messages = memory.messages();
      snap.steps = final_res.steps;
      snap.pending_tool_calls = llm_res->tool_calls;
      snap.status = CheckpointStatus::Paused;
      auto saved = checkpoints.save(snap);
      if (!saved) return std::unexpected(saved.error());

      final_res.paused = true;
      final_res.checkpoint_id = saved->checkpoint_id;
      final_res.pending_tool_calls = llm_res->tool_calls;
      final_res.text = llm_res->text;
      final_res.duration_ms =
          std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t_start).count();
      return final_res;
    }

    step_rec.tool_results =
        run_tool_batch(llm_res->tool_calls, tools, memory, tool_ctx, env_layer.logger, agent_name, run_id, trace_id);
    final_res.steps.push_back(step_rec);
    if (options.on_step) options.on_step(step_rec);
  }

  return std::unexpected(OrchestrationError{
      "Layer [A] ReActLoop reached max_steps (" + std::to_string(options.max_steps) + ") without final answer."});
}

}  // namespace

std::expected<AgentRunResult, OrchestrationError> ReActLoop::run(
    std::string_view prompt,
    const ToolRegistry& tools,
    Session& memory,
    LayerE& env_layer,
    CheckpointStore& checkpoints,
    const std::filesystem::path& base_dir,
    const AgentRunOptions& options) {
  if (options.model.empty() && !options.llm_caller) {
    return std::unexpected(OrchestrationError{"ReActLoop requires Layer [L] model or custom llm_caller"});
  }

  auto loaded = memory.load();
  if (!loaded) return std::unexpected(OrchestrationError{loaded.error().message});
  if (memory.messages().empty() && !options.system_prompt.empty()) {
    (void)memory.append(LlmMessage{.role = "system", .content = options.system_prompt});
  }
  (void)memory.append(LlmMessage{.role = "user", .content = std::string(prompt)});

  std::string run_id = options.run_id.empty() ? gen_run_id() : options.run_id;
  std::string trace_id = options.trace_id;
  std::unique_ptr<ActiveSpan> span;
  if (env_layer.tracer) {
    span = env_layer.tracer->start_span("agent.react", SpanKind::Agent, trace_id);
    trace_id = span->trace_id();
  }

  auto res = execute_loop_steps(1, options.model, run_id, trace_id, "LiateAgent", {}, tools, memory, env_layer,
                                checkpoints, base_dir, options);
  if (span) {
    span->end(res.has_value() ? "ok" : "error", res.has_value() ? "" : res.error().message);
  }
  return res;
}

std::expected<AgentRunResult, OrchestrationError> ReActLoop::resume(
    std::string_view checkpoint_id,
    const ApprovalDecision& decision,
    const ToolRegistry& tools,
    Session& memory,
    LayerE& env_layer,
    CheckpointStore& checkpoints,
    const std::filesystem::path& base_dir,
    const AgentRunOptions& options) {
  auto snap_res = checkpoints.get(checkpoint_id);
  if (!snap_res) return std::unexpected(snap_res.error());
  if (!snap_res->has_value()) {
    return std::unexpected(OrchestrationError{"Checkpoint not found: '" + std::string(checkpoint_id) + "'"});
  }
  CheckpointSnapshot snap = **snap_res;
  if (snap.status != CheckpointStatus::Paused) {
    return std::unexpected(OrchestrationError{"Checkpoint '" + snap.checkpoint_id + "' is not paused"});
  }

  // Rehydrate memory with saved conversation messages
  (void)memory.clear();
  (void)memory.append(snap.messages);

  if (!decision.approved) {
    snap.status = CheckpointStatus::Rejected;
    (void)checkpoints.save(snap);
    AgentRunResult rejected;
    rejected.checkpoint_id = snap.checkpoint_id;
    rejected.model = snap.model;
    rejected.steps = snap.steps;
    rejected.text = decision.reason.empty() ? "Execution rejected by HITL reviewer." : decision.reason;
    return rejected;
  }

  std::vector<LlmToolCall> approved_calls = snap.pending_tool_calls;
  for (auto& tc : approved_calls) {
    if (auto it = decision.updated_args.find(tc.id); it != decision.updated_args.end()) {
      tc.arguments = it->second;
    } else if (auto it2 = decision.updated_args.find(tc.name); it2 != decision.updated_args.end()) {
      tc.arguments = it2->second;
    }
  }

  ToolContext tool_ctx{
      .sandbox = env_layer.sandbox,
      .env = env_layer.resolved_env,
      .base_dir = base_dir,
      .logger = env_layer.logger,
  };
  std::string run_id = options.run_id.empty() ? gen_run_id() : options.run_id;

  AgentStepRecord resumed_step;
  resumed_step.step = snap.step;
  resumed_step.tool_calls = approved_calls;
  resumed_step.tool_results =
      run_tool_batch(approved_calls, tools, memory, tool_ctx, env_layer.logger, snap.agent_name, run_id, options.trace_id);

  std::vector<AgentStepRecord> steps = snap.steps;
  steps.push_back(std::move(resumed_step));

  snap.status = CheckpointStatus::Completed;
  snap.pending_tool_calls.clear();
  (void)checkpoints.save(snap);

  AgentRunOptions merged_opts = options;
  if (merged_opts.model.empty()) merged_opts.model = snap.model;
  if (merged_opts.system_prompt.empty()) merged_opts.system_prompt = snap.system_instruction;
  if (merged_opts.max_steps <= 0) merged_opts.max_steps = snap.max_steps;
  // Disable repeating approval on identical calls unless user explicitly re-requested it in resume options
  if (!options.require_approval_all && options.require_approval_tools.empty()) {
    merged_opts.require_approval_all = false;
    merged_opts.require_approval_tools.clear();
  }

  return execute_loop_steps(snap.step + 1, merged_opts.model, run_id, options.trace_id, snap.agent_name, std::move(steps),
                              tools, memory, env_layer, checkpoints, base_dir, merged_opts);
}

}  // namespace liate
