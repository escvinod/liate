#include "liate/integration.hpp"

#include <sqlite3.h>

#include <chrono>
#include <cstdlib>
#include <ctime>
#include <fstream>
#include <iomanip>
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

Json messages_to_json(const std::vector<LlmMessage>& messages) {
  Json arr = Json::array();
  for (const auto& m : messages) {
    Json obj = Json::object();
    obj["role"] = Json(m.role);
    obj["content"] = Json(m.content);
    if (!m.tool_call_id.empty()) obj["tool_call_id"] = Json(m.tool_call_id);
    if (!m.tool_calls.empty()) {
      Json tcs = Json::array();
      for (const auto& tc : m.tool_calls) {
        Json tc_obj = Json::object();
        tc_obj["id"] = Json(tc.id);
        tc_obj["name"] = Json(tc.name);
        tc_obj["arguments"] = tc.arguments;
        tcs.push_back(std::move(tc_obj));
      }
      obj["tool_calls"] = std::move(tcs);
    }
    arr.push_back(std::move(obj));
  }
  return arr;
}

std::vector<LlmMessage> messages_from_json(const Json& arr) {
  std::vector<LlmMessage> out;
  if (!arr.is_array()) return out;
  for (const auto& item : arr.as_array()) {
    if (!item.is_object()) continue;
    LlmMessage m;
    m.role = item["role"].as_string_or("");
    m.content = item["content"].as_string_or("");
    m.tool_call_id = item["tool_call_id"].as_string_or("");
    if (const Json* tcs = item.find("tool_calls"); tcs && tcs->is_array()) {
      for (const auto& tc : tcs->as_array()) {
        if (!tc.is_object()) continue;
        m.tool_calls.push_back(LlmToolCall{
            .id = tc["id"].as_string_or(""),
            .name = tc["name"].as_string_or(""),
            .arguments = tc["arguments"],
        });
      }
    }
    out.push_back(std::move(m));
  }
  return out;
}

Json session_to_json(const SessionData& data) {
  Json obj = Json::object();
  obj["sessionId"] = Json(data.session_id);
  obj["createdAt"] = Json(data.created_at);
  obj["updatedAt"] = Json(data.updated_at);
  obj["metadata"] = data.metadata.is_object() ? data.metadata : Json::object();
  obj["messages"] = messages_to_json(data.messages);
  obj["state"] = data.state.is_object() ? data.state : Json::object();
  return obj;
}

std::expected<SessionData, IntegrationError> session_from_json_text(std::string_view text,
                                                                    std::string_view default_id) {
  auto parsed = Json::parse(text);
  if (!parsed || !parsed->is_object()) {
    return std::unexpected(IntegrationError{"Invalid session JSON payload"});
  }
  SessionData s;
  s.session_id = (*parsed)["sessionId"].as_string_or(default_id);
  s.created_at = (*parsed)["createdAt"].as_string_or(utc_now_iso());
  s.updated_at = (*parsed)["updatedAt"].as_string_or(s.created_at);
  s.metadata = (*parsed)["metadata"].is_object() ? (*parsed)["metadata"] : Json::object();
  s.messages = messages_from_json((*parsed)["messages"]);
  s.state = (*parsed)["state"].is_object() ? (*parsed)["state"] : Json::object();
  return s;
}

std::expected<Json, IntegrationError> turso_exec(const std::string& https_base,
                                                 const std::string& sql,
                                                 const std::vector<std::string>& args = {}) {
  std::map<std::string, std::string> headers{{"Content-Type", "application/json"}};
  if (const char* tok = std::getenv("TURSO_AUTH_TOKEN"); tok && *tok) {
    headers["Authorization"] = std::string("Bearer ") + tok;
  }

  Json arg_arr = Json::array();
  for (const auto& a : args) {
    Json item = Json::object();
    item["type"] = Json("text");
    item["value"] = Json(a);
    arg_arr.push_back(std::move(item));
  }

  Json stmt = Json::object();
  stmt["sql"] = Json(sql);
  stmt["args"] = std::move(arg_arr);

  Json exec_req = Json::object();
  exec_req["type"] = Json("execute");
  exec_req["stmt"] = std::move(stmt);

  Json close_req = Json::object();
  close_req["type"] = Json("close");

  Json reqs = Json::array();
  reqs.push_back(std::move(exec_req));
  reqs.push_back(std::move(close_req));

  Json body = Json::object();
  body["requests"] = std::move(reqs);

  auto http_res = HttpClient::request("POST", https_base + "/v2/pipeline", headers, body.dump(), 30000, nullptr);
  if (!http_res) {
    return std::unexpected(IntegrationError{"Turso libSQL request failed: " + http_res.error().message});
  }
  if (http_res->status_code < 200 || http_res->status_code >= 300) {
    return std::unexpected(IntegrationError{"Turso libSQL error (" + std::to_string(http_res->status_code) +
                                            "): " + http_res->body});
  }
  auto parsed = Json::parse(http_res->body);
  if (!parsed) {
    return std::unexpected(IntegrationError{"Invalid JSON from Turso libSQL pipeline"});
  }
  return *parsed;
}

}  // namespace

