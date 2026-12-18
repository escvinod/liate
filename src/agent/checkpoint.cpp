#include "liate/orchestrator.hpp"

#include <sqlite3.h>

#include <algorithm>
#include <chrono>
#include <ctime>
#include <fstream>
#include <iomanip>
#include <random>
#include <sstream>

namespace liate {

namespace fs = std::filesystem;

namespace {

std::string utc_now_iso() {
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

std::string gen_uuid_v4_like() {
  static thread_local std::mt19937_64 rng(std::random_device{}());
  static constexpr char kHex[] = "0123456789abcdef";
  auto hex_bytes = [](size_t n) {
    std::string out;
    out.reserve(n * 2);
    for (size_t i = 0; i < n; ++i) {
      uint64_t r = rng() & 0xFF;
      out.push_back(kHex[(r >> 4) & 0xF]);
      out.push_back(kHex[r & 0xF]);
    }
    return out;
  };
  return hex_bytes(4) + "-" + hex_bytes(2) + "-" + hex_bytes(2) + "-" + hex_bytes(2) + "-" + hex_bytes(6);
}

Json tool_calls_to_json(const std::vector<LlmToolCall>& calls) {
  Json arr = Json::array();
  for (const auto& tc : calls) {
    Json o = Json::object();
    o["id"] = Json(tc.id);
    o["name"] = Json(tc.name);
    o["arguments"] = tc.arguments;
    arr.push_back(std::move(o));
  }
  return arr;
}

std::vector<LlmToolCall> tool_calls_from_json(const Json& arr) {
  std::vector<LlmToolCall> out;
  if (!arr.is_array()) return out;
  for (const auto& item : arr.as_array()) {
    if (!item.is_object()) continue;
    out.push_back(LlmToolCall{
        .id = item["id"].as_string_or(""),
        .name = item["name"].as_string_or(""),
        .arguments = item["arguments"],
    });
  }
  return out;
}

Json snapshot_to_json(const CheckpointSnapshot& s) {
  Json msgs = Json::array();
  for (const auto& m : s.messages) {
    Json o = Json::object();
    o["role"] = Json(m.role);
    o["content"] = Json(m.content);
    if (!m.tool_call_id.empty()) o["toolCallId"] = Json(m.tool_call_id);
    if (!m.tool_calls.empty()) o["toolCalls"] = tool_calls_to_json(m.tool_calls);
    msgs.push_back(std::move(o));
  }

  Json steps = Json::array();
  for (const auto& st : s.steps) {
    Json o = Json::object();
    o["step"] = Json(st.step);
    o["thought"] = Json(st.thought);
    o["toolCalls"] = tool_calls_to_json(st.tool_calls);
    Json res_arr = Json::array();
    for (const auto& r : st.tool_results) {
      Json ro = Json::object();
      ro["toolCallId"] = Json(r.tool_call_id);
      ro["toolName"] = Json(r.tool_name);
      ro["result"] = Json(r.result);
      ro["isError"] = Json(r.is_error);
      res_arr.push_back(std::move(ro));
    }
    o["toolResults"] = std::move(res_arr);
    steps.push_back(std::move(o));
  }

  Json obj = Json::object();
  obj["checkpointId"] = Json(s.checkpoint_id);
  obj["agentName"] = Json(s.agent_name);
  obj["sessionId"] = Json(s.session_id);
  obj["step"] = Json(s.step);
  obj["maxSteps"] = Json(s.max_steps);
  obj["model"] = Json(s.model);
  obj["systemInstruction"] = Json(s.system_instruction);
  obj["strategy"] = Json(s.strategy);
  obj["messages"] = std::move(msgs);
  obj["steps"] = std::move(steps);
  obj["pendingToolCalls"] = tool_calls_to_json(s.pending_tool_calls);
  obj["status"] = Json(checkpoint_status_to_string(s.status));
  obj["createdAt"] = Json(s.created_at);
  obj["updatedAt"] = Json(s.updated_at);
  return obj;
}

std::expected<CheckpointSnapshot, OrchestrationError> snapshot_from_json(const Json& j) {
  if (!j.is_object()) {
    return std::unexpected(OrchestrationError{"Invalid checkpoint snapshot JSON"});
  }
  CheckpointSnapshot s;
  s.checkpoint_id = j["checkpointId"].as_string_or("");
  s.agent_name = j["agentName"].as_string_or("");
  s.session_id = j["sessionId"].as_string_or("");
  s.step = static_cast<int>(j["step"].as_int(0));
  s.max_steps = static_cast<int>(j["maxSteps"].as_int(10));
  s.model = j["model"].as_string_or("");
  s.system_instruction = j["systemInstruction"].as_string_or("");
  s.strategy = j["strategy"].as_string_or("react");
  s.status = parse_checkpoint_status(j["status"].as_string_or("paused")).value_or(CheckpointStatus::Paused);
  s.created_at = j["createdAt"].as_string_or("");
  s.updated_at = j["updatedAt"].as_string_or("");
  s.pending_tool_calls = tool_calls_from_json(j["pendingToolCalls"]);

  if (const Json* msgs = j.find("messages"); msgs && msgs->is_array()) {
    for (const auto& item : msgs->as_array()) {
      LlmMessage m;
      m.role = item["role"].as_string_or("");
      m.content = item["content"].as_string_or("");
      m.tool_call_id = item["toolCallId"].as_string_or("");
      m.tool_calls = tool_calls_from_json(item["toolCalls"]);
      s.messages.push_back(std::move(m));
    }
  }
  if (const Json* steps = j.find("steps"); steps && steps->is_array()) {
    for (const auto& item : steps->as_array()) {
      AgentStepRecord rec;
      rec.step = static_cast<int>(item["step"].as_int(0));
      rec.thought = item["thought"].as_string_or("");
      rec.tool_calls = tool_calls_from_json(item["toolCalls"]);
      if (const Json* tr = item.find("toolResults"); tr && tr->is_array()) {
        for (const auto& r : tr->as_array()) {
          rec.tool_results.push_back(AgentStepResult{
              .tool_call_id = r["toolCallId"].as_string_or(""),
              .tool_name = r["toolName"].as_string_or(""),
              .result = r["result"].as_string_or(""),
              .is_error = r["isError"].as_bool(false),
          });
        }
      }
      s.steps.push_back(std::move(rec));
    }
  }
  return s;
}

}  // namespace

std::string checkpoint_status_to_string(CheckpointStatus st) {
  switch (st) {
    case CheckpointStatus::Paused: return "paused";
    case CheckpointStatus::Completed: return "completed";
    case CheckpointStatus::Rejected: return "rejected";
  }
  return "paused";
}

std::optional<CheckpointStatus> parse_checkpoint_status(std::string_view raw) {
  if (raw == "paused") return CheckpointStatus::Paused;
  if (raw == "completed") return CheckpointStatus::Completed;
  if (raw == "rejected") return CheckpointStatus::Rejected;
  return std::nullopt;
}

CheckpointStore::CheckpointStore(std::optional<fs::path> dir_path) : dir_path_(std::move(dir_path)) {}

std::string CheckpointStore::create_id() {
  return "chk_" + gen_uuid_v4_like();
}

std::expected<CheckpointSnapshot, OrchestrationError> CheckpointStore::save(CheckpointSnapshot snapshot) {
  std::lock_guard lock(*mutex_);
  if (snapshot.checkpoint_id.empty()) snapshot.checkpoint_id = create_id();
  if (snapshot.created_at.empty()) snapshot.created_at = utc_now_iso();
  snapshot.updated_at = utc_now_iso();

  memory_map_.insert_or_assign(snapshot.checkpoint_id, snapshot);

  if (dir_path_.has_value()) {
    fs::path file = *dir_path_ / (snapshot.checkpoint_id + ".json");
    auto wr = LiateFs::atomic_write_text(file, snapshot_to_json(snapshot).dump(2));
    if (!wr) return std::unexpected(OrchestrationError{wr.error().message});
  }
  return snapshot;
}

std::expected<std::optional<CheckpointSnapshot>, OrchestrationError> CheckpointStore::get(
    std::string_view checkpoint_id) const {
  std::lock_guard lock(*mutex_);
  if (dir_path_.has_value()) {
    fs::path file = *dir_path_ / (std::string(checkpoint_id) + ".json");
    std::error_code ec;
    if (fs::exists(file, ec)) {
      std::ifstream ifs(file, std::ios::binary);
      if (ifs) {
        std::ostringstream oss;
        oss << ifs.rdbuf();
        auto parsed_json = Json::parse(oss.str());
        if (parsed_json) {
          auto snap = snapshot_from_json(*parsed_json);
          if (snap) return std::optional<CheckpointSnapshot>{std::move(*snap)};
        }
      }
    }
    return std::optional<CheckpointSnapshot>{};
  }
  auto it = memory_map_.find(checkpoint_id);
  if (it == memory_map_.end()) return std::optional<CheckpointSnapshot>{};
  return std::optional<CheckpointSnapshot>{it->second};
}

std::vector<CheckpointSnapshot> CheckpointStore::list(std::optional<CheckpointStatus> status,
                                                      std::string_view agent_name) const {
  std::vector<CheckpointSnapshot> out;
  {
    std::lock_guard lock(*mutex_);
    if (dir_path_.has_value()) {
      std::error_code ec;
      if (fs::exists(*dir_path_, ec)) {
        for (const auto& entry : fs::directory_iterator(*dir_path_, ec)) {
          if (entry.path().extension() != ".json") continue;
          std::ifstream ifs(entry.path(), std::ios::binary);
          if (!ifs) continue;
          std::ostringstream oss;
          oss << ifs.rdbuf();
          if (auto pj = Json::parse(oss.str())) {
            if (auto snap = snapshot_from_json(*pj)) {
              out.push_back(std::move(*snap));
            }
          }
        }
      }
    } else {
      for (const auto& [_, v] : memory_map_) {
        out.push_back(v);
      }
    }
  }

  out.erase(std::remove_if(out.begin(), out.end(),
                           [&](const CheckpointSnapshot& s) {
                             if (status.has_value() && s.status != *status) return true;
                             if (!agent_name.empty() && s.agent_name != agent_name) return true;
                             return false;
                           }),
            out.end());
  std::sort(out.begin(), out.end(), [](const CheckpointSnapshot& a, const CheckpointSnapshot& b) {
    return a.updated_at > b.updated_at;
  });
  return out;
}

bool CheckpointStore::remove(std::string_view checkpoint_id) {
  std::lock_guard lock(*mutex_);
  bool removed = memory_map_.erase(std::string(checkpoint_id)) > 0;
  if (dir_path_.has_value()) {
    std::error_code ec;
    fs::path file = *dir_path_ / (std::string(checkpoint_id) + ".json");
    if (fs::remove(file, ec)) removed = true;
  }
  return removed;
}

struct DurableRunStore::Impl {
  sqlite3* handle = nullptr;
  ~Impl() {
    if (handle) {
      sqlite3_close(handle);
      handle = nullptr;
    }
  }
};

DurableRunStore::DurableRunStore(std::string db_path)
    : db_path_(std::move(db_path)), impl_(std::make_unique<Impl>()) {}

DurableRunStore::~DurableRunStore() { close(); }

void DurableRunStore::close() {
  if (impl_ && impl_->handle) {
    sqlite3_close(impl_->handle);
    impl_->handle = nullptr;
  }
}

std::expected<void, OrchestrationError> DurableRunStore::ensure_open() {
  if (impl_->handle) return {};
  if (db_path_ != ":memory:") {
    std::error_code ec;
    fs::create_directories(fs::path(db_path_).parent_path(), ec);
  }
  if (sqlite3_open(db_path_.c_str(), &impl_->handle) != SQLITE_OK) {
    std::string msg = impl_->handle ? sqlite3_errmsg(impl_->handle) : "sqlite3_open failed";
    close();
    return std::unexpected(OrchestrationError{"DurableRunStore SQLite open failed: " + msg});
  }
  static constexpr const char* kSchemaSql =
      "PRAGMA journal_mode=WAL;"
      "CREATE TABLE IF NOT EXISTS liate_durable_runs ("
      "  run_id TEXT PRIMARY KEY,"
      "  kind TEXT NOT NULL,"
      "  name TEXT NOT NULL,"
      "  status TEXT NOT NULL,"
      "  state TEXT NOT NULL,"
      "  completed_steps TEXT NOT NULL,"
      "  updated_at TEXT NOT NULL"
      ");";
  char* err = nullptr;
  if (sqlite3_exec(impl_->handle, kSchemaSql, nullptr, nullptr, &err) != SQLITE_OK) {
    std::string msg = err ? err : "sqlite3 schema init failed";
    if (err) sqlite3_free(err);
    return std::unexpected(OrchestrationError{"DurableRunStore schema error: " + msg});
  }
  return {};
}

std::expected<void, OrchestrationError> DurableRunStore::save(const DurableRunRecord& record) {
  auto ok = ensure_open();
  if (!ok) return ok;

  static constexpr const char* kSql =
      "INSERT INTO liate_durable_runs (run_id, kind, name, status, state, completed_steps, updated_at) "
      "VALUES (?, ?, ?, ?, ?, ?, ?) "
      "ON CONFLICT(run_id) DO UPDATE SET "
      "  status = excluded.status,"
      "  state = excluded.state,"
      "  completed_steps = excluded.completed_steps,"
      "  updated_at = excluded.updated_at;";

  sqlite3_stmt* stmt = nullptr;
  if (sqlite3_prepare_v2(impl_->handle, kSql, -1, &stmt, nullptr) != SQLITE_OK) {
    return std::unexpected(OrchestrationError{sqlite3_errmsg(impl_->handle)});
  }
  std::string state_s = record.state.is_object() ? record.state.dump() : "{}";
  std::string comp_s = record.completed_steps.is_object() ? record.completed_steps.dump() : "{}";
  std::string ts = record.updated_at.empty() ? utc_now_iso() : record.updated_at;

  sqlite3_bind_text(stmt, 1, record.run_id.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(stmt, 2, record.kind.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(stmt, 3, record.name.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(stmt, 4, record.status.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(stmt, 5, state_s.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(stmt, 6, comp_s.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(stmt, 7, ts.c_str(), -1, SQLITE_TRANSIENT);

  int rc = sqlite3_step(stmt);
  if (rc != SQLITE_DONE) {
    std::string err = sqlite3_errmsg(impl_->handle);
    sqlite3_finalize(stmt);
    return std::unexpected(OrchestrationError{"DurableRunStore upsert failed: " + err});
  }
  sqlite3_finalize(stmt);
  return {};
}

std::expected<std::optional<DurableRunRecord>, OrchestrationError> DurableRunStore::load(std::string_view run_id) {
  auto ok = ensure_open();
  if (!ok) return std::unexpected(ok.error());

  static constexpr const char* kSql =
      "SELECT run_id, kind, name, status, state, completed_steps, updated_at "
      "FROM liate_durable_runs WHERE run_id = ?;";
  sqlite3_stmt* stmt = nullptr;
  if (sqlite3_prepare_v2(impl_->handle, kSql, -1, &stmt, nullptr) != SQLITE_OK) {
    return std::unexpected(OrchestrationError{sqlite3_errmsg(impl_->handle)});
  }
  sqlite3_bind_text(stmt, 1, run_id.data(), static_cast<int>(run_id.size()), SQLITE_TRANSIENT);

  std::optional<DurableRunRecord> out;
  int rc = sqlite3_step(stmt);
  if (rc == SQLITE_ROW) {
    auto col = [&](int idx) -> std::string {
      const unsigned char* t = sqlite3_column_text(stmt, idx);
      return t ? reinterpret_cast<const char*>(t) : "";
    };
    DurableRunRecord rec;
    rec.run_id = col(0);
    rec.kind = col(1);
    rec.name = col(2);
    rec.status = col(3);
    rec.state = Json::parse(col(4)).value_or(Json::object());
    rec.completed_steps = Json::parse(col(5)).value_or(Json::object());
    rec.updated_at = col(6);
    out = std::move(rec);
  }
  sqlite3_finalize(stmt);
  return out;
}

}  // namespace liate
