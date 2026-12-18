#include "liate/orchestrator.hpp"

#include <algorithm>
#include <array>
#include <cctype>
#include <cstdio>
#include <sstream>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#else
#include <signal.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

namespace liate {

namespace {

std::string normalize_code_lines(std::string_view code) {
  std::string out;
  std::istringstream iss{std::string(code)};
  std::string line;
  while (std::getline(iss, line)) {
    size_t a = 0;
    while (a < line.size() && std::isspace(static_cast<unsigned char>(line[a]))) ++a;
    size_t b = line.size();
    while (b > a && std::isspace(static_cast<unsigned char>(line[b - 1]))) --b;
    if (a == b || line[a] == '#') continue;
    if (!out.empty()) out.push_back('\n');
    out.append(line.substr(a, b - a));
  }
  return out;
}

std::string stable_hash_str(std::string_view input) {
  uint64_t h1 = 14695981039346656037ULL;
  uint64_t h2 = 1099511628211ULL;
  for (unsigned char c : input) {
    h1 ^= c;
    h1 *= 1099511628211ULL;
    h2 = (h2 * 1315423911ULL) ^ c;
  }
  char buf[33];
  std::snprintf(buf, sizeof(buf), "%016llx%016llx",
                static_cast<unsigned long long>(h1),
                static_cast<unsigned long long>(h2));
  return std::string(buf);
}

// Embedded Python worker running persistent stateful REPL cells with synchronous
// JSON-line RPC back to C++ Layer [T] ToolRegistry + doc() progressive disclosure.
constexpr const char* kPythonReplWorkerScript = R"PY(
import io, json, sys, traceback
from contextlib import redirect_stdout, redirect_stderr

_IN = sys.__stdin__
_OUT = sys.__stdout__

class _LiateReturnSignal(BaseException):
    def __init__(self, value):
        self.value = value

def _rpc_call(op, **payload):
    msg = {"op": op}
    msg.update(payload)
    _OUT.write("__LIATE_RPC__:" + json.dumps(msg) + "\n")
    _OUT.flush()
    line = _IN.readline()
    if not line:
        raise RuntimeError("Liate host pipe closed during tool call")
    resp = json.loads(line)
    if not resp.get("ok", False):
        raise RuntimeError(resp.get("error", "Tool call failed"))
    raw = resp.get("result", "")
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except Exception:
            return raw
    return raw

class _LiateToolProxy:
    def call_tool(self, name, args=None):
        return _rpc_call("tool_call", name=str(name), args=(args if isinstance(args, dict) else {}))

    def doc(self, target=""):
        return _rpc_call("doc", target=(target if isinstance(target, str) else getattr(target, "__name__", str(target))))

    def __getattr__(self, tool_name):
        def _invoke(_positional=None, **kwargs):
            payload = dict(_positional) if isinstance(_positional, dict) else kwargs
            return self.call_tool(tool_name, payload)
        _invoke.__name__ = tool_name
        return _invoke

_agent_proxy = _LiateToolProxy()

def return_result(value=None):
    raise _LiateReturnSignal(value)

def doc(target=""):
    if isinstance(target, str):
        return _agent_proxy.doc(target)
    if target is _agent_proxy:
        return _agent_proxy.doc("")
    return getattr(target, "__doc__", None) or repr(target)

_ns = {
    "__name__": "__liate_codeact__",
    "self": _agent_proxy,
    "agent": _agent_proxy,
    "tools": _agent_proxy,
    "doc": doc,
    "return_result": return_result,
}

while True:
    raw_line = _IN.readline()
    if not raw_line:
        break
    try:
        req = json.loads(raw_line)
    except Exception as exc:
        _OUT.write("__LIATE_DONE__:" + json.dumps({"ok": False, "error": f"Bad request JSON: {exc}"}) + "\n")
        _OUT.flush()
        continue

    if req.get("op") == "shutdown":
        break

    code = req.get("code", "")
    stdout_buf = io.StringIO()
    stderr_buf = io.StringIO()
    has_final = False
    result_json = ""
    ok = True
    err_msg = ""

