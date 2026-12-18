#pragma once

#include "liate/env.hpp"
#include "liate/integration.hpp"
#include "liate/json.hpp"
#include "liate/llm.hpp"
#include "liate/tools.hpp"

#include <expected>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace liate {

struct OrchestrationError {
  std::string message;
};

// ============================================================================
// 1. HITL Checkpoints & Durable SQLite3 Execution Store
// ============================================================================

enum class CheckpointStatus { Paused, Completed, Rejected };

std::string checkpoint_status_to_string(CheckpointStatus st);
std::optional<CheckpointStatus> parse_checkpoint_status(std::string_view raw);

struct ApprovalDecision {
  bool approved = false;
  std::string reason;
  std::map<std::string, Json> updated_args;  // keyed by toolCallId or tool name
};

struct AgentStepResult {
  std::string tool_call_id;
  std::string tool_name;
  std::string result;
  bool is_error = false;
};

struct AgentStepRecord {
  int step = 0;
  std::string thought;
  std::vector<LlmToolCall> tool_calls;
  std::vector<AgentStepResult> tool_results;
};

struct CheckpointSnapshot {
  std::string checkpoint_id;
  std::string agent_name;
  std::string session_id;
  int step = 0;
  int max_steps = 10;
  std::string model;
  std::string system_instruction;
  std::string strategy = "react";
  std::vector<LlmMessage> messages;
  std::vector<AgentStepRecord> steps;
  std::vector<LlmToolCall> pending_tool_calls;
  CheckpointStatus status = CheckpointStatus::Paused;
  std::string created_at;
  std::string updated_at;
};

class CheckpointStore {
 public:
  explicit CheckpointStore(std::optional<std::filesystem::path> dir_path = std::nullopt);

  static std::string create_id();
  std::expected<CheckpointSnapshot, OrchestrationError> save(CheckpointSnapshot snapshot);
  std::expected<std::optional<CheckpointSnapshot>, OrchestrationError> get(std::string_view checkpoint_id) const;
  std::vector<CheckpointSnapshot> list(std::optional<CheckpointStatus> status = std::nullopt,
                                       std::string_view agent_name = "") const;
  bool remove(std::string_view checkpoint_id);

 private:
  std::optional<std::filesystem::path> dir_path_;
  mutable std::shared_ptr<std::mutex> mutex_ = std::make_shared<std::mutex>();
  std::map<std::string, CheckpointSnapshot, std::less<>> memory_map_;
};

struct DurableRunRecord {
  std::string run_id;
  std::string kind;  // "workflow", "dag", "graph", "plan"
  std::string name;
  std::string status;  // "running", "completed", "failed"
  Json state = Json::object();
  Json completed_steps = Json::object();  // stepId -> output JSON
  std::string updated_at;
};

class DurableRunStore {
 public:
  explicit DurableRunStore(std::string db_path = ":memory:");
  ~DurableRunStore();

  DurableRunStore(const DurableRunStore&) = delete;
  DurableRunStore& operator=(const DurableRunStore&) = delete;

  std::expected<void, OrchestrationError> save(const DurableRunRecord& record);
  std::expected<std::optional<DurableRunRecord>, OrchestrationError> load(std::string_view run_id);
  void close();

 private:
  struct Impl;
  std::string db_path_;
  std::unique_ptr<Impl> impl_;
  std::expected<void, OrchestrationError> ensure_open();
};

// ============================================================================
// 2. ReAct Loop Engine (LLM <-> ToolRegistry <-> Session <-> HITL Checkpoints)
// ============================================================================

enum class AgentStrategy { Auto, ReAct, CodeAct };

std::string agent_strategy_to_string(AgentStrategy strategy);
std::optional<AgentStrategy> parse_agent_strategy(std::string_view raw);

struct CodeExecutionRequest {
  std::string language = "python";
  std::string code;
  std::filesystem::path base_dir = std::filesystem::current_path();
  int64_t timeout_ms = 30000;
  std::function<std::expected<std::string, ToolError>(std::string_view name, const Json& args)> call_tool;
  std::function<std::string(std::string_view target)> doc_lookup;
};

struct CodeExecutionOutcome {
  bool ok = true;
  std::string stdout_text;
  std::string stderr_text;
  std::string result_json;
  bool has_final_result = false;
  std::string error_message;
};

using CodeExecutorFn = std::function<CodeExecutionOutcome(const CodeExecutionRequest&)>;

struct CodeActConfig {
  std::string runtime = "auto";  // "auto" (python w/ embedded fallback) | "embedded" (pure C++23 VM) | "python"
  bool retry_text_only = true;
  bool loop_guard = true;
  size_t loop_window = 6;
  bool allow_filesystem_tools = true;
  std::vector<std::string> blocked_patterns = {
      "os.system(",
      "subprocess.Popen(",
      "ctypes.CDLL",
      "shutil.rmtree('/'",
  };
};