struct SqliteImpl {
  sqlite3* handle = nullptr;
  bool remote_initialized = false;
  ~SqliteImpl() {
    if (handle) {
      sqlite3_close(handle);
      handle = nullptr;
    }
  }
};

std::expected<std::optional<SessionData>, IntegrationError> InMemoryAdapter::load(std::string_view session_id) {
  auto it = store_.find(session_id);
  if (it == store_.end()) return std::optional<SessionData>{};
  return std::optional<SessionData>{it->second};
}

std::expected<void, IntegrationError> InMemoryAdapter::save(const SessionData& data) {
  store_.insert_or_assign(data.session_id, data);
  return {};
}

FileJsonAdapter::FileJsonAdapter(fs::path file_path) : file_path_(std::move(file_path)) {}

std::expected<std::optional<SessionData>, IntegrationError> FileJsonAdapter::load(std::string_view session_id) {
  std::error_code ec;
  if (!fs::exists(file_path_, ec)) {
    return std::optional<SessionData>{};
  }
  std::ifstream ifs(file_path_, std::ios::binary);
  if (!ifs) {
    return std::unexpected(IntegrationError{"Failed to read session file: " + file_path_.string()});
  }
  std::ostringstream oss;
  oss << ifs.rdbuf();
  auto parsed = session_from_json_text(oss.str(), session_id);
  if (!parsed) return std::unexpected(parsed.error());
  return std::optional<SessionData>{std::move(*parsed)};
}

std::expected<void, IntegrationError> FileJsonAdapter::save(const SessionData& data) {
  auto wr = LiateFs::atomic_write_text(file_path_, session_to_json(data).dump(2));
  if (!wr) return std::unexpected(IntegrationError{wr.error().message});
  return {};
}

SqliteMemoryAdapter::SqliteMemoryAdapter(std::string target) : db_(std::make_unique<SqliteImpl>()) {
  size_t hash = target.find('#');
  std::string raw_loc = (hash == std::string::npos) ? target : target.substr(0, hash);
  std::string fragment = (hash == std::string::npos) ? "" : target.substr(hash + 1);

  if (raw_loc.rfind("libsql://", 0) == 0) {
    is_remote_ = true;
    std::string host = raw_loc.substr(9);
    while (!host.empty() && host.back() == '/') host.pop_back();
    location_ = "https://" + host;
    default_session_id_ = fragment.empty() ? "default" : fragment;
    return;
  }

  if (raw_loc.rfind("sqlite://", 0) == 0) {
    raw_loc = raw_loc.substr(9);
  }
  if (raw_loc == ".liate/sessions.db" || raw_loc == ".liate\\sessions.db") {
    location_ = (LiateFs::workspace_liate_root() / "sessions.db").string();
  } else if (raw_loc == ":memory:") {
    location_ = ":memory:";
  } else {
    location_ = fs::absolute(fs::path(raw_loc)).string();
  }

  if (!fragment.empty()) {
    default_session_id_ = fragment;
  } else if (location_ == ":memory:") {
    default_session_id_ = "ephemeral";
  } else {
    default_session_id_ = fs::path(location_).stem().string();
  }
}

SqliteMemoryAdapter::~SqliteMemoryAdapter() { close(); }

void SqliteMemoryAdapter::close() {
  if (db_ && db_->handle) {
    sqlite3_close(db_->handle);
    db_->handle = nullptr;
  }
}

