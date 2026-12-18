#include "liate/runtime.hpp"

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>
#endif

#include <algorithm>
#include <cctype>
#include <sstream>

namespace liate {

namespace {

#ifdef _WIN32
void ensure_winsock() {
  static const bool kInit = []() {
    WSADATA wsa{};
    return WSAStartup(MAKEWORD(2, 2), &wsa) == 0;
  }();
  (void)kInit;
}
using NativeSocket = SOCKET;
constexpr NativeSocket kInvalidSock = INVALID_SOCKET;
void close_native_socket(NativeSocket s) {
  if (s != INVALID_SOCKET) closesocket(s);
}
#else
using NativeSocket = int;
constexpr NativeSocket kInvalidSock = -1;
void close_native_socket(NativeSocket s) {
  if (s >= 0) ::close(s);
}
#endif

std::string to_lower_copy(std::string_view s) {
  std::string out(s);
  std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return out;
}

std::string reason_phrase(int code) {
  switch (code) {
    case 200: return "OK";
    case 400: return "Bad Request";
    case 404: return "Not Found";
    case 405: return "Method Not Allowed";
    case 500: return "Internal Server Error";
    default: return "OK";
  }
}

std::optional<HttpServerRequest> read_http_request(NativeSocket client_sock) {
  std::string raw;
  char buf[4096];
  size_t header_end = std::string::npos;
  size_t content_length = 0;

  while (true) {
    int n = recv(client_sock, buf, sizeof(buf), 0);
    if (n <= 0) break;
    raw.append(buf, static_cast<size_t>(n));
    if (header_end == std::string::npos) {
      header_end = raw.find("\r\n\r\n");
      if (header_end != std::string::npos) {
        std::string hdr_block = to_lower_copy(std::string_view(raw).substr(0, header_end));
        if (size_t cl_pos = hdr_block.find("content-length:"); cl_pos != std::string::npos) {
          size_t line_end = hdr_block.find("\r\n", cl_pos);
          std::string val = hdr_block.substr(cl_pos + 15, line_end - (cl_pos + 15));
          content_length = static_cast<size_t>(std::strtoull(val.c_str(), nullptr, 10));
        }
      }
    }
    if (header_end != std::string::npos && raw.size() >= header_end + 4 + content_length) {
      break;
    }
  }
  if (header_end == std::string::npos) return std::nullopt;

  HttpServerRequest req;
  std::string header_str = raw.substr(0, header_end);
  req.body = raw.substr(header_end + 4, content_length);

  std::istringstream hss(header_str);
  std::string req_line;
  if (!std::getline(hss, req_line)) return std::nullopt;
  if (!req_line.empty() && req_line.back() == '\r') req_line.pop_back();
  std::istringstream rl(req_line);
  std::string raw_target;
  rl >> req.method >> raw_target;

  if (size_t q = raw_target.find('?'); q != std::string::npos) {
    req.path = raw_target.substr(0, q);
    req.query = raw_target.substr(q + 1);
  } else {
    req.path = std::move(raw_target);
  }

  std::string hline;
  while (std::getline(hss, hline)) {
    if (!hline.empty() && hline.back() == '\r') hline.pop_back();
    size_t colon = hline.find(':');
    if (colon == std::string::npos) continue;
    std::string k = to_lower_copy(hline.substr(0, colon));
    std::string v = hline.substr(colon + 1);
    while (!v.empty() && (v.front() == ' ' || v.front() == '\t')) v.erase(v.begin());
    req.headers.insert_or_assign(std::move(k), std::move(v));
  }
  return req;
}

}  // namespace

HttpServer::HttpServer(std::shared_ptr<Agent> agent,
                       std::shared_ptr<CronScheduler> cron,
                       std::string host,
                       int port)
    : agent_(std::move(agent)), cron_(std::move(cron)), host_(std::move(host)), requested_port_(port) {}

HttpServer::~HttpServer() { stop(); }

std::string HttpServer::base_url() const {
  return "http://" + host_ + ":" + std::to_string(bound_port_ > 0 ? bound_port_ : requested_port_);
}

HttpServerResponse HttpServer::handle_request(const HttpServerRequest& req) const {
  if (req.method == "GET" && req.path == "/health") {
    Json o = Json::object();
    o["ok"] = Json(true);
    o["runtime"] = Json("liate-cpp23");
    o["version"] = Json("0.6.0");
    o["agent"] = Json(agent_ ? agent_->agent.name : "");
    return {.status = 200, .body = o.dump()};
  }

  if (req.method == "GET" && (req.path == "/.well-known/agent-card.json" || req.path == "/.well-known/agent.json")) {
    if (!agent_) return {.status = 404, .body = R"({"error":"No agent mounted"})"};
    return {.status = 200, .body = agent_->a2a_card(base_url()).dump(2)};
  }

  if (req.method == "POST" && req.path == "/run") {
    if (!agent_) return {.status = 500, .body = R"({"error":"No agent mounted"})"};
    auto body = Json::parse(req.body);
    if (!body || !body->is_object()) {
      return {.status = 400, .body = R"({"error":"Invalid JSON request body"})"};
    }
    std::string prompt = (*body)["prompt"].as_string_or((*body)["input"].as_string_or(""));
    if (prompt.empty()) {
      return {.status = 400, .body = R"({"error":"Missing required 'prompt' string"})"};
    }
    AgentRunOptions opts;
    opts.model_tag = (*body)["modelTag"].as_string_or("");
    if (auto st = parse_agent_strategy((*body)["strategy"].as_string_or("")); st) {
      opts.strategy = *st;
    }
    if (std::string rt = (*body)["runtime"].as_string_or(""); !rt.empty()) {
      opts.codeact.runtime = std::move(rt);
    }
    auto res = agent_->run(prompt, std::move(opts));
    if (!res) {
      Json err = Json::object();
      err["ok"] = Json(false);
      err["error"] = Json(res.error().message);
      return {.status = 500, .body = err.dump()};
    }
    Json out = Json::object();
    out["ok"] = Json(true);
    out["text"] = Json(res->text);
    out["model"] = Json(res->model);
    out["runId"] = Json(res->run_id);
    out["traceId"] = Json(res->trace_id);
    out["paused"] = Json(res->paused);
    if (!res->checkpoint_id.empty()) out["checkpointId"] = Json(res->checkpoint_id);
    return {.status = 200, .body = out.dump()};
  }

  if (req.method == "POST" && req.path == "/a2a") {
    if (!agent_) return {.status = 500, .body = R"({"error":"No agent mounted"})"};
    auto rpc = Json::parse(req.body);
    if (!rpc || !rpc->is_object()) {
      return {.status = 400, .body = R"({"jsonrpc":"2.0","error":{"code":-32700,"message":"Parse error"}})"};
    }
    std::string method = (*rpc)["method"].as_string_or("");
    if (method != "message/send" && method != "tasks/send") {
      return {.status = 404, .body = R"({"jsonrpc":"2.0","error":{"code":-32601,"message":"Method not found"}})"};
    }
    std::string text = (*rpc)["params"]["message"]["parts"].at(0)["text"].as_string_or("");
    if (text.empty()) {
      return {.status = 400, .body = R"({"jsonrpc":"2.0","error":{"code":-32602,"message":"Missing text part"}})"};
    }
    auto res = agent_->run(text);
    Json resp = Json::object();
    resp["jsonrpc"] = Json("2.0");
    resp["id"] = (*rpc)["id"];
    if (!res) {
      Json err = Json::object();
      err["code"] = Json(-32000);
      err["message"] = Json(res.error().message);
      resp["error"] = std::move(err);
      return {.status = 500, .body = resp.dump()};
    }
    Json part = Json::object();
    part["kind"] = Json("text");
    part["text"] = Json(res->text);
    Json parts = Json::array();
    parts.push_back(std::move(part));
    Json msg = Json::object();
    msg["role"] = Json("agent");
    msg["parts"] = std::move(parts);
    Json status = Json::object();
    status["state"] = Json("completed");
    status["message"] = std::move(msg);
    Json result = Json::object();
    result["id"] = Json(res->run_id);
    result["status"] = std::move(status);
    resp["result"] = std::move(result);
    return {.status = 200, .body = resp.dump()};
  }

  if (req.method == "GET" && req.path == "/checkpoints") {
    Json arr = Json::array();
    if (agent_) {
      for (const auto& s : agent_->checkpoints.list()) {
        Json item = Json::object();
        item["checkpointId"] = Json(s.checkpoint_id);
        item["agentName"] = Json(s.agent_name);
        item["status"] = Json(checkpoint_status_to_string(s.status));
        item["step"] = Json(s.step);
        arr.push_back(std::move(item));
      }
    }
    Json out = Json::object();
    out["checkpoints"] = std::move(arr);
    return {.status = 200, .body = out.dump()};
  }

  if (req.method == "GET" && req.path == "/logs") {
    Json arr = Json::array();
    if (agent_ && agent_->env_layer.logger) {
      for (const auto& e : agent_->env_layer.logger->query()) {
        Json item = Json::object();
        item["id"] = Json(e.id);
        item["timestamp"] = Json(e.timestamp);
        item["level"] = Json(log_level_to_string(e.level));
        item["event"] = Json(e.event);
        item["message"] = Json(e.message);
        arr.push_back(std::move(item));
      }
    }
    Json out = Json::object();
    out["logs"] = std::move(arr);
    return {.status = 200, .body = out.dump()};
  }

  if (req.method == "GET" && req.path == "/cron") {
    Json arr = Json::array();
    if (cron_) {
      for (const auto& j : cron_->list_jobs()) {
        Json item = Json::object();
        item["id"] = Json(j.id);
        item["expression"] = Json(j.expression);
        item["enabled"] = Json(j.enabled);
        item["lastStatus"] = Json(j.last_status);
        item["runCount"] = Json(j.run_count);
        arr.push_back(std::move(item));
      }
    }
    Json out = Json::object();
    out["jobs"] = std::move(arr);
    return {.status = 200, .body = out.dump()};
  }

  return {.status = 404, .body = R"({"error":"Not found"})"};
}

std::expected<int, RuntimeError> HttpServer::start_async() {
#ifdef _WIN32
  ensure_winsock();
#endif
  NativeSocket sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (sock == kInvalidSock) {
    return std::unexpected(RuntimeError{"Failed to create HTTP server socket"});
  }

  int opt = 1;
#ifdef _WIN32
  setsockopt(sock, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&opt), sizeof(opt));
#else
  setsockopt(sock, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt));
