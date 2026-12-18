#include "liate/agent.hpp"
#include "liate/orchestrator.hpp"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstdio>
#include <random>
#include <sstream>

namespace liate {

std::string agent_strategy_to_string(AgentStrategy strategy) {
  switch (strategy) {
    case AgentStrategy::ReAct: return "react";
    case AgentStrategy::CodeAct: return "codeact";
    case AgentStrategy::Auto: return "auto";
  }
  return "auto";
}

std::optional<AgentStrategy> parse_agent_strategy(std::string_view raw) {
  std::string lower(raw);
  std::transform(lower.begin(), lower.end(), lower.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  if (lower == "react") return AgentStrategy::ReAct;
  if (lower == "codeact") return AgentStrategy::CodeAct;
  if (lower == "auto") return AgentStrategy::Auto;
  return std::nullopt;
}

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
  for (int i = 0; i < 16; ++i) out.push_back(kHex[rng() & 0xF]);
  return out;
}

std::string stable_outcome_hash(std::string_view input) {
  uint64_t h = 14695981039346656037ULL;
  for (unsigned char c : input) {
    h ^= c;
    h *= 1099511628211ULL;
  }
  char buf[17];
  std::snprintf(buf, sizeof(buf), "%016llx", static_cast<unsigned long long>(h));
  return std::string(buf);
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

std::string format_code_outcome_json(const CodeExecutionOutcome& out) {
  Json res = Json::object();
  res["ok"] = Json(out.ok);
  if (!out.stdout_text.empty()) res["stdout"] = Json(out.stdout_text);
  if (!out.stderr_text.empty()) res["stderr"] = Json(out.stderr_text);
  if (out.has_final_result) {
    res["hasFinal"] = Json(true);
    res["result"] = out.result_json;
  }
  if (!out.error_message.empty()) res["error"] = Json(out.error_message);
  return res.dump();
}

std::string result_json_to_text(const std::string& raw_json) {
  if (auto parsed = Json::parse(raw_json)) {
    if (parsed->is_string()) return parsed->as_string();
    return parsed->dump();
  }
  return raw_json;
}

LlmChatOptions build_codeact_llm_opts(const AgentRunOptions& opts,
                                      const ToolRegistry& tools,
                                      LayerE& env_layer,
                                      std::string_view trace_id) {
  LlmChatOptions lo;
  lo.model = opts.model;
  lo.system_prompt = opts.system_prompt + "\n\n[CodeAct Strategy]\n" + CodeActRuntime::build_tool_doc(tools, "") +
                     "\nAct by calling `execute_code` with Python. State persists across calls.";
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
  lo.tools = CodeActRuntime::openai_tools();
  return lo;
}

struct BatchOutcome {
  std::vector<AgentStepResult> results;
  bool completed = false;
  std::string final_text;
  std::optional<Json> structured_data;
  bool loop_guard_stopped = false;
  std::string loop_guard_error;
};

BatchOutcome run_codeact_batch(const std::vector<LlmToolCall>& calls,
                               const ToolRegistry& tools,
                               Session& memory,
                               LayerE& env_layer,
                               const ToolContext& tool_ctx,
                               const std::filesystem::path& base_dir,
                               const AgentRunOptions& options,
                               CodeExecutorFn& executor,
                               CodeActLoopGuard& guard,
                               std::string_view agent_name,
                               const std::string& run_id,
                               const std::string& trace_id) {
  BatchOutcome batch;
  for (const auto& tc : calls) {
    AgentStepResult item;
    item.tool_call_id = tc.id;
    item.tool_name = tc.name;

    if (tc.name == "return_result") {
      const Json& val = tc.arguments.contains("result") ? tc.arguments["result"] : tc.arguments;
      item.result = val.is_string() ? val.as_string() : val.dump();
      item.is_error = false;
      (void)memory.append(LlmMessage{.role = "tool", .content = item.result, .tool_call_id = tc.id});
      batch.results.push_back(item);
      batch.completed = true;
      batch.final_text = item.result;
      if (val.is_object() || val.is_array()) {
        batch.structured_data = val;
      } else if (options.extract_structured_json) {
        if (auto pj = Json::parse(item.result); pj) batch.structured_data = *pj;
      }
      return batch;
    }

    if (tc.name == "execute_code" || tc.name == "execute_python" || tc.name == "python_cell") {
      std::string fp = options.codeact.loop_guard ? CodeActLoopGuard::fingerprint("execute_code", tc.arguments) : "";
      if (options.codeact.loop_guard) {
        auto check = guard.before(fp);
        if (check.verdict == CodeActLoopGuard::Verdict::Stop) {
          batch.loop_guard_stopped = true;
          batch.loop_guard_error = check.message;
          return batch;
        }
        if (check.verdict == CodeActLoopGuard::Verdict::Nudge) {
          item.result = check.message;
          item.is_error = true;
          (void)memory.append(LlmMessage{.role = "tool", .content = item.result, .tool_call_id = tc.id});
          batch.results.push_back(std::move(item));
          continue;
        }
      }

      std::string code = tc.arguments["code"].as_string_or("");
      std::string lang = tc.arguments["language"].as_string_or(options.codeact.runtime);
      auto issues = CodeActValidator::validate(code, options.codeact, env_layer.sandbox);
      if (!issues.empty()) {
        std::ostringstream err_oss;
        err_oss << "CodeAct validation rejected code:\n";
        for (const auto& iss : issues) err_oss << "- " << iss << "\n";
        item.result = err_oss.str();
        item.is_error = true;
        if (options.codeact.loop_guard) guard.record(fp, stable_outcome_hash(item.result), true);
        (void)memory.append(LlmMessage{.role = "tool", .content = item.result, .tool_call_id = tc.id});
        batch.results.push_back(std::move(item));
        continue;
      }

      CodeExecutionRequest req;
      req.language = lang;
      req.code = code;
      req.base_dir = base_dir;
      req.timeout_ms = env_layer.sandbox.timeout_ms;
      req.call_tool = [&](std::string_view name, const Json& args) {
        return tools.execute(name, args, tool_ctx);
      };
      req.doc_lookup = [&](std::string_view target) { return CodeActRuntime::build_tool_doc(tools, target); };

      CodeExecutionOutcome out = executor(req);
      item.is_error = !out.ok;
      item.result = format_code_outcome_json(out);

      if (env_layer.logger) {
        Json meta = Json::object();
        meta["tool"] = Json("execute_code");
        meta["hasFinal"] = Json(out.has_final_result);
        meta["isError"] = Json(item.is_error);
        (void)env_layer.logger->log(item.is_error ? LogLevel::Warn : LogLevel::Info,
                                    std::string(agent_name),
                                    item.is_error ? "codeact.error" : "codeact.exec",
                                    item.result,
                                    meta,
                                    run_id,
                                    trace_id);
      }

      if (options.codeact.loop_guard) guard.record(fp, stable_outcome_hash(item.result), item.is_error);
      (void)memory.append(LlmMessage{.role = "tool", .content = item.result, .tool_call_id = tc.id});
      batch.results.push_back(item);

      if (out.ok && out.has_final_result) {
        batch.completed = true;
        batch.final_text = result_json_to_text(out.result_json);
        if (auto pj = Json::parse(out.result_json);
            pj && (pj->is_object() || pj->is_array() || options.extract_structured_json)) {
          batch.structured_data = *pj;
        }
        return batch;
      }
      continue;
    }

    auto res = tools.execute(tc.name, tc.arguments, tool_ctx);
    if (res) {
      item.result = *res;
      item.is_error = false;
    } else {
      item.result = "Error executing tool '" + tc.name + "': " + res.error().message;
      item.is_error = true;
    }
    (void)memory.append(LlmMessage{.role = "tool", .content = item.result, .tool_call_id = tc.id});
    batch.results.push_back(std::move(item));
  }
  return batch;
}

std::expected<AgentRunResult, OrchestrationError> execute_codeact_steps(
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
    const AgentRunOptions& options,
    CodeExecutorFn executor) {
  auto t_start = std::chrono::steady_clock::now();
  ToolContext tool_ctx{
      .sandbox = env_layer.sandbox,
      .env = env_layer.sandbox.env,
      .base_dir = base_dir,
      .logger = env_layer.logger,
  };

  LlmCallerFn caller = options.llm_caller
                           ? options.llm_caller
                           : LlmCallerFn([&](const std::vector<LlmMessage>& msgs, const LlmChatOptions& lo) {
                               return LLMRouter::chat(msgs, lo, env_layer.resolved_env);
                             });

  CodeActLoopGuard guard(options.codeact.loop_window);
  AgentRunResult final_res;
  final_res.model = resolved_model;
  final_res.run_id = run_id;
  final_res.trace_id = trace_id;
  final_res.steps = std::move(existing_steps);

  int text_nudges = 0;
  int json_retries = 0;

  for (int step = start_step; step <= std::max(1, options.max_steps); ++step) {
    LlmChatOptions lo = build_codeact_llm_opts(options, tools, env_layer, trace_id);
    lo.model = resolved_model;
    lo.agent_name = agent_name;

    auto llm_res = caller(memory.messages(), lo);
    if (!llm_res) return std::unexpected(OrchestrationError{llm_res.error().message});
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
      if (options.extract_structured_json) {
        std::optional<Json> extracted;
        if (!llm_res->text.empty()) {
          if (auto ext = RustBridge::om_extract_json(llm_res->text)) {
            if (auto pj = Json::parse(*ext); pj && pj->contains("data")) {
              extracted = (*pj)["data"];
            }
          }
        }
        if (!extracted.has_value() && json_retries < 1 && step < std::max(1, options.max_steps)) {
          ++json_retries;
          final_res.steps.push_back(step_rec);
          if (options.on_step) options.on_step(step_rec);
          (void)memory.append(LlmMessage{
              .role = "user",
              .content = "Validation error: Expected valid JSON or return_result(...) payload. Retry with valid JSON or call execute_code.",
          });
          continue;
        }
        final_res.structured_data = extracted;
      } else if (options.codeact.retry_text_only && final_res.steps.empty() && text_nudges < 1 &&
                 step < std::max(1, options.max_steps)) {
        ++text_nudges;
        final_res.steps.push_back(step_rec);
        if (options.on_step) options.on_step(step_rec);
        (void)memory.append(LlmMessage{
            .role = "user",
            .content = "Plain text does not execute code. Call `execute_code` or `return_result`.",
        });
        continue;
      }

      final_res.steps.push_back(step_rec);
      if (options.on_step) options.on_step(step_rec);
      final_res.text = llm_res->text;
      final_res.duration_ms =
          std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t_start).count();
      return final_res;
    }

    if (needs_approval(llm_res->tool_calls, options)) {
      CheckpointSnapshot snap;
      snap.checkpoint_id = CheckpointStore::create_id();
      snap.agent_name = agent_name;
      snap.session_id = memory.session_id();
      snap.step = step;
      snap.max_steps = options.max_steps;
      snap.model = final_res.model;
      snap.system_instruction = options.system_prompt;
      snap.strategy = "codeact";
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

    auto batch = run_codeact_batch(llm_res->tool_calls, tools, memory, env_layer, tool_ctx, base_dir, options, executor,
                                   guard, agent_name, run_id, trace_id);
    step_rec.tool_results = std::move(batch.results);
    final_res.steps.push_back(step_rec);
    if (options.on_step) options.on_step(step_rec);

    if (batch.loop_guard_stopped) return std::unexpected(OrchestrationError{batch.loop_guard_error});
    if (batch.completed) {
      final_res.text = std::move(batch.final_text);
      if (batch.structured_data.has_value()) final_res.structured_data = std::move(batch.structured_data);
      final_res.duration_ms =
          std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t_start).count();
      return final_res;
    }
  }

