#pragma once

#include "liate/json.hpp"

#include <chrono>
#include <expected>
#include <filesystem>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

namespace liate {

struct EnvError {
  std::string message;
};

/**
 * Layer [E] `.env` & `~/.liate/config.json` loader backed by Rust AUM env resolution.
 */
class DotenvLoader {
 public:
  static std::map<std::string, std::string> process_env();
  static std::map<std::string, std::string> parse_dotenv_content(std::string_view content);
  static std::map<std::string, std::string> load(
      const std::optional<std::filesystem::path>& target_path = std::nullopt,
      bool set_process_env = false);

  static std::expected<std::map<std::string, std::string>, EnvError> resolve(
      const std::map<std::string, std::string>& declared_env,
      const std::map<std::string, std::string>& system_env);

  static std::string mask_secret(std::string_view value);
};

struct SandboxConfig {
  std::vector<std::string> allowed_domains;
  bool deny_network = false;
  std::vector<std::string> allowed_paths;
  std::vector<std::string> denied_paths;
  bool deny_fs = false;
  bool read_only_fs = true;
  bool allow_sensitive_files = false;
  int64_t timeout_ms = 30000;
  std::map<std::string, std::string> env;
};

/**
 * Layer [E] Domain & Filesystem Sandbox Enforcer.
 */
class SandboxGuard {
 public:
  enum class AccessMode { Read, Write };

  static SandboxConfig create_from_env(const std::map<std::string, std::string>& resolved_env,
                                       const SandboxConfig& overrides = {});
  static std::expected<void, EnvError> assert_network_allowed(std::string_view target_url,
                                                              const SandboxConfig& sandbox);
  static std::expected<void, EnvError> assert_path_allowed(std::string_view target_path,
                                                           AccessMode mode,
                                                           const SandboxConfig& sandbox);
};

/**
 * `.liate/` workspace & user directory management with atomic I/O.
 */
class LiateFs {
 public:
  enum class Subdir { Logs, Checkpoints, Sessions, Versions, Skills };

  static std::filesystem::path user_liate_root();
  static std::filesystem::path workspace_liate_root(const std::filesystem::path& base_dir = std::filesystem::current_path());
  static std::filesystem::path subdir(Subdir kind, const std::filesystem::path& base_dir = std::filesystem::current_path());
  static std::string sanitize_slug(std::string_view name);
  static std::expected<void, EnvError> atomic_write_text(const std::filesystem::path& path, std::string_view content);
  static std::expected<void, EnvError> append_jsonl_line(const std::filesystem::path& path, std::string_view json_line);
};

enum class LogLevel { Debug = 10, Info = 20, Warn = 30, Error = 40 };

std::string log_level_to_string(LogLevel level);
std::optional<LogLevel> parse_log_level(std::string_view raw);

struct AgentLogEntry {
  std::string id;
  std::string timestamp;
  LogLevel level = LogLevel::Info;
  std::string agent_name;
  std::string event;
  std::string run_id;
  std::string trace_id;
  std::string session_id;
  std::optional<double> duration_ms;
  std::string message;
  Json data;
};

struct LogQueryFilter {
  std::string agent_name;
  std::string run_id;
  std::string trace_id;
  std::string session_id;
  std::optional<LogLevel> level;
  std::optional<LogLevel> min_level;
  std::string event;
  size_t limit = 0;
};

/**
 * Layer [E] Structured JSONL Agent Logger with mandatory Rust OM secret redaction.
 */
class AgentLogger {
 public:
  explicit AgentLogger(std::string target = ":memory:",
                       std::vector<std::string> secret_values = {},
                       LogLevel min_level = LogLevel::Info,
                       bool disabled = false,
                       bool echo_console = false);

  void add_secret(std::string_view secret);

  std::expected<AgentLogEntry, EnvError> log(LogLevel level,
                                             std::string agent_name,
                                             std::string event,
                                             std::string message = "",
                                             const Json& data = Json(),
                                             std::string run_id = "",
                                             std::string trace_id = "",
                                             std::string session_id = "",
                                             std::optional<double> duration_ms = std::nullopt);