using LlmCallerFn =
    std::function<std::expected<LlmChatResponse, LlmError>(const std::vector<LlmMessage>&, const LlmChatOptions&)>;

struct AgentRunOptions {
  std::string model;
  std::string model_tag;
  std::string system_prompt;
  std::string api_key;
  std::string base_url;
  std::string endpoint;
  std::optional<double> temperature;
  std::optional<int64_t> max_tokens;
  int max_steps = 10;
  bool stream = false;
  bool extract_structured_json = false;
  bool require_approval_all = false;
  std::vector<std::string> require_approval_tools;
  std::string run_id;
  std::string trace_id;
  AgentStrategy strategy = AgentStrategy::Auto;
  CodeActConfig codeact;
  CodeExecutorFn code_executor;
  std::function<void(std::string_view)> on_token;
  std::function<void(std::string_view)> on_reasoning_token;
  std::function<void(const AgentStepRecord&)> on_step;
  LlmCallerFn llm_caller;
};

struct AgentRunResult {
  std::string text;
  std::optional<Json> structured_data;
  std::string model;
  std::string run_id;
  std::string trace_id;
  std::string checkpoint_id;
  bool paused = false;
  std::vector<LlmToolCall> pending_tool_calls;
  std::vector<AgentStepRecord> steps;
  double duration_ms = 0.0;
  LlmUsage total_usage;
};

class ReActLoop {
 public:
  static std::expected<AgentRunResult, OrchestrationError> run(
      std::string_view prompt,
      const ToolRegistry& tools,
      Session& memory,
      LayerE& env_layer,
      CheckpointStore& checkpoints,
      const std::filesystem::path& base_dir,
      const AgentRunOptions& options);

  static std::expected<AgentRunResult, OrchestrationError> resume(
      std::string_view checkpoint_id,
      const ApprovalDecision& decision,
      const ToolRegistry& tools,
      Session& memory,
      LayerE& env_layer,
      CheckpointStore& checkpoints,
      const std::filesystem::path& base_dir,
      const AgentRunOptions& options = {});
};

// ============================================================================
// 2b. CodeAct Loop Engine (NOOA-inspired Stateful Code Execution + Tool Bridge)
// ============================================================================

class CodeActValidator {
 public:
  static std::vector<std::string> validate(std::string_view code,
                                           const CodeActConfig& config,
                                           const SandboxConfig& sandbox);
};

class CodeActRuntime {
 public:
  static CodeExecutorFn create_embedded_executor();
  static CodeExecutorFn create_python_executor(const std::filesystem::path& base_dir);
  static CodeExecutorFn create_executor(std::string_view runtime, const std::filesystem::path& base_dir);
  static std::string build_tool_doc(const ToolRegistry& tools, std::string_view target = "");
  static Json openai_tools();
};

class CodeActLoopGuard {
 public:
  enum class Verdict { Allow, Nudge, Stop };

  struct CheckResult {
    Verdict verdict = Verdict::Allow;
    std::string message;
  };

  explicit CodeActLoopGuard(size_t window = 6) : window_(window == 0 ? 6 : window) {}

  static std::string fingerprint(std::string_view action, const Json& arguments);
  CheckResult before(const std::string& action_fp);
  void record(std::string action_fp, std::string outcome_fp, bool failed);

 private:
  struct Entry {
    std::string action_fp;
    std::string outcome_fp;
    bool failed = false;
  };
  size_t window_ = 6;
  size_t call_index_ = 0;
  std::vector<Entry> history_;
  std::map<std::string, size_t> warned_failing_;
  std::map<std::pair<std::string, std::string>, size_t> warned_repeats_;
};

class CodeActLoop {
 public:
  static std::expected<AgentRunResult, OrchestrationError> run(
      std::string_view prompt,
      const ToolRegistry& tools,
      Session& memory,
      LayerE& env_layer,
      CheckpointStore& checkpoints,
      const std::filesystem::path& base_dir,
      const AgentRunOptions& options);

  static std::expected<AgentRunResult, OrchestrationError> resume(
      std::string_view checkpoint_id,
      const ApprovalDecision& decision,
      const ToolRegistry& tools,
      Session& memory,
      LayerE& env_layer,
      CheckpointStore& checkpoints,
      const std::filesystem::path& base_dir,
      const AgentRunOptions& options = {});
};

// ============================================================================
// 3. Template Interpolation & Step Primitives
// ============================================================================

struct OrchestrationContext {
  std::string goal;
  Json state = Json::object();
  std::map<std::string, Json> steps;
  const ToolRegistry* tools = nullptr;
  LayerE* env_layer = nullptr;
  LlmCallerFn llm_caller;
  std::string default_model;
};

