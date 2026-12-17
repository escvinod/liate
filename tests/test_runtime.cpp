#include "liate/runtime.hpp"

#include <cassert>
#include <iostream>

using namespace liate;

int main() {
  // 1. Cron 5-field parser & scheduled tick trigger
  int triggered = 0;
  CronScheduler cron(":memory:", [&](const CronJobRecord& job) -> std::expected<std::string, RuntimeError> {
    ++triggered;
    return "ran:" + job.id;
  });
  assert(!CronScheduler::parse_expression("invalid").has_value());
  assert(cron.upsert_job(CronJobRecord{.id = "every_min", .expression = "* * * * *", .agent_name = "Test", .prompt = "ping"})
             .has_value());
  size_t count = cron.tick(1797500040);
  assert(count == 1 && triggered == 1);
  // Same minute bucket must not double-fire
  assert(cron.tick(1797500045) == 0 && triggered == 1);

  // 2. Native C++23 HTTP/1.1 + A2A Server live loopback probe over Winsock2 / HttpClient
  auto agent = std::make_shared<Agent>();
  agent->agent.name = "RuntimeHttpAgent";
  agent->agent.intent = "Live HTTP server test agent";
  agent->llm = "sarvam/sarvam-105b";
  agent->agent.skills = {"healthcheck"};

  HttpServer srv(agent, nullptr, "127.0.0.1", 0);
  auto port = srv.start_async();
  assert(port.has_value() && *port > 0);

  std::string base = "http://127.0.0.1:" + std::to_string(*port);
  auto health = HttpClient::request("GET", base + "/health");
  assert(health.has_value() && health->status_code == 200);
  auto hj = Json::parse(health->body);
  assert(hj.has_value() && (*hj)["runtime"].as_string() == "liate-cpp23");

  auto card = HttpClient::request("GET", base + "/.well-known/agent-card.json");
  assert(card.has_value() && card->status_code == 200);
  auto cj = Json::parse(card->body);
  assert(cj.has_value() && (*cj)["name"].as_string() == "RuntimeHttpAgent");

  srv.stop();
  std::cout << "Layer [Runtime] Cron + HTTP + A2A Server C++23 tests passed cleanly!\n";
  return 0;
}