  std::vector<AgentLogEntry> query(const LogQueryFilter& filter = {}) const;
  const std::vector<AgentLogEntry>& memory_entries() const { return memory_entries_; }

 private:
  bool disabled_ = false;
  bool echo_console_ = false;
  LogLevel min_level_ = LogLevel::Info;
  std::optional<std::filesystem::path> file_path_;
  std::set<std::string> secret_values_;
  std::vector<AgentLogEntry> memory_entries_;
  mutable std::mutex mutex_;
};

enum class SpanKind { Agent, Llm, Tool, Eval, Internal };

std::string span_kind_to_string(SpanKind kind);

struct SpanRecord {
  std::string trace_id;
  std::string span_id;
  std::string parent_span_id;
  std::string name;
  SpanKind kind = SpanKind::Internal;
  int64_t start_time_ms = 0;
  int64_t end_time_ms = 0;
  double duration_ms = 0.0;
  std::string status = "ok";
  std::string error_message;
  std::optional<double> ttft_ms;
  std::optional<double> ttfc_ms;
  std::map<std::string, Json> attributes;
};

struct SpanAggregateStats {
  std::string name;
  size_t count = 0;
  size_t error_count = 0;
  double error_rate = 0.0;
  double min_ms = 0.0;
  double avg_ms = 0.0;
  double p50_ms = 0.0;
  double p95_ms = 0.0;
  double p99_ms = 0.0;
  double max_ms = 0.0;
  std::optional<double> avg_ttft_ms;
  std::optional<double> avg_ttfc_ms;
};

class Tracer;

class ActiveSpan {
 public:
  void mark_first_chunk();
  void mark_first_token();
  void set_attribute(std::string key, Json value);
  SpanRecord end(std::string status = "ok", std::string error_message = "");

  const std::string& trace_id() const { return trace_id_; }
  const std::string& span_id() const { return span_id_; }

 private:
  friend class Tracer;
  Tracer* tracer_ = nullptr;
  std::string trace_id_;
  std::string span_id_;
  std::string parent_span_id_;
  std::string name_;
  SpanKind kind_ = SpanKind::Internal;
  int64_t start_time_ms_ = 0;
  std::chrono::steady_clock::time_point start_perf_;
  std::optional<double> ttfc_ms_;
  std::optional<double> ttft_ms_;
  std::map<std::string, Json> attributes_;
  bool ended_ = false;
};

/**
 * Layer [E] OpenTelemetry-compatible Tracer (W3C hex IDs, TTFT/TTFC, percentiles, OTLP JSON).
 */
class Tracer {
 public:
  explicit Tracer(std::string service_name = "openliate-liate");

  std::unique_ptr<ActiveSpan> start_span(std::string name,
                                         SpanKind kind = SpanKind::Internal,
                                         std::string trace_id = "",
                                         std::string parent_span_id = "",
                                         std::map<std::string, Json> attributes = {});

  void record_span(SpanRecord span);
  std::vector<SpanRecord> spans() const;
  std::map<std::string, SpanAggregateStats> aggregate() const;
  Json export_otlp_json() const;
  void clear();

  const std::string& service_name() const { return service_name_; }

 private:
  std::string service_name_;
  std::vector<SpanRecord> spans_;
  mutable std::mutex mutex_;
};

/**
 * Unified Layer [E] Environment OOP bundle attached to each Agent.
 */
class LayerE {
 public:
  LayerE();

  void load_dotenv(const std::optional<std::filesystem::path>& target_path = std::nullopt);
  SandboxConfig create_sandbox(const std::map<std::string, std::string>& declared_env = {},
                               const SandboxConfig& overrides = {});

  std::map<std::string, std::string> resolved_env;
  SandboxConfig sandbox;
  std::shared_ptr<AgentLogger> logger;
  std::shared_ptr<Tracer> tracer;
};

}  // namespace liate