class TemplateEngine {
 public:
  static std::string interpolate(std::string_view tpl, const OrchestrationContext& ctx);
  static Json resolve_json(const Json& val, const OrchestrationContext& ctx);
  static bool evaluate_condition(std::string_view expr, const OrchestrationContext& ctx);
};

class Step {
 public:
  using StepFn = std::function<std::expected<Json, OrchestrationError>(OrchestrationContext&)>;
  using CondFn = std::function<bool(const OrchestrationContext&)>;

  enum class Kind { Function, Prompt, Tool, Sleep };

  std::string id;
  Kind kind = Kind::Function;
  std::string prompt_template;
  std::string model;
  std::string tool_name;
  Json tool_args = Json::object();
  int64_t sleep_ms = 0;
  int retries = 0;
  StepFn fn;
  CondFn when;

  virtual ~Step() = default;

  static Step make_fn(std::string id, StepFn fn, int retries = 0);
  static Step make_prompt(std::string id, std::string prompt_template, std::string model = "", int retries = 0);
  static Step make_tool(std::string id, std::string tool_name, Json tool_args = Json::object(), int retries = 0);
  static Step make_sleep(std::string id, int64_t ms);

  virtual std::expected<Json, OrchestrationError> execute(OrchestrationContext& ctx) const;
};

// ============================================================================
// 4. Workflow, DAG (std::jthread waves via Rust AUM), Graph & Plan
// ============================================================================

struct WorkflowItem {
  enum class Type { Single, Parallel, Branch };
  Type type = Type::Single;
  Step single;
  std::vector<Step> parallel;
  Step::CondFn branch_cond;
  std::vector<Step> then_steps;
  std::vector<Step> else_steps;
};

struct WorkflowResult {
  std::string run_id;
  Json final_output;
  Json state = Json::object();
  std::map<std::string, Json> step_outputs;
  double duration_ms = 0.0;
};

class Workflow {
 public:
  std::string name = "Workflow";
  std::vector<WorkflowItem> items;

  Workflow& add(Step step);
  Workflow& add_parallel(std::vector<Step> steps);
  Workflow& add_branch(Step::CondFn cond, std::vector<Step> then_steps, std::vector<Step> else_steps = {});

  std::expected<WorkflowResult, OrchestrationError> run(
      OrchestrationContext& ctx,
      DurableRunStore* durable = nullptr,
      std::string run_id = "") const;
};

struct DagTopology {
  std::vector<std::string> order;
  std::vector<std::vector<std::string>> waves;
  std::map<std::string, std::vector<std::string>> parents;
  std::map<std::string, std::vector<std::string>> children;
  std::vector<std::string> terminals;
};

struct DagResult {
  std::string run_id;
  std::vector<std::vector<std::string>> waves;
  std::vector<std::string> visited_nodes;
  std::vector<std::string> skipped_nodes;
  std::map<std::string, Json> node_outputs;
  Json state = Json::object();
  double duration_ms = 0.0;
};

class DAG {
 public:
  struct Node {
    Step step;
    std::vector<std::string> depends_on;
  };

  size_t max_concurrency = 0;  // 0 = hardware / full wave parallelism

  DAG& add_node(Step step, std::vector<std::string> depends_on = {});
  DAG& add_edge(std::string from, std::string to);

  std::expected<DagTopology, OrchestrationError> validate() const;
  std::expected<DagResult, OrchestrationError> run(
      OrchestrationContext& ctx,
      DurableRunStore* durable = nullptr,
      std::string run_id = "") const;

 private:
  std::map<std::string, Node> nodes_;
  std::vector<std::pair<std::string, std::string>> edges_;
};

struct GraphResult {
  std::vector<std::string> visited_nodes;
  Json final_state = Json::object();
  std::map<std::string, Json> node_outputs;
  double duration_ms = 0.0;
};

class Graph {
 public:
  static constexpr const char* END = "__END__";
  using RouterFn = std::function<std::string(const OrchestrationContext&)>;

  int max_steps = 50;
  std::string entry;

  Graph& add_node(Step step);
  Graph& set_entry(std::string node_id);
  Graph& add_edge(std::string from, std::string to);
  Graph& add_conditional_edges(std::string from, RouterFn router);

  std::expected<GraphResult, OrchestrationError> run(OrchestrationContext& ctx) const;

 private:
  struct ConditionalEdge {
    RouterFn router;
  };
  std::map<std::string, Step> nodes_;
  std::map<std::string, std::string> static_edges_;
  std::map<std::string, ConditionalEdge> cond_edges_;
};

struct PlanResult {
  std::string goal;
  std::vector<Step> plan_steps;
  std::map<std::string, Json> step_outputs;
  Json final_output;
  bool waiting_approval = false;
  std::string checkpoint_id;
};

