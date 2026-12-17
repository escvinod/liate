#include "liate/env.hpp"

#include <cassert>
#include <filesystem>
#include <iostream>
#include <thread>

using namespace liate;

int main() {
  // 1. JSON parser & serializer roundtrip
  auto parsed = Json::parse(R"({"name":"Liate","num":42,"ok":true,"arr":[1,"two",null]})");
  assert(parsed.has_value());
  assert((*parsed)["name"].as_string() == "Liate");
  assert((*parsed)["num"].as_int() == 42);
  assert((*parsed)["ok"].as_bool() == true);
  assert((*parsed)["arr"].as_array().size() == 3);

  // 2. Dotenv parse + Rust AUM $VAR resolution
  auto dotenv_map = DotenvLoader::parse_dotenv_content(
      "# comment\n"
      "SARVAM_API_KEY=\"sk_test_9876543210\"\n"
      "export CUSTOM_TAG='v23'\n");
  assert(dotenv_map["SARVAM_API_KEY"] == "sk_test_9876543210");
  assert(dotenv_map["CUSTOM_TAG"] == "v23");

  auto resolved = DotenvLoader::resolve(
      {{"KEY", "$SARVAM_API_KEY"}, {"STATIC", "hello"}},
      dotenv_map);
  assert(resolved.has_value());
  assert((*resolved)["KEY"] == "sk_test_9876543210");
  assert((*resolved)["STATIC"] == "hello");
  assert(DotenvLoader::mask_secret("sk_test_9876543210") == "sk_t***3210");

  // 3. Sandbox network & filesystem guardrails
  SandboxConfig sb = SandboxGuard::create_from_env({{"LIATE_FS_ALLOW_WRITE", "false"}});
  assert(sb.read_only_fs == true);
  assert(!SandboxGuard::assert_path_allowed("project/.env", SandboxGuard::AccessMode::Read, sb).has_value());
  assert(!SandboxGuard::assert_path_allowed("~/.ssh/id_rsa", SandboxGuard::AccessMode::Read, sb).has_value());
  assert(!SandboxGuard::assert_path_allowed("notes.txt", SandboxGuard::AccessMode::Write, sb).has_value());
  assert(SandboxGuard::assert_path_allowed("src/main.cpp", SandboxGuard::AccessMode::Read, sb).has_value());

  sb.allowed_domains = {"sarvam.ai"};
  assert(SandboxGuard::assert_network_allowed("https://api.sarvam.ai/v2/chat/completions", sb).has_value());
  assert(!SandboxGuard::assert_network_allowed("https://evil.example.com/steal", sb).has_value());

  // 4. LiateFs atomic write + sanitize_slug
  assert(LiateFs::sanitize_slug("Lia Windows Agent!") == "lia-windows-agent");
  auto temp_file = std::filesystem::temp_directory_path() / "liate_cpp_env_test.txt";
  assert(LiateFs::atomic_write_text(temp_file, "ok").has_value());
  std::filesystem::remove(temp_file);

  // 5. AgentLogger + mandatory Rust OM secret redaction
  AgentLogger logger(":memory:", {"sk_live_verysecretvalue99"});
  Json meta = Json::object();
  meta["auth"] = Json("Bearer sk_live_verysecretvalue99");
  auto entry = logger.log(LogLevel::Info, "TestAgent", "llm.request",
                          "Calling with sk_live_verysecretvalue99", meta, "run-1");
  assert(entry.has_value());
  assert(entry->message.find("sk_live_verysecretvalue99") == std::string::npos);
  assert(entry->data["auth"].as_string().find("sk_live_verysecretvalue99") == std::string::npos);
  assert(logger.query({.run_id = "run-1"}).size() == 1);

  // 6. Tracer TTFT / TTFC / p50 / OTLP export
  Tracer tracer("liate-test");
  auto sp = tracer.start_span("llm.chat", SpanKind::Llm);
  std::this_thread::sleep_for(std::chrono::milliseconds(5));
  sp->mark_first_token();
  sp->set_attribute("provider", Json("sarvam"));
  auto rec = sp->end("ok");
  assert(rec.duration_ms >= 3.0);
  assert(rec.ttft_ms.has_value());
  auto agg = tracer.aggregate();
  assert(agg["llm.chat"].count == 1);
  assert(agg["llm.chat"].p50_ms == rec.duration_ms);
  Json otlp = tracer.export_otlp_json();
  assert(otlp["resourceSpans"].as_array().size() == 1);

  std::cout << "Layer [E] Environment C++23 tests passed cleanly!\n";
  return 0;
}
