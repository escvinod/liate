#include "liate/llm.hpp"

#include <chrono>

namespace liate {

SseAccumulator::SseAccumulator(std::string requested_model,
                               std::function<void(std::string_view)> on_token,
                               std::function<void(std::string_view)> on_reasoning_token)
    : resolved_model_(std::move(requested_model)),
      on_token_(std::move(on_token)),
      on_reasoning_token_(std::move(on_reasoning_token)) {}

void SseAccumulator::feed_chunk(std::string_view chunk) {
  buffer_.append(chunk.data(), chunk.size());
  size_t pos = 0;
  while (true) {
    size_t nl = buffer_.find('\n', pos);
    if (nl == std::string::npos) break;
    std::string_view line(buffer_.data() + pos, nl - pos);
    if (!line.empty() && line.back() == '\r') {
      line.remove_suffix(1);
    }
    process_line(line);
    pos = nl + 1;
  }
  if (pos > 0) {
    buffer_.erase(0, pos);
  }
}

void SseAccumulator::process_line(std::string_view line) {
  while (!line.empty() && (line.front() == ' ' || line.front() == '\t' || line.front() == '\r')) {
    line.remove_prefix(1);
  }
  while (!line.empty() && (line.back() == ' ' || line.back() == '\t' || line.back() == '\r')) {
    line.remove_suffix(1);
  }
  if (!line.starts_with("data:")) return;
  line.remove_prefix(5);
  while (!line.empty() && line.front() == ' ') line.remove_prefix(1);
  if (line.empty() || line == "[DONE]") return;

  auto parsed = Json::parse(line);
  if (!parsed || !parsed->is_object()) return;

  if (const Json* m = parsed->find("model"); m && m->is_string() && !m->as_string().empty()) {
    resolved_model_ = m->as_string();
  }
  if (const Json* u = parsed->find("usage"); u && u->is_object()) {
    LlmUsage stats;
    stats.prompt_tokens = (*u)["prompt_tokens"].is_number() ? (*u)["prompt_tokens"].as_int()
                                                             : (*u)["promptTokens"].as_int();
    stats.completion_tokens = (*u)["completion_tokens"].is_number() ? (*u)["completion_tokens"].as_int()
                                                                     : (*u)["completionTokens"].as_int();
    stats.total_tokens = (*u)["total_tokens"].is_number() ? (*u)["total_tokens"].as_int()
                                                           : (*u)["totalTokens"].as_int();
    usage_ = stats;
  }

  const Json* choices = parsed->find("choices");
  const Json* delta = (choices && choices->is_array() && !choices->as_array().empty())
                          ? choices->as_array()[0].find("delta")
                          : nullptr;
  if (!delta || !delta->is_object()) {
    if (const Json* resp = parsed->find("response"); resp && resp->is_string() && !resp->as_string().empty()) {
      text_ += resp->as_string();
      if (on_token_) on_token_(resp->as_string());
    }
    return;
  }

  const Json* r_chunk = delta->find("reasoning_content");
  if (!r_chunk || !r_chunk->is_string()) r_chunk = delta->find("reasoning");
  if (r_chunk && r_chunk->is_string() && !r_chunk->as_string().empty()) {
    reasoning_ += r_chunk->as_string();
    if (on_reasoning_token_) on_reasoning_token_(r_chunk->as_string());
  }

  if (const Json* content = delta->find("content"); content && content->is_string() && !content->as_string().empty()) {
    text_ += content->as_string();
    if (on_token_) on_token_(content->as_string());
  }

  if (const Json* tcs = delta->find("tool_calls"); tcs && tcs->is_array()) {
    for (const auto& tc : tcs->as_array()) {
      if (!tc.is_object()) continue;
      int idx = static_cast<int>(tc["index"].is_number() ? tc["index"].as_int() : 0);
      auto& acc = tool_calls_[idx];
      if (acc.id.empty()) {
        auto now_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                          std::chrono::system_clock::now().time_since_epoch())
                          .count();
        acc.id = "call_" + std::to_string(now_ms) + "_" + std::to_string(idx);
      }
      if (const Json* id = tc.find("id"); id && id->is_string() && !id->as_string().empty()) {
        acc.id = id->as_string();
      }
      if (const Json* fn = tc.find("function"); fn && fn->is_object()) {
        if (const Json* name = fn->find("name"); name && name->is_string()) {
          acc.name += name->as_string();
        }
        if (const Json* args = fn->find("arguments"); args && args->is_string()) {
          acc.args_raw += args->as_string();
        }
      }
    }
  }
}

LlmChatResponse SseAccumulator::finalize() {
  if (!buffer_.empty()) {
    process_line(buffer_);
    buffer_.clear();
  }

  LlmChatResponse resp;
  resp.text = text_.empty() ? reasoning_ : text_;
  if (!reasoning_.empty()) resp.reasoning_content = reasoning_;
  resp.model = resolved_model_;
  resp.usage = usage_;

  for (const auto& [_, tc] : tool_calls_) {
    Json args = Json::object();
    if (!tc.args_raw.empty()) {
      if (auto parsed = Json::parse(tc.args_raw)) {
        args = std::move(*parsed);
      } else {
        args["raw"] = Json(tc.args_raw);
      }
    }
    resp.tool_calls.push_back(LlmToolCall{.id = tc.id, .name = tc.name, .arguments = std::move(args)});
  }
  return resp;
}

LlmChatResponse SseAccumulator::parse_text(std::string_view raw_sse,
                                           std::string requested_model,
                                           std::function<void(std::string_view)> on_token,
                                           std::function<void(std::string_view)> on_reasoning_token) {
  SseAccumulator acc(std::move(requested_model), std::move(on_token), std::move(on_reasoning_token));
  acc.feed_chunk(raw_sse);
  return acc.finalize();
}

}  // namespace liate