class Plan {
 public:
  static std::expected<PlanResult, OrchestrationError> run(
      std::string_view goal,
      const std::vector<Step>& proposed_steps,
      OrchestrationContext& ctx,
      bool require_approval = false,
      bool approved = true,
      CheckpointStore* checkpoints = nullptr);
};

// ============================================================================
// 5. MultiAgent Coordination (Sequential, Parallel, Supervisor, Debate, Consensus, Router)
// ============================================================================

enum class MultiAgentMode { Sequential, Parallel, Supervisor, Debate, Consensus, Router };

struct BlackboardMessage {
  std::string from;
  std::string content;
  int round = 0;
  std::string timestamp;
};

struct MultiAgentContext {
  std::string member_key;
  MultiAgentMode mode = MultiAgentMode::Sequential;
  std::string goal;
  int round = 0;
  Json blackboard_state = Json::object();
  std::vector<BlackboardMessage> messages;
  std::map<std::string, std::string> outputs;
};

using MultiAgentMemberFn =
    std::function<std::expected<std::string, OrchestrationError>(const std::string& input, MultiAgentContext&)>;

struct MultiAgentTurn {
  std::string member;
  int round = 0;
  std::string input;
  std::string output;
  double duration_ms = 0.0;
};

struct MultiAgentResult {
  std::string name;
  MultiAgentMode mode = MultiAgentMode::Sequential;
  std::string final_text;
  std::map<std::string, std::string> outputs;
  std::vector<MultiAgentTurn> turns;
  std::vector<BlackboardMessage> blackboard_messages;
  Json blackboard_state = Json::object();
  double duration_ms = 0.0;
};

class MultiAgent {
 public:
  std::string name = "MultiAgentTeam";
  MultiAgentMode mode = MultiAgentMode::Sequential;
  int max_rounds = 2;

  MultiAgent& add_member(std::string key, MultiAgentMemberFn fn);
  MultiAgent& add_a2a_member(std::string key, std::string a2a_url, const SandboxConfig* sandbox = nullptr);
  MultiAgent& set_supervisor(std::string key);
  MultiAgent& set_synthesizer(std::string key);

  std::expected<MultiAgentResult, OrchestrationError> run(std::string_view goal, Json initial_state = Json::object()) const;

 private:
  std::vector<std::string> order_;
  std::map<std::string, MultiAgentMemberFn> members_;
  std::string supervisor_key_;
  std::string synthesizer_key_;
};

// ============================================================================
// 6. EvalRunner & Built-in Scorers
// ============================================================================

struct EvalScoreResult {
  std::string scorer;
  double score = 0.0;  // 0.0 .. 1.0
  bool passed = false;
  std::string reason;
};

using EvalScorerFn = std::function<EvalScoreResult(const std::string& input,
                                                   const std::string& expected,
                                                   const std::string& actual,
                                                   double latency_ms)>;

class EvalScorers {
 public:
  static EvalScorerFn exact_match();
  static EvalScorerFn contains_expected();
  static EvalScorerFn valid_json();
  static EvalScorerFn latency_under_ms(double budget_ms);
};

struct EvalCase {
  std::string id;
  std::string name;
  std::string input;
  std::string expected;
  std::vector<EvalScorerFn> scorers;
};

struct EvalCaseResult {
  std::string id;
  std::string name;
  std::string input;
  std::string output;
  bool passed = false;
  double avg_score = 0.0;
  double duration_ms = 0.0;
  std::vector<EvalScoreResult> scores;
  std::string error;
};

struct EvalReport {
  std::string suite_name;
  size_t total_cases = 0;
  size_t passed_cases = 0;
  size_t failed_cases = 0;
  double pass_rate = 0.0;
  double min_pass_rate = 1.0;
  bool passed_threshold = false;
  double avg_ms = 0.0;
  double p50_ms = 0.0;
  double p95_ms = 0.0;
  std::vector<EvalCaseResult> results;

  std::string to_markdown() const;
};

class EvalRunner {
 public:
  using TargetFn = std::function<std::expected<std::string, OrchestrationError>(const std::string& prompt)>;

  static EvalReport run(const std::string& suite_name,
                        const TargetFn& target,
                        const std::vector<EvalCase>& cases,
                        double min_pass_rate = 1.0,
                        size_t concurrency = 1,
                        Tracer* tracer = nullptr);
};

// ============================================================================
// 7. A2A v1.0 Protocol (AgentCard Builder + JSON-RPC message/send Client)
// ============================================================================

class A2A {
 public:
  static Json build_agent_card(const Json& aum_spec, std::string_view base_url = "http://localhost:7071");
  static std::expected<Json, OrchestrationError> send_message(std::string_view a2a_url,
                                                              std::string_view text,
                                                              const SandboxConfig* sandbox = nullptr,
                                                              const std::map<std::string, std::string>& headers = {});
};

}  // namespace liate
