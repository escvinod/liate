#include "liate/tools.hpp"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cmath>
#include <ctime>
#include <fstream>
#include <iomanip>
#include <sstream>

namespace liate {

namespace fs = std::filesystem;

namespace {

std::string to_lower_copy(std::string_view s) {
  std::string out(s);
  std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return out;
}

std::string trim_copy(std::string_view s) {
  size_t a = 0;
  while (a < s.size() && std::isspace(static_cast<unsigned char>(s[a]))) ++a;
  size_t b = s.size();
  while (b > a && std::isspace(static_cast<unsigned char>(s[b - 1]))) --b;
  return std::string(s.substr(a, b - a));
}

bool is_skip_dir(std::string_view name) {
  return name == "node_modules" || name == ".git" || name == "dist" || name == "__pycache__" || name == ".venv" ||
         name == "target" || name == "build";
}

class MathParser {
 public:
  explicit MathParser(std::vector<std::string> tokens) : tokens_(std::move(tokens)) {}

  std::expected<double, ToolError> parse() {
    auto val = parse_expr();
    if (!val) return val;
    if (pos_ != tokens_.size()) {
      return std::unexpected(ToolError{"Unexpected trailing token '" + tokens_[pos_] + "' in math expression"});
    }
    return *val;
  }

 private:
  std::vector<std::string> tokens_;
  size_t pos_ = 0;

  std::string_view peek() const { return pos_ < tokens_.size() ? std::string_view(tokens_[pos_]) : std::string_view(); }
  std::string consume() { return pos_ < tokens_.size() ? tokens_[pos_++] : std::string(); }

  std::expected<double, ToolError> parse_expr() {
    auto left = parse_term();
    if (!left) return left;
    double acc = *left;
    while (peek() == "+" || peek() == "-") {
      std::string op = consume();
      auto right = parse_term();
      if (!right) return right;
      acc = (op == "+") ? (acc + *right) : (acc - *right);
    }
    return acc;
  }

  std::expected<double, ToolError> parse_term() {
    auto left = parse_power();
    if (!left) return left;
    double acc = *left;
    while (peek() == "*" || peek() == "/" || peek() == "%") {
      std::string op = consume();
      auto right = parse_power();
      if (!right) return right;
      if (op == "*") acc *= *right;
      else if (op == "/") {
        if (*right == 0.0) return std::unexpected(ToolError{"Division by zero in math expression"});
        acc /= *right;
      } else {
        if (*right == 0.0) return std::unexpected(ToolError{"Modulo by zero in math expression"});
        acc = std::fmod(acc, *right);
      }
    }
    return acc;
  }

  std::expected<double, ToolError> parse_power() {
    auto base = parse_factor();
    if (!base) return base;
    if (peek() == "^") {
      consume();
      auto exp = parse_power();
      if (!exp) return exp;
      return std::pow(*base, *exp);
    }
    return *base;
  }

