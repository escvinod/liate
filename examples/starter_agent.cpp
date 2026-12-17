#include "liate/agent.hpp"

#include <iostream>

/**
 * 1 Class = 1 AI Agent in pure C++23 (L · I · A · T · E).
 *
 * Works with cloud Frontier providers (e.g. "sarvam/sarvam-105b", "openai/gpt-4o")
 * or local llama.cpp ("llamacpp/local-model" targeting http://127.0.0.1:8080/v1).
 */
class StarterAgent : public liate::Agent {
 public:
  StarterAgent() {
    llm = "sarvam/sarvam-105b";
    integration = {{"memory", "ephemeral"}};
    agent.name = "StarterCppAgent";
    agent.intent = "Concise engineering assistant built in pure C++23 on L·I·A·T·E.";
    agent.max_steps = 4;
    tools = {"builtin:math", "builtin:datetime"};
  }
};

int main(int argc, char** argv) {
  StarterAgent starter;

  auto aum = starter.normalized_aum();
  if (!aum) {
    std::cerr << "AUM error: " << aum.error().message << "\n";
    return 1;
  }

  std::cout << "Normalized AUM: " << *aum << "\n";
  if (argc > 1) {
    auto res = starter.run(argv[1]);
    if (!res) {
      std::cerr << "Run error: " << res.error().message << "\n";
      return 1;
    }
    std::cout << res->text << "\n";
  }
  return 0;
}