    try:
        compiled = compile(code, "<liate_codeact>", "exec")
        with redirect_stdout(stdout_buf), redirect_stderr(stderr_buf):
            exec(compiled, _ns, _ns)
    except _LiateReturnSignal as sig:
        has_final = True
        try:
            result_json = json.dumps(sig.value)
        except Exception:
            result_json = json.dumps(str(sig.value))
    except Exception:
        ok = False
        err_msg = traceback.format_exc()

    done = {
        "ok": ok,
        "stdout": stdout_buf.getvalue(),
        "stderr": stderr_buf.getvalue(),
        "hasFinal": has_final,
        "resultJson": result_json,
        "error": err_msg,
    }
    _OUT.write("__LIATE_DONE__:" + json.dumps(done) + "\n")
    _OUT.flush()
)PY";

/**
 * Cross-platform RAII persistent Python REPL worker speaking __LIATE_RPC__ / __LIATE_DONE__ JSON lines.
 */
class PersistentPythonRepl {
 public:
  explicit PersistentPythonRepl(std::filesystem::path base_dir) : base_dir_(std::move(base_dir)) {}
  ~PersistentPythonRepl() { close(); }

  PersistentPythonRepl(const PersistentPythonRepl&) = delete;
  PersistentPythonRepl& operator=(const PersistentPythonRepl&) = delete;

  CodeExecutionOutcome execute(const CodeExecutionRequest& req) {
    if (!started_) {
      auto st = start();
      if (st) return CodeExecutionOutcome{.ok = false, .error_message = *st};
    }

    Json payload = Json::object();
    payload["op"] = Json("exec");
    payload["code"] = Json(req.code);
    if (!write_line(payload.dump())) {
      close();
      return CodeExecutionOutcome{.ok = false, .error_message = "Failed to send code cell to Python REPL worker"};
    }

    while (true) {
      std::string line;
      if (!read_line(line)) {
        close();
        return CodeExecutionOutcome{.ok = false, .error_message = "Python REPL worker terminated unexpectedly"};
      }
      if (line.rfind("__LIATE_RPC__:", 0) == 0) {
        auto rpc = Json::parse(line.substr(14));
        Json reply = Json::object();
        if (!rpc || !rpc->is_object()) {
          reply["ok"] = Json(false);
          reply["error"] = Json("Malformed RPC message from REPL");
        } else {
          std::string op = (*rpc)["op"].as_string_or("");
          if (op == "tool_call") {
            std::string tool_name = (*rpc)["name"].as_string_or("");
            if (!req.call_tool) {
              reply["ok"] = Json(false);
              reply["error"] = Json("No tool bridge attached");
            } else {
              auto res = req.call_tool(tool_name, (*rpc)["args"]);
              if (res) {
                reply["ok"] = Json(true);
                reply["result"] = Json(*res);
              } else {
                reply["ok"] = Json(false);
                reply["error"] = Json(res.error().message);
              }
            }
          } else if (op == "doc") {
            std::string target = (*rpc)["target"].as_string_or("");
            reply["ok"] = Json(true);
            reply["result"] = Json(req.doc_lookup ? req.doc_lookup(target) : std::string("No documentation available."));
          } else {
            reply["ok"] = Json(false);
            reply["error"] = Json("Unknown REPL RPC op: " + op);
          }
        }
        if (!write_line(reply.dump())) {
          close();
          return CodeExecutionOutcome{.ok = false, .error_message = "Failed to send tool RPC reply to Python REPL"};
        }
        continue;
      }

      if (line.rfind("__LIATE_DONE__:", 0) == 0) {
        auto done = Json::parse(line.substr(15));
        if (!done || !done->is_object()) {
          return CodeExecutionOutcome{.ok = false, .error_message = "Malformed DONE payload from Python REPL"};
        }
        CodeExecutionOutcome out;
        out.ok = (*done)["ok"].as_bool(false);
        out.stdout_text = (*done)["stdout"].as_string_or("");
        out.stderr_text = (*done)["stderr"].as_string_or("");
        out.has_final_result = (*done)["hasFinal"].as_bool(false);
        out.result_json = (*done)["resultJson"].as_string_or("");
        out.error_message = (*done)["error"].as_string_or("");
        return out;
      }
    }
  }

