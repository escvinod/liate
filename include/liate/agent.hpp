#pragma once

#include "liate/env.hpp"
#include "liate/integration.hpp"
#include "liate/llm.hpp"
#include "liate/orchestrator.hpp"
#include "liate/tools.hpp"

#include <cstdint>
#include <expected>
#include <filesystem>
#include <map>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

namespace liate {

struct RustError {
  std::string message;
};

class RustBridge {
 public:
  static std::expected<std::string, RustError> aum_parse(const std::string& source_or_json);
  static std::expected<std::string, RustError> aum_normalize(const std::string& json_spec);
  static std::expected<std::string, RustError> aum_resolve_env(const std::string& json_payload);
  static std::expected<std::string, RustError> aum_validate_dag(const std::string& dag_json);
  static std::expected<std::string, RustError> aum_compare_semver(const std::string& a, const std::string& b);
  static std::expected<std::string, RustError> om_prepare_run(const std::string& spec_json,
                                                              const std::string& env_json = "{}",
                                                              const std::string& model_tag = "");
  static std::expected<std::string, RustError> om_redact_secrets(const std::string& value_json,
                                                                 const std::vector<std::string>& secrets);
  static std::expected<std::string, RustError> om_extract_json(const std::string& raw_output);
  static std::expected<std::string, RustError> mcp_connect(const std::string& config_json);
  static std::expected<std::string, RustError> mcp_call_tool(uint64_t handle, const std::string& req_json);
  static std::expected<std::string, RustError> mcp_disconnect(uint64_t handle);
};

struct LayerA {
  std::string name;
  std::string version = "0.1.0";
  std::string intent = "Autonomous AI Agent";
  int max_steps = 10;
  std::vector<std::string> skills;
  std::string strategy = "react";  // "react" | "codeact" | "auto"
};

/**
 * Core OOP Agent base class ("1 Class = 1 AI Agent") backed by Rust AUM + OM + official rmcp.
 */
class Agent {
 public:
  std::string llm;
  Json llm_config;  // optional MultiModelMap or object L
  std::map<std::string, std::string> integration;
  LayerA agent;
  std::vector<std::string> tools;
  Json raw_tools;   // optional array or map-style T (e.g. agent.json server map)
  std::map<std::string, std::string> environment;

  std::filesystem::path base_dir = std::filesystem::current_path();
  LayerE env_layer;
  ToolRegistry tool_registry;
  std::shared_ptr<Session> memory;
  CheckpointStore checkpoints;

  virtual ~Agent() { tool_registry.close_all(); }

  static std::expected<Agent, RustError> from_file(const std::filesystem::path& path);
  static std::expected<Agent, RustError> from_spec_source(std::string_view spec_or_ts,
                                                          const std::filesystem::path& base_dir = std::filesystem::current_path());

  virtual std::string to_spec_json() const;
  std::expected<std::string, RustError> normalized_aum() const;
  std::expected<std::string, RustError> prepare_run(const std::string& env_json = "{}",
                                                    const std::string& model_tag = "") const;

  std::expected<void, OrchestrationError> initialize();
  std::expected<LlmChatResponse, LlmError> chat(std::string_view prompt, LlmChatOptions options = {});
  std::expected<std::string, LlmError> run_prompt(std::string_view prompt, std::string_view model_tag = "");
  std::expected<AgentRunResult, OrchestrationError> run(std::string_view prompt, AgentRunOptions options = {});
  std::expected<AgentRunResult, OrchestrationError> resume(std::string_view checkpoint_id,
                                                           const ApprovalDecision& decision,
                                                           AgentRunOptions options = {});
  Json a2a_card(std::string_view base_url = "http://localhost:7071") const;

 private:
  bool initialized_ = false;
};

}  // namespace liate