  return std::unexpected(OrchestrationError{
      "Layer [A] CodeActLoop reached max_steps (" + std::to_string(options.max_steps) + ") without final result."});
}

}  // namespace

std::expected<AgentRunResult, OrchestrationError> CodeActLoop::run(
    std::string_view prompt,
    const ToolRegistry& tools,
    Session& memory,
    LayerE& env_layer,
    CheckpointStore& checkpoints,
    const std::filesystem::path& base_dir,
    const AgentRunOptions& options) {
  if (options.model.empty() && !options.llm_caller) {
    return std::unexpected(OrchestrationError{"CodeActLoop requires Layer [L] model or custom llm_caller"});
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
    span = env_layer.tracer->start_span("agent.codeact", SpanKind::Agent, trace_id);
    trace_id = span->trace_id();
  }

  CodeExecutorFn executor = options.code_executor
                                ? options.code_executor
                                : CodeActRuntime::create_executor(options.codeact.runtime, base_dir);
  auto res = execute_codeact_steps(1, options.model, run_id, trace_id, "LiateCodeActAgent", {}, tools, memory,
                                   env_layer, checkpoints, base_dir, options, std::move(executor));
  if (span) span->end(res.has_value() ? "ok" : "error", res.has_value() ? "" : res.error().message);
  return res;
}

