#include "liate/integration.hpp"

#include <cassert>
#include <filesystem>
#include <iostream>

using namespace liate;

int main() {
  // 1. In-memory session + state persistence
  Session mem_sess(":memory:");
  assert(mem_sess.append(LlmMessage{.role = "user", .content = "Hello C++23"}).has_value());
  assert(mem_sess.set_state("tier", Json("enterprise")).has_value());
  assert(mem_sess.messages().size() == 1);
  assert(mem_sess.get_state("tier").as_string() == "enterprise");

  // 2. Native SQLite3 WAL-mode persistence + reopen roundtrip
  auto db_path = std::filesystem::temp_directory_path() / "liate_cpp_session_test.db";
  std::filesystem::remove(db_path);
  {
    Session sql_sess("sqlite://" + db_path.string() + "#alpha");
    assert(sql_sess.load().has_value());
    assert(sql_sess.append(LlmMessage{.role = "user", .content = "Persistent turn 1"}).has_value());
    assert(sql_sess.set_state("step", Json(3)).has_value());
  }
  {
    Session reloaded("sqlite://" + db_path.string() + "#alpha");
    auto loaded = reloaded.load();
    assert(loaded.has_value());
    assert(loaded->messages.size() == 1);
    assert(loaded->messages[0].content == "Persistent turn 1");
    assert(reloaded.get_state("step").as_int() == 3);
  }
  std::filesystem::remove(db_path);

  // 3. FileJsonAdapter atomic write + reload
  auto json_path = std::filesystem::temp_directory_path() / "liate_cpp_session_test.json";
  std::filesystem::remove(json_path);
  {
    Session f_sess(json_path.string());
    assert(f_sess.append(LlmMessage{.role = "assistant", .content = "Saved JSON"}).has_value());
    Session f_reloaded(json_path.string());
    auto loaded = f_reloaded.load();
    assert(loaded.has_value());
    assert(loaded->messages.size() == 1);
    assert(loaded->messages[0].content == "Saved JSON");
  }
  std::filesystem::remove(json_path);

  // 4. KnowledgeManager lexical & vector cosine search + Sandbox violation rejection
  auto km = KnowledgeManager::resolve(
      {"Liate is the Runtime for Object-Oriented Agents built on C++23 and Rust."});
  assert(km.has_value());
  auto hits = km->search("C++23 AI Agents");
  assert(hits.size() == 1 && hits[0].score == 1.0);

  double sim = KnowledgeManager::cosine_similarity({1.0, 0.0, 0.0}, {1.0, 0.0, 0.0});
  assert(sim > 0.999);

  // 5. HttpApiConnector SandboxGuard domain boundary enforcement
  SandboxConfig sb;
  sb.allowed_domains = {"api.sarvam.ai"};
  HttpApiConnector api("https://blocked.example.org", {}, sb);
  auto blocked = api.request("GET", "/v1/health");
  assert(!blocked.has_value());
  assert(blocked.error().message.find("Sandbox Violation") != std::string::npos);

  std::cout << "Layer [I] Integration C++23 tests (SQLite3 + FileJson + Knowledge + Connectors) passed cleanly!\n";
  return 0;
}
