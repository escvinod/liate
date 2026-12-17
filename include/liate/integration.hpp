#pragma once

#include "liate/env.hpp"
#include "liate/json.hpp"
#include "liate/llm.hpp"

#include <expected>
#include <filesystem>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace liate {

struct IntegrationError {
  std::string message;
};

struct SessionData {
  std::string session_id;
  std::string created_at;
  std::string updated_at;
  Json metadata = Json::object();
  std::vector<LlmMessage> messages;
  Json state = Json::object();
};

/**
 * Layer [I] Polymorphic Memory Backend Interface (RAII-safe OOP base class).
 */
class MemoryAdapter {
 public:
  virtual ~MemoryAdapter() = default;
  virtual std::expected<std::optional<SessionData>, IntegrationError> load(std::string_view session_id) = 0;
  virtual std::expected<void, IntegrationError> save(const SessionData& data) = 0;
  virtual void close() {}
};

class InMemoryAdapter final : public MemoryAdapter {
 public:
  std::expected<std::optional<SessionData>, IntegrationError> load(std::string_view session_id) override;
  std::expected<void, IntegrationError> save(const SessionData& data) override;

 private:
  std::map<std::string, SessionData, std::less<>> store_;
};

class FileJsonAdapter final : public MemoryAdapter {
 public:
  explicit FileJsonAdapter(std::filesystem::path file_path);

  std::expected<std::optional<SessionData>, IntegrationError> load(std::string_view session_id) override;
  std::expected<void, IntegrationError> save(const SessionData& data) override;

  const std::filesystem::path& file_path() const { return file_path_; }

 private:
  std::filesystem::path file_path_;
};

struct SqliteImpl;

/**
 * Native SQLite3 WAL-mode & Turso libsql:// Session & State Adapter.
 */
class SqliteMemoryAdapter final : public MemoryAdapter {
 public:
  explicit SqliteMemoryAdapter(std::string target);
  ~SqliteMemoryAdapter() override;

  SqliteMemoryAdapter(const SqliteMemoryAdapter&) = delete;
  SqliteMemoryAdapter& operator=(const SqliteMemoryAdapter&) = delete;

  std::expected<std::optional<SessionData>, IntegrationError> load(std::string_view session_id) override;
  std::expected<void, IntegrationError> save(const SessionData& data) override;
  void close() override;

  const std::string& location() const { return location_; }
  const std::string& default_session_id() const { return default_session_id_; }
  bool is_remote() const { return is_remote_; }

 private:
  bool is_remote_ = false;
  std::string location_;
  std::string default_session_id_;
  std::unique_ptr<SqliteImpl> db_;

  std::expected<void, IntegrationError> ensure_open();
};

/**
 * Layer [I] Unified Session Manager (in-memory, .liate/sessions/*.json, sqlite://, or libsql://).
 */
class Session {
 public:
  explicit Session(std::string_view target = "",
                   Json metadata = Json::object(),
                   std::shared_ptr<MemoryAdapter> adapter = nullptr);

  std::expected<SessionData, IntegrationError> load();
  std::expected<void, IntegrationError> save();
  std::expected<void, IntegrationError> append(const LlmMessage& message);
  std::expected<void, IntegrationError> append(const std::vector<LlmMessage>& messages);
  std::expected<void, IntegrationError> set_state(std::string key, Json value);
  std::expected<void, IntegrationError> clear();

  const std::string& session_id() const { return data_.session_id; }
  const std::vector<LlmMessage>& messages() const { return data_.messages; }
  const Json& get_state(std::string_view key) const;
  const SessionData& data() const { return data_; }

 private:
  std::shared_ptr<MemoryAdapter> adapter_;
  SessionData data_;
  bool loaded_ = false;
};

struct KnowledgeDoc {
  std::string id;
  std::string source;
  std::string content;
  Json metadata = Json::object();
  std::vector<double> embedding;
};

struct KnowledgeHit {
  std::string id;
  std::string source;
  std::string content;
  double score = 0.0;
};

/**
 * Layer [I] Knowledge Context & Semantic/Lexical Retrieval Manager.
 */
class KnowledgeManager {
 public:
  static double cosine_similarity(const std::vector<double>& a, const std::vector<double>& b);

  static std::expected<KnowledgeManager, IntegrationError> resolve(
      const std::vector<std::string>& sources,
      const std::filesystem::path& base_dir = std::filesystem::current_path(),
      const SandboxConfig* sandbox = nullptr);

  void add_document(KnowledgeDoc doc);
  std::vector<KnowledgeHit> search(std::string_view query, size_t top_k = 5) const;
  std::vector<KnowledgeHit> search_vector(const std::vector<double>& query_embedding, size_t top_k = 5) const;

  const std::vector<KnowledgeDoc>& documents() const { return documents_; }
  size_t total_chars() const;

 private:
  std::vector<KnowledgeDoc> documents_;
};

/**
 * Layer [I] External HTTP API & Webhook Connectors with Layer [E] SandboxGuard enforcement.
 */
class HttpApiConnector {
 public:
  HttpApiConnector(std::string base_url,
                   std::map<std::string, std::string> default_headers = {},
                   SandboxConfig sandbox = {});

  std::expected<HttpResponse, IntegrationError> request(
      std::string_view method,
      std::string_view path_or_url,
      const Json& body = Json(),
      const std::map<std::string, std::string>& extra_headers = {}) const;

 private:
  std::string base_url_;
  std::map<std::string, std::string> default_headers_;
  SandboxConfig sandbox_;
};

class WebhookConnector {
 public:
  static std::expected<HttpResponse, IntegrationError> emit(
      std::string_view url,
      const Json& payload,
      const std::map<std::string, std::string>& headers = {},
      const SandboxConfig* sandbox = nullptr);
};

}  // namespace liate