  void close() {
    if (!started_) return;
    (void)write_line(R"({"op":"shutdown"})");
#ifdef _WIN32
    if (stdin_wr_) { CloseHandle(stdin_wr_); stdin_wr_ = nullptr; }
    if (stdout_rd_) { CloseHandle(stdout_rd_); stdout_rd_ = nullptr; }
    if (proc_handle_) {
      if (WaitForSingleObject(proc_handle_, 1000) == WAIT_TIMEOUT) TerminateProcess(proc_handle_, 0);
      CloseHandle(proc_handle_);
      proc_handle_ = nullptr;
    }
    if (thread_handle_) { CloseHandle(thread_handle_); thread_handle_ = nullptr; }
#else
    if (stdin_fd_ >= 0) { ::close(stdin_fd_); stdin_fd_ = -1; }
    if (stdout_fd_ >= 0) { ::close(stdout_fd_); stdout_fd_ = -1; }
    if (pid_ > 0) {
      int status = 0;
      if (::waitpid(pid_, &status, WNOHANG) == 0) {
        ::kill(pid_, SIGTERM);
        ::waitpid(pid_, &status, 0);
      }
      pid_ = -1;
    }
#endif
    started_ = false;
    read_buf_.clear();
  }

 private:
  std::filesystem::path base_dir_;
  bool started_ = false;
  std::string read_buf_;
#ifdef _WIN32
  HANDLE stdin_wr_ = nullptr;
  HANDLE stdout_rd_ = nullptr;
  HANDLE proc_handle_ = nullptr;
  HANDLE thread_handle_ = nullptr;
#else
  int stdin_fd_ = -1;
  int stdout_fd_ = -1;
  pid_t pid_ = -1;
#endif

  std::optional<std::string> start() {
#ifdef _WIN32
    SECURITY_ATTRIBUTES sa{};
    sa.nLength = sizeof(sa);
    sa.bInheritHandle = TRUE;

    HANDLE child_stdout_rd = nullptr, child_stdout_wr = nullptr;
    HANDLE child_stdin_rd = nullptr, child_stdin_wr = nullptr;
    if (!CreatePipe(&child_stdout_rd, &child_stdout_wr, &sa, 0) ||
        !SetHandleInformation(child_stdout_rd, HANDLE_FLAG_INHERIT, 0)) {
      return "Failed to create stdout pipe for CodeAct Python REPL";
    }
    if (!CreatePipe(&child_stdin_rd, &child_stdin_wr, &sa, 0) ||
        !SetHandleInformation(child_stdin_wr, HANDLE_FLAG_INHERIT, 0)) {
      CloseHandle(child_stdout_rd);
      CloseHandle(child_stdout_wr);
      return "Failed to create stdin pipe for CodeAct Python REPL";
    }

    auto spawn_with = [&](const char* exe) -> bool {
      STARTUPINFOA si{};
      si.cb = sizeof(si);
      si.dwFlags = STARTF_USESTDHANDLES;
      si.hStdOutput = child_stdout_wr;
      si.hStdError = child_stdout_wr;
      si.hStdInput = child_stdin_rd;

      PROCESS_INFORMATION pi{};
      std::string escaped_arg = "\"import base64;exec(base64.b64decode('" + base64_encode(kPythonReplWorkerScript) +
                                "').decode())\"";
      std::string cmd = std::string(exe) + " -u -c " + escaped_arg;
      std::string cwd = base_dir_.empty() ? "" : base_dir_.string();
      BOOL ok = CreateProcessA(nullptr, cmd.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW, nullptr,
                               cwd.empty() ? nullptr : cwd.c_str(), &si, &pi);
      if (!ok) return false;
      proc_handle_ = pi.hProcess;
      thread_handle_ = pi.hThread;
      return true;
    };

    bool ok = spawn_with("python") || spawn_with("python3") || spawn_with("py -3");
    CloseHandle(child_stdout_wr);
    CloseHandle(child_stdin_rd);
    if (!ok) {
      CloseHandle(child_stdout_rd);
      CloseHandle(child_stdin_wr);
      return "Could not launch Python ('python'/'python3') for CodeAct REPL worker";
    }
    stdout_rd_ = child_stdout_rd;
    stdin_wr_ = child_stdin_wr;
    started_ = true;
    return std::nullopt;
#else
    int in_pipe[2]{-1, -1}, out_pipe[2]{-1, -1};
    if (::pipe(in_pipe) != 0 || ::pipe(out_pipe) != 0) {
      if (in_pipe[0] >= 0) { ::close(in_pipe[0]); ::close(in_pipe[1]); }
      return "Failed to create pipes for CodeAct Python REPL";
    }
    pid_t pid = ::fork();
    if (pid < 0) {
      ::close(in_pipe[0]); ::close(in_pipe[1]);
      ::close(out_pipe[0]); ::close(out_pipe[1]);
      return "fork() failed starting CodeAct Python REPL";
    }
    if (pid == 0) {
      ::dup2(in_pipe[0], STDIN_FILENO);
      ::dup2(out_pipe[1], STDOUT_FILENO);
      ::dup2(out_pipe[1], STDERR_FILENO);
      ::close(in_pipe[0]); ::close(in_pipe[1]);
      ::close(out_pipe[0]); ::close(out_pipe[1]);
      if (!base_dir_.empty()) (void)::chdir(base_dir_.c_str());
      ::execlp("python3", "python3", "-u", "-c", kPythonReplWorkerScript, nullptr);
      ::execlp("python", "python", "-u", "-c", kPythonReplWorkerScript, nullptr);
      ::_exit(127);
    }
    ::close(in_pipe[0]);
    ::close(out_pipe[1]);
    stdin_fd_ = in_pipe[1];
    stdout_fd_ = out_pipe[0];
    pid_ = pid;
    started_ = true;
    return std::nullopt;
#endif
  }

