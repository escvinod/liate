#include "liate/agent.hpp"
#include "liate/env.hpp"

#include <chrono>
#include <cstdio>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <random>
#include <sstream>

namespace liate {

namespace {

std::string utc_iso_now() {
  using namespace std::chrono;
  auto now = system_clock::now();
  auto ms = duration_cast<milliseconds>(now.time_since_epoch()) % 1000;
  std::time_t t = system_clock::to_time_t(now);
  std::tm tm_utc{};
#ifdef _WIN32
  gmtime_s(&tm_utc, &t);
#else
  gmtime_r(&t, &tm_utc);
#endif
  char buf[32];
  std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%S", &tm_utc);
  std::ostringstream oss;
  oss << buf << '.' << std::setw(3) << std::setfill('0') << ms.count() << 'Z';
  return oss.str();
}

std::string random_id_hex(size_t bytes) {
  static thread_local std::mt19937_64 rng(std::random_device{}());
  std::string out;
  out.reserve(bytes * 2);
  static constexpr char kHex[] = "0123456789abcdef";
  for (size_t i = 0; i < bytes; ++i) {
    uint64_t r = rng() & 0xFF;
    out.push_back(kHex[(r >> 4) & 0xF]);
    out.push_back(kHex[r & 0xF]);
  }
  return out;
}

std::expected<Json, EnvError> redact_via_rust(const Json& input, const std::vector<std::string>& secrets) {
  if (input.is_null() || input.is_number() || input.is_bool()) {
    return input;
  }
  auto res = RustBridge::om_redact_secrets(input.dump(), secrets);
  if (!res) {
    return std::unexpected(EnvError{"[Liate OM Error]: Secret redaction failed: " + res.error().message});
  }
  auto parsed = Json::parse(*res);
  if (!parsed) {
    return std::unexpected(EnvError{"[Liate OM Error]: Invalid redaction response JSON."});
  }
  if (const Json* data = parsed->find("data")) {
    return *data;
  }
  return Json();
}

Json entry_to_json(const AgentLogEntry& e) {
  Json obj = Json::object();
  obj["id"] = e.id;
  obj["timestamp"] = e.timestamp;
  obj["level"] = log_level_to_string(e.level);
  obj["agentName"] = e.agent_name;
  obj["event"] = e.event;
  if (!e.run_id.empty()) obj["runId"] = e.run_id;
  if (!e.trace_id.empty()) obj["traceId"] = e.trace_id;
  if (!e.session_id.empty()) obj["sessionId"] = e.session_id;
  if (e.duration_ms.has_value()) obj["durationMs"] = *e.duration_ms;
  if (!e.message.empty()) obj["message"] = e.message;
  if (!e.data.is_null()) obj["data"] = e.data;
  return obj;
}

}  // namespace

std::string log_level_to_string(LogLevel level) {
  switch (level) {
    case LogLevel::Debug: return "debug";
    case LogLevel::Info: return "info";
    case LogLevel::Warn: return "warn";
    case LogLevel::Error: return "error";
  }
  return "info";
}

std::optional<LogLevel> parse_log_level(std::string_view raw) {
  if (raw == "debug") return LogLevel::Debug;
  if (raw == "info") return LogLevel::Info;
  if (raw == "warn") return LogLevel::Warn;
  if (raw == "error") return LogLevel::Error;
  return std::nullopt;
}

AgentLogger::AgentLogger(std::string target,
                         std::vector<std::string> secret_values,
                         LogLevel min_level,
                         bool disabled,
                         bool echo_console)
    : disabled_(disabled), echo_console_(echo_console), min_level_(min_level) {
  for (const auto& s : secret_values) {
    add_secret(s);
  }
  if (!disabled_ && !target.empty() && target != ":memory:") {
    std::filesystem::path p(target);
    if (p.extension() == ".jsonl") {
      file_path_ = p;
    } else {
      file_path_ = p / "agent.jsonl";
    }
  }
}

void AgentLogger::add_secret(std::string_view secret) {
  if (secret.size() >= 6) {
    std::lock_guard lock(mutex_);
    secret_values_.emplace(secret);
  }
}

std::expected<AgentLogEntry, EnvError> AgentLogger::log(LogLevel level,
                                                        std::string agent_name,
                                                        std::string event,
                                                        std::string message,
                                                        const Json& data,
                                                        std::string run_id,
                                                        std::string trace_id,
                                                        std::string session_id,
                                                        std::optional<double> duration_ms) {
  if (disabled_ || static_cast<int>(level) < static_cast<int>(min_level_)) {
    return AgentLogEntry{};
  }

  std::vector<std::string> secrets;
  {
    std::lock_guard lock(mutex_);
    secrets.assign(secret_values_.begin(), secret_values_.end());
  }

  std::string safe_message = std::move(message);
  if (!safe_message.empty()) {
    auto red = redact_via_rust(Json(safe_message), secrets);
    if (!red) return std::unexpected(red.error());
    safe_message = red->as_string_or(safe_message);
  }

  Json safe_data;
  if (!data.is_null()) {
    auto red = redact_via_rust(data, secrets);
    if (!red) return std::unexpected(red.error());
    safe_data = std::move(*red);
  }

  AgentLogEntry entry{
      .id = random_id_hex(16),
      .timestamp = utc_iso_now(),
      .level = level,
      .agent_name = agent_name.empty() ? "Agent" : std::move(agent_name),
      .event = std::move(event),
      .run_id = std::move(run_id),
      .trace_id = std::move(trace_id),
      .session_id = std::move(session_id),
      .duration_ms = duration_ms,
      .message = std::move(safe_message),
      .data = std::move(safe_data),
  };

  if (file_path_.has_value()) {
    auto wr = LiateFs::append_jsonl_line(*file_path_, entry_to_json(entry).dump());
    if (!wr) return std::unexpected(wr.error());
  }

  if (echo_console_) {
    std::clog << "[" << entry.timestamp << "] " << log_level_to_string(entry.level) << " "
              << entry.agent_name << " " << entry.event << ": " << entry.message << '\n';
  }

  {
    std::lock_guard lock(mutex_);
    memory_entries_.push_back(entry);
  }
  return entry;
}

std::vector<AgentLogEntry> AgentLogger::query(const LogQueryFilter& filter) const {
  std::lock_guard lock(mutex_);
  std::vector<AgentLogEntry> results;

  auto matches = [&](const AgentLogEntry& e) -> bool {
    if (!filter.agent_name.empty() && e.agent_name != filter.agent_name) return false;
    if (!filter.run_id.empty() && e.run_id != filter.run_id) return false;
    if (!filter.trace_id.empty() && e.trace_id != filter.trace_id) return false;
    if (!filter.session_id.empty() && e.session_id != filter.session_id) return false;
    if (filter.level.has_value() && e.level != *filter.level) return false;
    if (filter.min_level.has_value() && static_cast<int>(e.level) < static_cast<int>(*filter.min_level)) {
      return false;
    }
    if (!filter.event.empty() && e.event != filter.event) return false;
    return true;
  };

  for (const auto& e : memory_entries_) {
    if (matches(e)) {
      results.push_back(e);
    }
  }
  if (filter.limit > 0 && results.size() > filter.limit) {
    results.erase(results.begin(), results.end() - static_cast<std::ptrdiff_t>(filter.limit));
  }
  return results;
}

}  // namespace liate