std::expected<AgentRunResult, OrchestrationError> CodeActLoop::resume(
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

  (void)memory.clear();
  (void)memory.append(snap.messages);

  if (!decision.approved) {
    snap.status = CheckpointStatus::Rejected;
    (void)checkpoints.save(snap);
    AgentRunResult rejected;
    rejected.checkpoint_id = snap.checkpoint_id;
    rejected.model = snap.model;
    rejected.steps = snap.steps;
    rejected.text = decision.reason.empty() ? "CodeAct execution rejected by HITL reviewer." : decision.reason;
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
  CodeExecutorFn executor = options.code_executor
                                ? options.code_executor
                                : CodeActRuntime::create_executor(options.codeact.runtime, base_dir);

  AgentRunOptions merged_opts = options;
  if (merged_opts.model.empty()) merged_opts.model = snap.model;
  if (merged_opts.system_prompt.empty()) merged_opts.system_prompt = snap.system_instruction;
  if (merged_opts.max_steps <= 0) merged_opts.max_steps = snap.max_steps;
  if (!options.require_approval_all && options.require_approval_tools.empty()) {
    merged_opts.require_approval_all = false;
    merged_opts.require_approval_tools.clear();
  }

  CodeActLoopGuard guard(merged_opts.codeact.loop_window);
  auto batch = run_codeact_batch(approved_calls, tools, memory, env_layer, tool_ctx, base_dir, merged_opts, executor,
                                 guard, snap.agent_name, run_id, options.trace_id);

  AgentStepRecord resumed_step;
  resumed_step.step = snap.step;
  resumed_step.tool_calls = approved_calls;
  resumed_step.tool_results = std::move(batch.results);

  std::vector<AgentStepRecord> steps = snap.steps;
  steps.push_back(std::move(resumed_step));

  snap.status = CheckpointStatus::Completed;
  snap.pending_tool_calls.clear();
  (void)checkpoints.save(snap);

  if (batch.loop_guard_stopped) return std::unexpected(OrchestrationError{batch.loop_guard_error});
  if (batch.completed) {
    AgentRunResult done;
    done.checkpoint_id = snap.checkpoint_id;
    done.model = merged_opts.model;
    done.run_id = run_id;
    done.trace_id = options.trace_id;
    done.steps = std::move(steps);
    done.text = std::move(batch.final_text);
    done.structured_data = std::move(batch.structured_data);
    return done;
  }

  return execute_codeact_steps(snap.step + 1, merged_opts.model, run_id, options.trace_id, snap.agent_name,
                               std::move(steps), tools, memory, env_layer, checkpoints, base_dir, merged_opts,
                               std::move(executor));
}

}  // namespace liate