  bool write_line(const std::string& line) {
    std::string data = line + "\n";
#ifdef _WIN32
    size_t sent = 0;
    while (sent < data.size()) {
      DWORD written = 0;
      if (!WriteFile(stdin_wr_, data.data() + sent, static_cast<DWORD>(data.size() - sent), &written, nullptr) ||
          written == 0) {
        return false;
      }
      sent += written;
    }
    return true;
#else
    size_t sent = 0;
    while (sent < data.size()) {
      ssize_t n = ::write(stdin_fd_, data.data() + sent, data.size() - sent);
      if (n <= 0) return false;
      sent += static_cast<size_t>(n);
    }
    return true;
#endif
  }

  bool read_line(std::string& out_line) {
    while (true) {
      size_t nl = read_buf_.find('\n');
      if (nl != std::string::npos) {
        out_line = read_buf_.substr(0, nl);
        if (!out_line.empty() && out_line.back() == '\r') out_line.pop_back();
        read_buf_.erase(0, nl + 1);
        return true;
      }
      std::array<char, 4096> chunk{};
#ifdef _WIN32
      DWORD got = 0;
      if (!ReadFile(stdout_rd_, chunk.data(), static_cast<DWORD>(chunk.size()), &got, nullptr) || got == 0) {
        return false;
      }
      read_buf_.append(chunk.data(), got);
#else
      ssize_t got = ::read(stdout_fd_, chunk.data(), chunk.size());
      if (got <= 0) return false;
      read_buf_.append(chunk.data(), static_cast<size_t>(got));
#endif
    }
  }