#endif

  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_port = htons(static_cast<uint16_t>(requested_port_));
  inet_pton(AF_INET, host_.c_str(), &addr.sin_addr);

  if (bind(sock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0) {
    close_native_socket(sock);
    return std::unexpected(RuntimeError{"Failed to bind HTTP server on " + host_ + ":" + std::to_string(requested_port_)});
  }
  if (listen(sock, 32) != 0) {
    close_native_socket(sock);
    return std::unexpected(RuntimeError{"Failed to listen on HTTP server socket"});
  }

  socklen_t len = sizeof(addr);
  if (getsockname(sock, reinterpret_cast<sockaddr*>(&addr), &len) == 0) {
    bound_port_ = ntohs(addr.sin_port);
  } else {
    bound_port_ = requested_port_;
  }

  listen_socket_ = static_cast<uintptr_t>(sock);
  running_ = true;
  accept_thread_ = std::jthread([this](std::stop_token) { accept_loop(); });
  return bound_port_;
}

void HttpServer::accept_loop() {
  NativeSocket srv = static_cast<NativeSocket>(listen_socket_);
  while (running_) {
    sockaddr_in client_addr{};
    socklen_t clen = sizeof(client_addr);
    NativeSocket client = accept(srv, reinterpret_cast<sockaddr*>(&client_addr), &clen);
    if (client == kInvalidSock) break;

    auto req = read_http_request(client);
    HttpServerResponse resp =
        req.has_value() ? handle_request(*req) : HttpServerResponse{.status = 400, .body = R"({"error":"Malformed HTTP"})"};

    std::ostringstream out;
    out << "HTTP/1.1 " << resp.status << " " << reason_phrase(resp.status) << "\r\n"
        << "Content-Type: " << resp.content_type << "\r\n"
        << "Content-Length: " << resp.body.size() << "\r\n"
        << "Connection: close\r\n\r\n"
        << resp.body;
    std::string raw = out.str();
    send(client, raw.data(), static_cast<int>(raw.size()), 0);
    close_native_socket(client);
  }
}

void HttpServer::stop() {
  running_ = false;
  NativeSocket srv = static_cast<NativeSocket>(listen_socket_);
  listen_socket_ = static_cast<uintptr_t>(kInvalidSock);
  close_native_socket(srv);
  if (accept_thread_.joinable()) {
    accept_thread_.join();
  }
}

}  // namespace liate
