#include "liate/runtime.hpp"

#include <sqlite3.h>

#include <algorithm>
#include <cctype>
#include <sstream>

namespace liate {

namespace {

std::string utc_now_iso() {
  auto t = std::chrono::system_clock::to_time_t(std::chrono::system_clock::now());
  std::tm tm_utc{};
#ifdef _WIN32
  gmtime_s(&tm_utc, &t);
#else
  gmtime_r(&t, &tm_utc);
#endif
  char buf[32];
  std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%SZ", &tm_utc);
  return std::string(buf);
}

std::expected<std::vector<int>, RuntimeError> parse_cron_field(std::string_view token, int min_v, int max_v) {
  std::vector<int> values;
  size_t pos = 0;
  while (pos < token.size()) {
    size_t comma = token.find(',', pos);
    std::string_view part = (comma == std::string_view::npos) ? token.substr(pos) : token.substr(pos, comma - pos);
    pos = (comma == std::string_view::npos) ? token.size() : comma + 1;

    int step = 1;
    std::string_view range_part = part;
    if (size_t slash = part.find('/'); slash != std::string_view::npos) {
      range_part = part.substr(0, slash);
      std::string step_s(part.substr(slash + 1));
      step = std::atoi(step_s.c_str());
      if (step <= 0) {
        return std::unexpected(RuntimeError{"Invalid cron step in field: '" + std::string(part) + "'"});
      }
    }

    int start = min_v;
    int end = max_v;
    if (range_part != "*") {
      if (size_t dash = range_part.find('-'); dash != std::string_view::npos) {
        start = std::atoi(std::string(range_part.substr(0, dash)).c_str());
        end = std::atoi(std::string(range_part.substr(dash + 1)).c_str());
      } else {
        start = end = std::atoi(std::string(range_part).c_str());
      }
      if (start < min_v || end > max_v || start > end) {
        return std::unexpected(RuntimeError{"Cron field value out of range: '" + std::string(part) + "'"});
      }
    }
    for (int v = start; v <= end; v += step) {
      if (std::find(values.begin(), values.end(), v) == values.end()) values.push_back(v);
    }
  }
  std::sort(values.begin(), values.end());
  return values;
}

}  // namespace

struct CronScheduler::Impl {
  sqlite3* handle = nullptr;
  ~Impl() {
    if (handle) {
      sqlite3_close(handle);
      handle = nullptr;
    }
  }
};

CronScheduler::CronScheduler(std::string db_path, JobHandler handler)
    : db_path_(std::move(db_path)), handler_(std::move(handler)), impl_(std::make_unique<Impl>()) {}

CronScheduler::~CronScheduler() { stop(); }

std::expected<CronScheduleFields, RuntimeError> CronScheduler::parse_expression(std::string_view expr) {
  std::vector<std::string> parts;
  std::istringstream iss{std::string(expr)};
  std::string tok;
  while (iss >> tok) parts.push_back(std::move(tok));
  if (parts.size() != 5) {
    return std::unexpected(RuntimeError{"Cron expression must have 5 fields (min hour dom mon dow): '" +
                                        std::string(expr) + "'"});
  }
  auto mins = parse_cron_field(parts[0], 0, 59);
  if (!mins) return std::unexpected(mins.error());
  auto hrs = parse_cron_field(parts[1], 0, 23);
  if (!hrs) return std::unexpected(hrs.error());
  auto dom = parse_cron_field(parts[2], 1, 31);
  if (!dom) return std::unexpected(dom.error());
  auto mon = parse_cron_field(parts[3], 1, 12);
  if (!mon) return std::unexpected(mon.error());
  auto dow = parse_cron_field(parts[4], 0, 6);
  if (!dow) return std::unexpected(dow.error());

  return CronScheduleFields{
      .minutes = std::move(*mins),
      .hours = std::move(*hrs),
      .days_of_month = std::move(*dom),
      .months = std::move(*mon),
      .days_of_week = std::move(*dow),
  };
}

bool CronScheduler::matches_tm(const CronScheduleFields& fields, const std::tm& utc_tm) {
  auto has = [](const std::vector<int>& v, int target) {
    return std::binary_search(v.begin(), v.end(), target);
  };
  return has(fields.minutes, utc_tm.tm_min) && has(fields.hours, utc_tm.tm_hour) &&
         has(fields.days_of_month, utc_tm.tm_mday) && has(fields.months, utc_tm.tm_mon + 1) &&
         has(fields.days_of_week, utc_tm.tm_wday);
}

std::expected<void, RuntimeError> CronScheduler::ensure_open() {
  if (impl_->handle) return {};
  if (db_path_ != ":memory:") {
    std::error_code ec;
    std::filesystem::create_directories(std::filesystem::path(db_path_).parent_path(), ec);
  }
  if (sqlite3_open(db_path_.c_str(), &impl_->handle) != SQLITE_OK) {
    return std::unexpected(RuntimeError{"CronScheduler SQLite open failed"});
  }
  static constexpr const char* kSql =
      "PRAGMA journal_mode=WAL;"
      "CREATE TABLE IF NOT EXISTS liate_cron_jobs ("
      "  id TEXT PRIMARY KEY,"
      "  expression TEXT NOT NULL,"
      "  agent_name TEXT NOT NULL,"
      "  prompt TEXT NOT NULL,"
      "  enabled INTEGER NOT NULL,"
      "  last_run_at TEXT NOT NULL,"
      "  last_status TEXT NOT NULL,"
      "  last_error TEXT NOT NULL,"
      "  run_count INTEGER NOT NULL"
      ");";
  char* err = nullptr;
  if (sqlite3_exec(impl_->handle, kSql, nullptr, nullptr, &err) != SQLITE_OK) {
    std::string msg = err ? err : "sqlite3 cron schema failed";
    if (err) sqlite3_free(err);
    return std::unexpected(RuntimeError{msg});
  }
  return {};
}

void CronScheduler::persist_job(const CronJobRecord& job) {
  if (!ensure_open().has_value()) return;
  static constexpr const char* kSql =
      "INSERT INTO liate_cron_jobs (id, expression, agent_name, prompt, enabled, last_run_at, last_status, last_error, run_count) "
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) "
      "ON CONFLICT(id) DO UPDATE SET "
      "  expression=excluded.expression, agent_name=excluded.agent_name, prompt=excluded.prompt, "
      "  enabled=excluded.enabled, last_run_at=excluded.last_run_at, last_status=excluded.last_status, "
      "  last_error=excluded.last_error, run_count=excluded.run_count;";
  sqlite3_stmt* stmt = nullptr;
  if (sqlite3_prepare_v2(impl_->handle, kSql, -1, &stmt, nullptr) != SQLITE_OK) return;
  sqlite3_bind_text(stmt, 1, job.id.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(stmt, 2, job.expression.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(stmt, 3, job.agent_name.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(stmt, 4, job.prompt.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_int(stmt, 5, job.enabled ? 1 : 0);
  sqlite3_bind_text(stmt, 6, job.last_run_at.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(stmt, 7, job.last_status.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_text(stmt, 8, job.last_error.c_str(), -1, SQLITE_TRANSIENT);
  sqlite3_bind_int(stmt, 9, job.run_count);
  (void)sqlite3_step(stmt);
  sqlite3_finalize(stmt);
}

std::expected<void, RuntimeError> CronScheduler::upsert_job(CronJobRecord job) {
  auto parsed = parse_expression(job.expression);
  if (!parsed) return std::unexpected(parsed.error());
  std::lock_guard lock(mutex_);
  if (job.id.empty()) job.id = "job_" + std::to_string(jobs_.size() + 1);
  persist_job(job);
  jobs_.insert_or_assign(job.id, std::move(job));
  return {};
}

std::vector<CronJobRecord> CronScheduler::list_jobs() {
  std::lock_guard lock(mutex_);
  std::vector<CronJobRecord> out;
  for (const auto& [_, j] : jobs_) out.push_back(j);
  return out;
}

std::expected<std::string, RuntimeError> CronScheduler::trigger_job(std::string_view job_id) {
  CronJobRecord copy;
  {
    std::lock_guard lock(mutex_);
    auto it = jobs_.find(job_id);
    if (it == jobs_.end()) return std::unexpected(RuntimeError{"Unknown cron job: " + std::string(job_id)});
    copy = it->second;
  }

  std::expected<std::string, RuntimeError> res =
      handler_ ? handler_(copy) : std::expected<std::string, RuntimeError>(std::string("executed"));

  std::lock_guard lock(mutex_);
  auto it = jobs_.find(job_id);
  if (it != jobs_.end()) {
    it->second.last_run_at = utc_now_iso();
    it->second.run_count += 1;
    if (res) {
      it->second.last_status = "ok";
      it->second.last_error.clear();
    } else {
      it->second.last_status = "error";
      it->second.last_error = res.error().message;
    }
    persist_job(it->second);
  }
  return res;
}

size_t CronScheduler::tick(std::time_t now_utc) {
  std::tm utc_tm{};
#ifdef _WIN32
  gmtime_s(&utc_tm, &now_utc);
#else
  gmtime_r(&now_utc, &utc_tm);
#endif
  std::time_t minute_bucket = now_utc / 60;
  std::vector<std::string> due;
  {
    std::lock_guard lock(mutex_);
    for (const auto& [id, job] : jobs_) {
      if (!job.enabled) continue;
      if (last_triggered_min_[id] == minute_bucket) continue;
      auto fields = parse_expression(job.expression);
      if (fields && matches_tm(*fields, utc_tm)) {
        last_triggered_min_[id] = minute_bucket;
        due.push_back(id);
      }
    }
  }
  for (const auto& id : due) {
    (void)trigger_job(id);
  }
  return due.size();
}

void CronScheduler::start(int poll_interval_ms) {
  if (running_.exchange(true)) return;
  worker_ = std::jthread([this, poll_interval_ms](std::stop_token st) {
    while (running_ && !st.stop_requested()) {
      (void)tick();
      std::this_thread::sleep_for(std::chrono::milliseconds(std::max(100, poll_interval_ms)));
    }
  });
}

void CronScheduler::stop() {
  running_ = false;
  if (worker_.joinable()) {
    worker_.request_stop();
    worker_.join();
  }
}

}  // namespace liate