  std::expected<double, ToolError> parse_factor() {
    std::string_view t = peek();
    if (t.empty()) return std::unexpected(ToolError{"Unexpected end of math expression"});
    if (t == "-") {
      consume();
      auto inner = parse_factor();
      if (!inner) return inner;
      return -(*inner);
    }
    if (t == "+") {
      consume();
      return parse_factor();
    }
    if (t == "(") {
      consume();
      auto val = parse_expr();
      if (!val) return val;
      if (consume() != ")") return std::unexpected(ToolError{"Unmatched parenthesis in math expression"});
      return val;
    }
    std::string tok = consume();
    char* end = nullptr;
    double num = std::strtod(tok.c_str(), &end);
    if (end != tok.c_str() + tok.size() || !std::isfinite(num)) {
      return std::unexpected(ToolError{"Unexpected token in math expression: '" + tok + "'"});
    }
    return num;
  }
};

std::expected<fs::path, ToolError> resolve_confined_path(std::string_view input, const fs::path& root_dir) {
  std::error_code ec;
  fs::path canon_root = fs::weakly_canonical(root_dir, ec);
  if (ec) canon_root = root_dir.lexically_normal();

  fs::path raw(input);
  fs::path candidate = raw.is_absolute() ? raw : (canon_root / raw);
  fs::path canon_target = fs::weakly_canonical(candidate, ec);
  if (ec) canon_target = candidate.lexically_normal();

  std::string root_str = canon_root.lexically_normal().generic_string();
  std::string targ_str = canon_target.lexically_normal().generic_string();
#ifdef _WIN32
  std::string root_cmp = to_lower_copy(root_str);
  std::string targ_cmp = to_lower_copy(targ_str);
#else
  const std::string& root_cmp = root_str;
  const std::string& targ_cmp = targ_str;
#endif

  if (targ_cmp != root_cmp && !targ_cmp.starts_with(root_cmp + "/")) {
    return std::unexpected(ToolError{"Layer [E] Sandbox Violation: Path '" + std::string(input) +
                                     "' escapes workspace root."});
  }
  return canon_target;
}

std::string relative_posix(const fs::path& root, const fs::path& target) {
  std::error_code ec;
  fs::path rel = fs::relative(target, root, ec);
  if (ec || rel.empty()) return ".";
  std::string out = rel.generic_string();
  return out.empty() ? "." : out;
}

}  // namespace

Json ToolDefinition::to_openai_tool() const {
  Json fn = Json::object();
  fn["name"] = Json(name);
  fn["description"] = Json(description);
  fn["parameters"] = parameters.is_object() ? parameters : Json::object();

  Json wrapper = Json::object();
  wrapper["type"] = Json("function");
  wrapper["function"] = std::move(fn);
  return wrapper;
}

std::expected<double, ToolError> BuiltinTools::evaluate_math(std::string_view expression) {
  std::vector<std::string> tokens;
  size_t i = 0;
  while (i < expression.size()) {
    unsigned char c = static_cast<unsigned char>(expression[i]);
    if (std::isspace(c)) {
      ++i;
      continue;
    }
    if (std::isdigit(c) || c == '.') {
      size_t start = i;
      bool seen_dot = (c == '.');
      ++i;
      while (i < expression.size()) {
        unsigned char d = static_cast<unsigned char>(expression[i]);
        if (std::isdigit(d)) {
          ++i;
        } else if (d == '.' && !seen_dot) {
          seen_dot = true;
          ++i;
        } else {
          break;
        }
      }
      tokens.emplace_back(expression.substr(start, i - start));
      continue;
    }
    if (std::string_view("+-*/%^()").find(static_cast<char>(c)) != std::string_view::npos) {
      tokens.emplace_back(1, static_cast<char>(c));
      ++i;
      continue;
    }
    return std::unexpected(ToolError{"Invalid character in math expression: '" + std::string(1, static_cast<char>(c)) + "'"});
  }
  if (tokens.empty()) {
    return std::unexpected(ToolError{"Empty math expression"});
  }
  MathParser parser(std::move(tokens));
  return parser.parse();
}

ToolDefinition BuiltinTools::math() {
  Json props = Json::object();
  Json expr_prop = Json::object();
  expr_prop["type"] = Json("string");
  expr_prop["description"] = Json("Arithmetic expression, e.g. '(250000 * 0.15) + 4000'");
  props["expression"] = std::move(expr_prop);

  Json schema = Json::object();
  schema["type"] = Json("object");
  schema["properties"] = std::move(props);
  Json req = Json::array();
  req.push_back(Json("expression"));
  schema["required"] = std::move(req);

  return ToolDefinition{
      .name = "math",
      .description = "Safely evaluate arithmetic expressions (+, -, *, /, %, ^, parentheses).",
      .parameters = std::move(schema),
      .execute = [](const Json& args, const ToolContext&) -> std::expected<std::string, ToolError> {
        std::string expr = args["expression"].as_string_or("");
        auto val = BuiltinTools::evaluate_math(expr);
        if (!val) return std::unexpected(val.error());
        Json out = Json::object();
        out["expression"] = Json(expr);
        out["result"] = Json(*val);
        return out.dump();
      },
  };
}

ToolDefinition BuiltinTools::datetime() {
  Json props = Json::object();
  Json tz_prop = Json::object();
  tz_prop["type"] = Json("string");
  tz_prop["description"] = Json("Optional timezone hint ('UTC', 'Asia/Kolkata', or 'local')");
  props["timeZone"] = std::move(tz_prop);

  Json schema = Json::object();
  schema["type"] = Json("object");
  schema["properties"] = std::move(props);

  return ToolDefinition{
      .name = "datetime",
      .description = "Get the current date, time, ISO timestamp, and timezone.",
      .parameters = std::move(schema),
      .execute = [](const Json& args, const ToolContext&) -> std::expected<std::string, ToolError> {
        using namespace std::chrono;
        auto now = system_clock::now();
        auto ms = duration_cast<milliseconds>(now.time_since_epoch()) % 1000;
        std::time_t raw_t = system_clock::to_time_t(now);

        std::string req_tz = args["timeZone"].as_string_or("UTC");
        std::tm tm_utc{};
#ifdef _WIN32
        gmtime_s(&tm_utc, &raw_t);
#else
        gmtime_r(&raw_t, &tm_utc);
#endif
        char iso_buf[32];
        std::strftime(iso_buf, sizeof(iso_buf), "%Y-%m-%dT%H:%M:%S", &tm_utc);
        std::ostringstream iso_ss;
        iso_ss << iso_buf << '.' << std::setw(3) << std::setfill('0') << ms.count() << 'Z';

        std::time_t disp_t = raw_t;
        std::string tz_label = req_tz;
        if (to_lower_copy(req_tz) == "asia/kolkata" || to_lower_copy(req_tz) == "ist") {
          disp_t += 19800;  // +05:30
          tz_label = "Asia/Kolkata";
        }
        std::tm disp_tm{};
#ifdef _WIN32
        gmtime_s(&disp_tm, &disp_t);
#else
        gmtime_r(&disp_t, &disp_tm);
#endif
        char fmt_buf[64];
        std::strftime(fmt_buf, sizeof(fmt_buf), "%A, %B %d, %Y %H:%M:%S", &disp_tm);

        Json out = Json::object();
        out["iso"] = Json(iso_ss.str());
        out["timeZone"] = Json(tz_label);
        out["formatted"] = Json(std::string(fmt_buf) + " " + tz_label);
        return out.dump();
      },
  };
}

ToolDefinition BuiltinTools::fs() {
  Json props = Json::object();
  auto add_prop = [&](std::string key, std::string type, std::string desc) {
    Json p = Json::object();
    p["type"] = Json(std::move(type));
    p["description"] = Json(std::move(desc));
    props[std::move(key)] = std::move(p);
  };
  add_prop("action", "string", "Filesystem action: list, read, stat, search, write, mkdir.");
  add_prop("path", "string", "Workspace-relative file or directory path.");
  add_prop("content", "string", "UTF-8 file contents for 'write'.");
  add_prop("query", "string", "Case-insensitive substring query for 'search'.");
  add_prop("recursive", "boolean", "Whether 'list' recurses into subdirectories.");
  add_prop("startLine", "number", "1-based start line for 'read'.");
  add_prop("endLine", "number", "1-based inclusive end line for 'read'.");
  add_prop("maxEntries", "number", "Maximum entries/matches returned.");
  add_prop("maxChars", "number", "Maximum character output for 'read'.");

  Json schema = Json::object();
  schema["type"] = Json("object");
  schema["properties"] = std::move(props);
  Json req = Json::array();
  req.push_back(Json("action"));
  schema["required"] = std::move(req);

  return ToolDefinition{
      .name = "fs",
      .description = "Sandboxed workspace filesystem tool (list, read, stat, search, write, mkdir).",
      .parameters = std::move(schema),
      .execute = [](const Json& args, const ToolContext& ctx) -> std::expected<std::string, ToolError> {
        std::string action = to_lower_copy(trim_copy(args["action"].as_string_or("")));
        std::string target_input = trim_copy(args["path"].as_string_or("."));
        if (target_input.empty()) target_input = ".";

        auto mode = (action == "write" || action == "mkdir") ? SandboxGuard::AccessMode::Write
                                                            : SandboxGuard::AccessMode::Read;
        fs::path root_dir = ctx.base_dir.empty() ? fs::current_path() : ctx.base_dir;
        auto confined = resolve_confined_path(target_input, root_dir);
        if (!confined) return std::unexpected(confined.error());
        const fs::path& target_abs = *confined;

        auto allowed = SandboxGuard::assert_path_allowed(target_abs.string(), mode, ctx.sandbox);
        if (!allowed) return std::unexpected(ToolError{allowed.error().message, 403});

        std::error_code ec;
        if (action == "stat") {
          Json out = Json::object();
          if (!fs::exists(target_abs, ec)) {
            out["exists"] = Json(false);
            out["path"] = Json(target_input);
            return out.dump();
          }
          out["exists"] = Json(true);
          out["path"] = Json(relative_posix(root_dir, target_abs));
          out["kind"] = Json(fs::is_directory(target_abs, ec) ? "dir" : "file");
          if (!fs::is_directory(target_abs, ec)) {
            out["sizeBytes"] = Json(static_cast<int64_t>(fs::file_size(target_abs, ec)));
          }
          return out.dump();
        }

        if (action == "list") {
          Json entries = Json::array();
          if (!fs::exists(target_abs, ec)) {
            Json out = Json::object();
            out["exists"] = Json(false);
            out["path"] = Json(target_input);
            out["entries"] = std::move(entries);
            return out.dump();
          }
          size_t limit = static_cast<size_t>(std::clamp<int64_t>(args["maxEntries"].as_int(80), 1, 250));
          bool recursive = args["recursive"].as_bool(false);

          auto push_entry = [&](const fs::directory_entry& d) {
            Json item = Json::object();
            item["path"] = Json(relative_posix(root_dir, d.path()));
            item["kind"] = Json(d.is_directory(ec) ? "dir" : "file");
            entries.push_back(std::move(item));
          };

          if (recursive) {
            for (fs::recursive_directory_iterator it(target_abs, ec), end; it != end && !ec; it.increment(ec)) {
              if (entries.as_array().size() >= limit) break;
              if (is_skip_dir(it->path().filename().string())) {
                it.disable_recursion_pending();
                continue;
              }
              push_entry(*it);
            }
          } else {
            for (fs::directory_iterator it(target_abs, ec), end; it != end && !ec; it.increment(ec)) {
              if (entries.as_array().size() >= limit) break;
              if (is_skip_dir(it->path().filename().string())) continue;
              push_entry(*it);
            }
          }
          Json out = Json::object();
          out["path"] = Json(relative_posix(root_dir, target_abs));
          out["count"] = Json(static_cast<int64_t>(entries.as_array().size()));
          out["entries"] = std::move(entries);
          return out.dump();
        }

        if (action == "read") {
          if (!fs::exists(target_abs, ec)) {
            return std::unexpected(ToolError{"File not found: '" + target_input + "'"});
          }
          if (fs::is_directory(target_abs, ec)) {
            return std::unexpected(ToolError{"Path '" + target_input + "' is a directory; use action 'list'."});
          }
          std::ifstream ifs(target_abs, std::ios::binary);
          if (!ifs) return std::unexpected(ToolError{"Failed to read file: '" + target_input + "'"});
          std::vector<std::string> lines;
          std::string line;
          while (std::getline(ifs, line)) {
            if (!line.empty() && line.back() == '\r') line.pop_back();
            lines.push_back(std::move(line));
          }
          size_t start = static_cast<size_t>(std::max<int64_t>(1, args["startLine"].as_int(1)));
          size_t end = args.contains("endLine")
                           ? static_cast<size_t>(std::min<int64_t>(lines.size(), args["endLine"].as_int(lines.size())))
                           : lines.size();
          size_t max_chars = static_cast<size_t>(std::clamp<int64_t>(args["maxChars"].as_int(32768), 128, 262144));

          std::string sliced;
          for (size_t idx = start; idx <= end && idx <= lines.size(); ++idx) {
            if (!sliced.empty()) sliced.push_back('\n');
            sliced += lines[idx - 1];
          }
          bool truncated = false;
          if (sliced.size() > max_chars) {
            sliced.resize(max_chars);
            truncated = true;
          }

          Json out = Json::object();
          out["path"] = Json(relative_posix(root_dir, target_abs));
          out["totalLines"] = Json(static_cast<int64_t>(lines.size()));
          out["startLine"] = Json(static_cast<int64_t>(start));
          out["endLine"] = Json(static_cast<int64_t>(end));
          out["truncated"] = Json(truncated);
          out["content"] = Json(std::move(sliced));
          return out.dump();
        }

        if (action == "search") {
          std::string query = to_lower_copy(trim_copy(args["query"].as_string_or("")));
          if (query.empty()) {
            return std::unexpected(ToolError{"Search requires non-empty 'query' parameter."});
          }
          size_t max_matches = static_cast<size_t>(std::clamp<int64_t>(args["maxEntries"].as_int(40), 1, 200));
          Json matches = Json::array();

          auto scan_file = [&](const fs::path& file_p) {
            if (matches.as_array().size() >= max_matches) return;
            if (!SandboxGuard::assert_path_allowed(file_p.string(), SandboxGuard::AccessMode::Read, ctx.sandbox)) {
              return;
            }
            if (fs::file_size(file_p, ec) > 512 * 1024) return;
            std::ifstream ifs(file_p, std::ios::binary);
            if (!ifs) return;
            std::string l;
            size_t line_no = 0;
            while (std::getline(ifs, l) && matches.as_array().size() < max_matches) {
              ++line_no;
              if (l.find('\0') != std::string::npos) return;
              if (to_lower_copy(l).find(query) != std::string::npos) {
                Json m = Json::object();
                m["path"] = Json(relative_posix(root_dir, file_p));
                m["line"] = Json(static_cast<int64_t>(line_no));
                m["snippet"] = Json(trim_copy(l).substr(0, 200));
                matches.push_back(std::move(m));
              }
            }
          };

          if (fs::is_directory(target_abs, ec)) {
            for (fs::recursive_directory_iterator it(target_abs, ec), end; it != end && !ec; it.increment(ec)) {
              if (matches.as_array().size() >= max_matches) break;
              if (is_skip_dir(it->path().filename().string())) {
                it.disable_recursion_pending();
                continue;
              }
              if (it->is_regular_file(ec)) scan_file(it->path());
            }
          } else if (fs::exists(target_abs, ec)) {
            scan_file(target_abs);
          }

          Json out = Json::object();
          out["query"] = Json(args["query"].as_string_or(""));
          out["count"] = Json(static_cast<int64_t>(matches.as_array().size()));
          out["matches"] = std::move(matches);
          return out.dump();
        }

        if (action == "mkdir") {
          fs::create_directories(target_abs, ec);
          if (ec) return std::unexpected(ToolError{"mkdir failed: " + ec.message()});
          Json out = Json::object();
          out["ok"] = Json(true);
          out["action"] = Json("mkdir");
          out["path"] = Json(relative_posix(root_dir, target_abs));
          return out.dump();
        }

        if (action == "write") {
          if (!args["content"].is_string()) {
            return std::unexpected(ToolError{"Action 'write' requires string 'content'."});
          }
          const std::string& content = args["content"].as_string();
          auto wr = LiateFs::atomic_write_text(target_abs, content);
          if (!wr) return std::unexpected(ToolError{wr.error().message});
          Json out = Json::object();
          out["ok"] = Json(true);
          out["action"] = Json("write");
          out["path"] = Json(relative_posix(root_dir, target_abs));
          out["bytesWritten"] = Json(static_cast<int64_t>(content.size()));
          return out.dump();
        }

        return std::unexpected(
            ToolError{"Unsupported fs action '" + action + "'. Use: list, read, stat, search, write, mkdir."});
      },
  };
}

std::vector<ToolDefinition> BuiltinTools::all() {
  return {math(), datetime(), fs()};
}

std::expected<std::vector<ToolDefinition>, ToolError> BuiltinTools::resolve(std::string_view name) {
  std::string lower = to_lower_copy(trim_copy(name));
  if (lower.starts_with("builtin:")) lower = lower.substr(8);
  if (lower == "*" || lower == "all") return all();
  if (lower == "math") return std::vector<ToolDefinition>{math()};
  if (lower == "datetime") return std::vector<ToolDefinition>{datetime()};
  if (lower == "fs") return std::vector<ToolDefinition>{fs()};
  return std::unexpected(ToolError{"Unknown builtin tool: '" + std::string(name) + "'"});
}

}  // namespace liate