  static std::string base64_encode(std::string_view input) {
    static constexpr char kTbl[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve(((input.size() + 2) / 3) * 4);
    size_t i = 0;
    while (i < input.size()) {
      uint32_t a = static_cast<unsigned char>(input[i++]);
      bool has_b = i < input.size();
      uint32_t b = has_b ? static_cast<unsigned char>(input[i++]) : 0;
      bool has_c = i < input.size();
      uint32_t c = has_c ? static_cast<unsigned char>(input[i++]) : 0;
      uint32_t triple = (a << 16) | (b << 8) | c;
      out.push_back(kTbl[(triple >> 18) & 0x3F]);
      out.push_back(kTbl[(triple >> 12) & 0x3F]);
      out.push_back(has_b ? kTbl[(triple >> 6) & 0x3F] : '=');
      out.push_back(has_c ? kTbl[triple & 0x3F] : '=');
    }
    return out;
  }
};

}  // namespace

std::vector<std::string> CodeActValidator::validate(std::string_view code,
                                                    const CodeActConfig& config,
                                                    const SandboxConfig& sandbox) {
  std::vector<std::string> errors;
  bool has_non_ws = false;
  for (char c : code) {
    if (!std::isspace(static_cast<unsigned char>(c))) {
      has_non_ws = true;
      break;
    }
  }
  if (!has_non_ws) {
    errors.push_back("Generated code cannot be empty.");
    return errors;
  }
  for (const auto& pat : config.blocked_patterns) {
    if (!pat.empty() && code.find(pat) != std::string_view::npos) {
      errors.push_back("Blocked construct '" + pat + "' is disallowed by Layer [E] CodeAct policy.");
    }
  }
  if (sandbox.deny_fs &&
      (code.find("open(") != std::string_view::npos || code.find("pathlib") != std::string_view::npos)) {
    errors.push_back("Direct filesystem access ('open()' / 'pathlib') blocked because Layer [E] deny_fs=true.");
  }
  return errors;
}

std::string CodeActLoopGuard::fingerprint(std::string_view action, const Json& arguments) {
  std::string norm;
  if (arguments.is_object() && arguments.contains("code") && arguments["code"].is_string()) {
    norm = normalize_code_lines(arguments["code"].as_string());
  } else {
    norm = arguments.dump();
  }
  return stable_hash_str(std::string(action) + "\0" + norm);
}

CodeActLoopGuard::CheckResult CodeActLoopGuard::before(const std::string& action_fp) {
  auto is_recent = [&](size_t idx) { return call_index_ >= idx && (call_index_ - idx) <= window_; };

  if (auto it = warned_failing_.find(action_fp); it != warned_failing_.end() && is_recent(it->second)) {
    return {Verdict::Stop,
            "CodeAct LoopGuard: identical failing action repeated after warning. Stopping generation."};
  }

  size_t consecutive_failures = 0;
  for (auto it = history_.rbegin(); it != history_.rend(); ++it) {
    if (it->action_fp != action_fp) break;
    if (it->failed) ++consecutive_failures;
    else break;
  }
  if (consecutive_failures >= 2) {
    warned_failing_[action_fp] = call_index_;
    return {Verdict::Nudge,
            "LoopGuard warning: this exact code failed twice in a row. Change your approach instead of repeating it."};
  }

  if (!history_.empty() && history_.back().action_fp == action_fp && !history_.back().failed) {
    const std::string& last_outcome = history_.back().outcome_fp;
    size_t repeat_count = 0;
    for (auto it = history_.rbegin(); it != history_.rend(); ++it) {
      if (it->action_fp == action_fp && it->outcome_fp == last_outcome) ++repeat_count;
      else break;
    }
    if (repeat_count >= 2) {
      auto key = std::make_pair(action_fp, last_outcome);
      if (auto wit = warned_repeats_.find(key); wit != warned_repeats_.end() && is_recent(wit->second)) {
        return {Verdict::Stop,
                "CodeAct LoopGuard: identical succeeding action repeated without progress. Stopping generation."};
      }
      warned_repeats_[key] = call_index_;
      return {Verdict::Nudge,
              "LoopGuard warning: this exact code already ran with the same output. Call `return_result` or advance."};
    }
  }

  return {Verdict::Allow, ""};
}

void CodeActLoopGuard::record(std::string action_fp, std::string outcome_fp, bool failed) {
  ++call_index_;
  history_.push_back(Entry{
      .action_fp = std::move(action_fp),
      .outcome_fp = std::move(outcome_fp),
      .failed = failed,
  });
  if (history_.size() > window_) {
    history_.erase(history_.begin());
  }
}

CodeExecutorFn CodeActRuntime::create_python_executor(const std::filesystem::path& base_dir) {
  auto repl = std::make_shared<PersistentPythonRepl>(base_dir);
  return [repl](const CodeExecutionRequest& req) { return repl->execute(req); };
}

CodeExecutorFn CodeActRuntime::create_executor(std::string_view runtime, const std::filesystem::path& base_dir) {
  std::string lower(runtime);
  std::transform(lower.begin(), lower.end(), lower.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  if (lower == "embedded" || lower == "vm" || lower == "cpp") {
    return create_embedded_executor();
  }
  if (lower == "python" || lower == "py") {
    return create_python_executor(base_dir);
  }

  // "auto": prefer Python REPL when installed, seamlessly fall back to zero-dep Embedded C++23 VM
  struct AutoState {
    std::filesystem::path base_dir;
    CodeExecutorFn py;
    CodeExecutorFn vm;
    bool use_vm = false;
  };
  auto st = std::make_shared<AutoState>();
  st->base_dir = base_dir;
  return [st](const CodeExecutionRequest& req) -> CodeExecutionOutcome {
    if (req.language == "embedded" || req.language == "vm") {
      if (!st->vm) st->vm = create_embedded_executor();
      return st->vm(req);
    }
    if (!st->use_vm) {
      if (!st->py) st->py = create_python_executor(st->base_dir);
      auto out = st->py(req);
      if (out.ok || out.error_message.find("Could not launch Python") == std::string::npos) {
        return out;
      }
      st->use_vm = true;
    }
    if (!st->vm) st->vm = create_embedded_executor();
    return st->vm(req);
  };
}

std::string CodeActRuntime::build_tool_doc(const ToolRegistry& tools, std::string_view target) {
  std::ostringstream oss;
  const auto defs = tools.tools();
  if (target.empty()) {
    oss << "Available Liate Layer [T] methods on `self` / `tools`:\n";
    for (const auto& def : defs) {
      oss << "- self." << def.name << "(**args) / self.call_tool(\"" << def.name << "\", args): " << def.description << "\n";
    }
    if (defs.empty()) {
      oss << "(no external tools registered; use standard Python & return_result(val))\n";
    }
    oss << "Helpers: `doc(name)` for parameter schema, `return_result(value)` to finish immediately.";
    return oss.str();
  }
  if (auto def = tools.find(target)) {
    oss << "Tool `" << def->name << "`\nDescription: " << def->description
        << "\nParameters JSON Schema: " << def->parameters.dump(2);
    return oss.str();
  }
  return "Unknown tool '" + std::string(target) + "'. Call doc() to list available tools.";
}

Json CodeActRuntime::openai_tools() {
  Json tools = Json::array();

  {
    Json params = Json::object();
    params["type"] = Json("object");
    Json props = Json::object();
    Json code_prop = Json::object();
    code_prop["type"] = Json("string");
    code_prop["description"] =
        Json("Python code cell to run in persistent REPL. Variables persist across cells. "
             "Call tools via self.<tool_name>(...) or self.call_tool(name, args), inspect schemas with doc(), "
             "and call return_result(value) when done.");
    props["code"] = std::move(code_prop);

    Json lang_prop = Json::object();
    lang_prop["type"] = Json("string");
    lang_prop["description"] = Json("Target language (default: python).");
    props["language"] = std::move(lang_prop);

    params["properties"] = std::move(props);
    Json req = Json::array();
    req.push_back(Json("code"));
    params["required"] = std::move(req);

    Json fn = Json::object();
    fn["name"] = Json("execute_code");
    fn["description"] =
        Json("Execute Python code in the persistent CodeAct REPL with access to `self` tools, `doc()`, and `return_result()`.");
    fn["parameters"] = std::move(params);

    Json wrapper = Json::object();
    wrapper["type"] = Json("function");
    wrapper["function"] = std::move(fn);
    tools.push_back(std::move(wrapper));
  }

  {
    Json params = Json::object();
    params["type"] = Json("object");
    Json props = Json::object();
    Json res_prop = Json::object();
    res_prop["description"] = Json("Final answer value or structured JSON payload.");
    props["result"] = std::move(res_prop);
    params["properties"] = std::move(props);
    Json req = Json::array();
    req.push_back(Json("result"));
    params["required"] = std::move(req);

    Json fn = Json::object();
    fn["name"] = Json("return_result");
    fn["description"] = Json("Finish the CodeAct loop and return the final result directly.");
    fn["parameters"] = std::move(params);

    Json wrapper = Json::object();
    wrapper["type"] = Json("function");
    wrapper["function"] = std::move(fn);
    tools.push_back(std::move(wrapper));
  }

  return tools;
}

}  // namespace liate