std::expected<void, IntegrationError> SqliteMemoryAdapter::ensure_open() {
  static constexpr const char* kSchemaSql =
      "CREATE TABLE IF NOT EXISTS liate_sessions ("
      "  session_id TEXT PRIMARY KEY,"
      "  created_at TEXT NOT NULL,"
      "  updated_at TEXT NOT NULL,"
      "  metadata TEXT NOT NULL,"
      "  messages TEXT NOT NULL,"
      "  state TEXT NOT NULL"
      ");";

  if (is_remote_) {
    if (db_->remote_initialized) return {};
    auto res = turso_exec(location_, kSchemaSql);
    if (!res) return std::unexpected(res.error());
    db_->remote_initialized = true;
    return {};
  }

  if (db_->handle) return {};
  if (location_ != ":memory:") {
    std::error_code ec;
    fs::create_directories(fs::path(location_).parent_path(), ec);
  }
  if (sqlite3_open(location_.c_str(), &db_->handle) != SQLITE_OK) {
    std::string msg = db_->handle ? sqlite3_errmsg(db_->handle) : "sqlite3_open failed";
    close();
    return std::unexpected(IntegrationError{"Layer [I] SQLite open error: " + msg});
  }
  char* err_msg = nullptr;
  if (sqlite3_exec(db_->handle, "PRAGMA journal_mode=WAL;", nullptr, nullptr, &err_msg) != SQLITE_OK) {
    if (err_msg) sqlite3_free(err_msg);
  }
  if (sqlite3_exec(db_->handle, kSchemaSql, nullptr, nullptr, &err_msg) != SQLITE_OK) {
    std::string err = err_msg ? err_msg : "sqlite3 schema init failed";
    if (err_msg) sqlite3_free(err_msg);
    return std::unexpected(IntegrationError{"Layer [I] SQLite schema error: " + err});
  }
  return {};
}

std::expected<std::optional<SessionData>, IntegrationError> SqliteMemoryAdapter::load(std::string_view session_id) {
  auto opened = ensure_open();
  if (!opened) return std::unexpected(opened.error());

  if (is_remote_) {
    auto res = turso_exec(
        location_,
        "SELECT session_id, created_at, updated_at, metadata, messages, state FROM liate_sessions WHERE session_id = ?",
        {std::string(session_id)});
    if (!res) return std::unexpected(res.error());
    const Json& rows = (*res)["results"].at(0)["response"]["result"]["rows"];
    if (!rows.is_array() || rows.as_array().empty()) {
      return std::optional<SessionData>{};
    }
    const auto& row = rows.as_array()[0].as_array();
    if (row.size() < 6) return std::optional<SessionData>{};
    SessionData s;
    s.session_id = row[0]["value"].as_string_or(session_id);
    s.created_at = row[1]["value"].as_string_or(utc_now_iso());
    s.updated_at = row[2]["value"].as_string_or(s.created_at);
    s.metadata = Json::parse(row[3]["value"].as_string_or("{}")).value_or(Json::object());
    s.messages = messages_from_json(Json::parse(row[4]["value"].as_string_or("[]")).value_or(Json::array()));
    s.state = Json::parse(row[5]["value"].as_string_or("{}")).value_or(Json::object());
    return std::optional<SessionData>{std::move(s)};
  }

  static constexpr const char* kSelectSql =
      "SELECT session_id, created_at, updated_at, metadata, messages, state "
      "FROM liate_sessions WHERE session_id = ?;";
  sqlite3_stmt* stmt = nullptr;
  if (sqlite3_prepare_v2(db_->handle, kSelectSql, -1, &stmt, nullptr) != SQLITE_OK) {
    return std::unexpected(IntegrationError{std::string("SQLite prepare error: ") + sqlite3_errmsg(db_->handle)});
  }
  sqlite3_bind_text(stmt, 1, session_id.data(), static_cast<int>(session_id.size()), SQLITE_TRANSIENT);

  std::optional<SessionData> out;
  int rc = sqlite3_step(stmt);
  if (rc == SQLITE_ROW) {
    auto col_str = [&](int col) -> std::string {
      const unsigned char* txt = sqlite3_column_text(stmt, col);
      return txt ? reinterpret_cast<const char*>(txt) : "";
    };
    SessionData s;
    s.session_id = col_str(0);
    s.created_at = col_str(1);
    s.updated_at = col_str(2);
    s.metadata = Json::parse(col_str(3)).value_or(Json::object());
    s.messages = messages_from_json(Json::parse(col_str(4)).value_or(Json::array()));
    s.state = Json::parse(col_str(5)).value_or(Json::object());
    out = std::move(s);
  } else if (rc != SQLITE_DONE) {
    std::string err = sqlite3_errmsg(db_->handle);
    sqlite3_finalize(stmt);
    return std::unexpected(IntegrationError{"SQLite step error: " + err});
  }
  sqlite3_finalize(stmt);
  return out;
}

