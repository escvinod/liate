#pragma once

#include "liate/agent.hpp"
#include "liate/json.hpp"

#include <atomic>
#include <chrono>
#include <ctime>
#include <expected>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

namespace liate {

struct RuntimeError {
  std::string message;
};

struct CronScheduleFields {
  std::vector<int> minutes;
  std::vector<int> hours;
  std::vector<int> days_of_month;
  std::vector<int> months;
  std::vector<int> days_of_week;
};

struct CronJobRecord {
  std::string id;
  std::string expression;
  std::string agent_name;
  std::string prompt;
  bool enabled = true;
  bool allow_overlap = false;
  std::string last_run_at;
  std::string last_status;
  std::string last_error;
  int run_count = 0;
};

/**
 * Layer [A]/[E] Cron Scheduler with 5-field cron parser & SQLite3 persistence.
 */
class CronScheduler {
 public:
  using JobHandler = std::function<std::expected<std::string, RuntimeError>(const CronJobRecord&)>;

  explicit CronScheduler(std::string db_path = ":memory:", JobHandler handler = nullptr);
  ~CronScheduler();

  CronScheduler(const CronScheduler&) = delete;
  CronScheduler& operator=(const CronScheduler&) = delete;

  static std::expected<CronScheduleFields, RuntimeError> parse_expression(std::string_view expr);
  static bool matches_tm(const CronScheduleFields& fields, const std::tm& utc_tm);

  std::expected<void, RuntimeError> upsert_job(CronJobRecord job);
  std::vector<CronJobRecord> list_jobs();
  std::expected<std::string, RuntimeError> trigger_job(std::string_view job_id);
  size_t tick(std::time_t now_utc = std::time(nullptr));

  void start(int poll_interval_ms = 1000);
  void stop();

 private:
  struct Impl;
  std::string db_path_;
  JobHandler handler_;
  std::unique_ptr<Impl> impl_;
  std::mutex mutex_;
  std::map<std::string, CronJobRecord, std::less<>> jobs_;
  std::map<std::string, std::time_t, std::less<>> last_triggered_min_;
  std::atomic<bool> running_{false};
  std::jthread worker_;

  std::expected<void, RuntimeError> ensure_open();
  void persist_job(const CronJobRecord& job);
};

struct HttpServerRequest {
  std::string method;
  std::string path;
  std::string query;
  std::map<std::string, std::string> headers;
  std::string body;
};

struct HttpServerResponse {
  int status = 200;
  std::string content_type = "application/json";
  std::string body = "{}";
};

/**
 * Native C++23 HTTP/1.1 & A2A v1.0 Server (Winsock2 / POSIX sockets, zero external web deps).
 * Serves /health, /.well-known/agent-card.json, /.well-known/agent.json, POST /run, POST /a2a,
 * GET /checkpoints, GET /logs, and GET /cron.
 */
class HttpServer {
 public:
  explicit HttpServer(std::shared_ptr<Agent> agent,
                      std::shared_ptr<CronScheduler> cron = nullptr,
                      std::string host = "127.0.0.1",
                      int port = 7071);
  ~HttpServer();

  HttpServer(const HttpServer&) = delete;
  HttpServer& operator=(const HttpServer&) = delete;

  HttpServerResponse handle_request(const HttpServerRequest& req) const;

  std::expected<int, RuntimeError> start_async();
  void stop();
  int bound_port() const { return bound_port_; }
  std::string base_url() const;

 private:
  std::shared_ptr<Agent> agent_;
  std::shared_ptr<CronScheduler> cron_;
  std::string host_;
  int requested_port_ = 7071;
  int bound_port_ = 0;
  std::atomic<bool> running_{false};
  uintptr_t listen_socket_ = ~static_cast<uintptr_t>(0);
  std::jthread accept_thread_;

  void accept_loop();
};

}  // namespace liate