std::expected<void, IntegrationError> SqliteMemoryAdapter::save(const SessionData& data) {
  auto opened = ensure_open();
  if (!opened) return std::unexpected(opened.error());

  std::string meta_str = data.metadata.is_object() ? data.metadata.dump() : "{}";
  std::string msgs_str = messages_to_json(data.messages).dump();
  std::string state_str = data.state.is_object() ? data.state.dump() : "{}";

  static constexpr const char* kUpsertSql =
      "INSERT INTO liate_sessions (session_id, created_at, updated_at, metadata, messages, state) "
      "VALUES (?, ?, ?, ?, ?, ?) "
      "ON CONFLICT(session_id) DO UPDATE SET "
      "  updated_at = excluded.updated_at, "
      "  metadata = excluded.metadata, "
      "  messages = excluded.messages, "
      "  state = excluded.state;";

  if (is_remote_) {
    auto res = turso_exec(location_, kUpsertSql,
                          {data.session_id, data.created_at, data.updated_at, meta_str, msgs_str, state_str});
    if (!res) return std::unexpected(res.error());
    return {};
  }

  sqlite3_stmt* stmt = nullptr;
  if (sqlite3_prepare_v2(db_->handle, kUpsertSql, -1, &stmt, nullptr) != SQLITE_OK) {
    return std::unexpected(IntegrationError{std::string("SQLite upsert prepare failed: ") + sqlite3_errmsg(db_->handle)});
  }
  sqlite3_bind_text(stmt, 1, data.session_id.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(stmt, 2, data.created_at.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(stmt, 3, data.updated_at.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(stmt, 4, meta_str.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(stmt, 5, msgs_str.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(stmt, 6, state_str.c_str(), -1, SQLITE_TRANSIENT);

  int rc = sqlite3_step(stmt);
  if (rc != SQLITE_DONE) {
    std::string err = sqlite3_errmsg(db_->handle);
    sqlite3_finalize(stmt);
    return std::unexpected(IntegrationError{"SQLite upsert failed: " + err});
  }
  sqlite3_finalize(stmt);
  return {};
}

Session::Session(std::string_view target, Json metadata, std::shared_ptr<MemoryAdapter> adapter)
    : adapter_(std::move(adapter)) {
  std::string now = utc_now_iso();
  data_.created_at = now;
  data_.updated_at = now;
  data_.metadata = metadata.is_object() ? std::move(metadata) : Json::object();

  std::string t(target);
  if (adapter_) {
    data_.session_id = t.empty() ? "custom" : LiateFs::sanitize_slug(t);
    return;
  }

  if (t.empty() || t == ":memory:") {
    data_.session_id = "ephemeral";
    adapter_ = std::make_shared<InMemoryAdapter>();
    loaded_ = true;
    return;
  }

  if (t.rfind("sqlite://", 0) == 0 || t.rfind("libsql://", 0) == 0 || t.ends_with(".db") || t.ends_with(".sqlite")) {
    auto sql_adapter = std::make_shared<SqliteMemoryAdapter>(t);
    data_.session_id = sql_adapter->default_session_id();
    adapter_ = std::move(sql_adapter);
    return;
  }

  if (t.ends_with(".json")) {
    fs::path p(t);
    data_.session_id = LiateFs::sanitize_slug(p.stem().string());
    adapter_ = std::make_shared<FileJsonAdapter>(p.is_absolute() ? p : fs::current_path() / p);
    return;
  }

  data_.session_id = LiateFs::sanitize_slug(t);
  adapter_ = std::make_shared<FileJsonAdapter>(LiateFs::subdir(LiateFs::Subdir::Sessions) / (data_.session_id + ".json"));
}

std::expected<SessionData, IntegrationError> Session::load() {
  if (adapter_) {
    auto loaded = adapter_->load(data_.session_id);
    if (!loaded) return std::unexpected(loaded.error());
    if (loaded->has_value()) {
      data_ = std::move(**loaded);
    } else {
      auto saved = save();
      if (!saved) return std::unexpected(saved.error());
    }
  }
  loaded_ = true;
  return data_;
}

std::expected<void, IntegrationError> Session::save() {
  data_.updated_at = utc_now_iso();
  if (adapter_) {
    return adapter_->save(data_);
  }
  return {};
}

std::expected<void, IntegrationError> Session::append(const LlmMessage& message) {
  if (!loaded_) {
    auto res = load();
    if (!res) return std::unexpected(res.error());
  }
  data_.messages.push_back(message);
  return save();
}

std::expected<void, IntegrationError> Session::append(const std::vector<LlmMessage>& messages) {
  if (!loaded_) {
    auto res = load();
    if (!res) return std::unexpected(res.error());
  }
  for (const auto& m : messages) {
    data_.messages.push_back(m);
  }
  return save();
}

const Json& Session::get_state(std::string_view key) const {
  return data_.state[key];
}

std::expected<void, IntegrationError> Session::set_state(std::string key, Json value) {
  if (!loaded_) {
    auto res = load();
    if (!res) return std::unexpected(res.error());
  }
  data_.state[std::move(key)] = std::move(value);
  return save();
}

std::expected<void, IntegrationError> Session::clear() {
  data_.messages.clear();
  data_.state = Json::object();
  return save();
}

}  // namespace liate
