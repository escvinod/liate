#include "liate/json.hpp"

#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstdlib>

namespace liate {

namespace {

const Json& null_singleton() {
  static const Json kNull;
  return kNull;
}

const std::string& empty_string_singleton() {
  static const std::string kEmpty;
  return kEmpty;
}

const Json::Array& empty_array_singleton() {
  static const Json::Array kEmpty;
  return kEmpty;
}

const Json::Object& empty_object_singleton() {
  static const Json::Object kEmpty;
  return kEmpty;
}

void append_utf8(std::string& out, uint32_t cp) {
  if (cp <= 0x7F) {
    out.push_back(static_cast<char>(cp));
  } else if (cp <= 0x7FF) {
    out.push_back(static_cast<char>(0xC0 | ((cp >> 6) & 0x1F)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  } else if (cp <= 0xFFFF) {
    out.push_back(static_cast<char>(0xE0 | ((cp >> 12) & 0x0F)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  } else {
    out.push_back(static_cast<char>(0xF0 | ((cp >> 18) & 0x07)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  }
}

class Parser {
 public:
  explicit Parser(std::string_view src) : src_(src) {}

  std::expected<Json, JsonError> parse_root() {
    skip_ws();
    auto val = parse_value();
    if (!val) return std::unexpected(val.error());
    skip_ws();
    if (pos_ != src_.size()) {
      return std::unexpected(JsonError{"Unexpected trailing characters in JSON at offset " + std::to_string(pos_)});
    }
    return val;
  }

 private:
  std::string_view src_;
  size_t pos_ = 0;

  void skip_ws() {
    while (pos_ < src_.size() && (src_[pos_] == ' ' || src_[pos_] == '\t' || src_[pos_] == '\r' || src_[pos_] == '\n')) {
      ++pos_;
    }
  }

  std::expected<Json, JsonError> parse_value() {
    skip_ws();
    if (pos_ >= src_.size()) {
      return std::unexpected(JsonError{"Unexpected end of JSON input"});
    }
    char ch = src_[pos_];
    if (ch == '{') return parse_object();
    if (ch == '[') return parse_array();
    if (ch == '"') {
      auto s = parse_string();
      if (!s) return std::unexpected(s.error());
      return Json(std::move(*s));
    }
    if (ch == 't') return parse_literal("true", Json(true));
    if (ch == 'f') return parse_literal("false", Json(false));
    if (ch == 'n') return parse_literal("null", Json(nullptr));
    if (ch == '-' || std::isdigit(static_cast<unsigned char>(ch))) return parse_number();
    return std::unexpected(JsonError{std::string("Unexpected token in JSON: ") + ch});
  }

  std::expected<Json, JsonError> parse_literal(std::string_view lit, Json result) {
    if (src_.substr(pos_, lit.size()) != lit) {
      return std::unexpected(JsonError{"Invalid JSON literal"});
    }
    pos_ += lit.size();
    return result;
  }

  std::expected<uint32_t, JsonError> parse_hex4() {
    if (pos_ + 4 > src_.size()) return std::unexpected(JsonError{"Truncated unicode escape"});
    uint32_t val = 0;
    for (int i = 0; i < 4; ++i) {
      char c = src_[pos_++];
      val <<= 4;
      if (c >= '0' && c <= '9') val |= static_cast<uint32_t>(c - '0');
      else if (c >= 'a' && c <= 'f') val |= static_cast<uint32_t>(c - 'a' + 10);
      else if (c >= 'A' && c <= 'F') val |= static_cast<uint32_t>(c - 'A' + 10);
      else return std::unexpected(JsonError{"Invalid hex digit in unicode escape"});
    }
    return val;
  }

  std::expected<std::string, JsonError> parse_string() {
    if (src_[pos_] != '"') return std::unexpected(JsonError{"Expected '\"'"});
    ++pos_;
    std::string out;
    while (pos_ < src_.size()) {
      char c = src_[pos_++];
      if (c == '"') return out;
      if (c == '\\') {
        if (pos_ >= src_.size()) return std::unexpected(JsonError{"Truncated escape sequence"});
        char esc = src_[pos_++];
        switch (esc) {
          case '"': out.push_back('"'); break;
          case '\\': out.push_back('\\'); break;
          case '/': out.push_back('/'); break;
          case 'b': out.push_back('\b'); break;
          case 'f': out.push_back('\f'); break;
          case 'n': out.push_back('\n'); break;
          case 'r': out.push_back('\r'); break;
          case 't': out.push_back('\t'); break;
          case 'u': {
            auto h1 = parse_hex4();
            if (!h1) return std::unexpected(h1.error());
            uint32_t cp = *h1;
            if (cp >= 0xD800 && cp <= 0xDBFF && pos_ + 2 <= src_.size() && src_[pos_] == '\\' && src_[pos_ + 1] == 'u') {
              pos_ += 2;
              auto h2 = parse_hex4();
              if (!h2) return std::unexpected(h2.error());
              cp = 0x10000 + (((cp - 0xD800) << 10) | (*h2 - 0xDC00));
            }
            append_utf8(out, cp);
            break;
          }
          default:
            return std::unexpected(JsonError{std::string("Invalid escape sequence: \\") + esc});
        }
      } else {
        out.push_back(c);
      }
    }
    return std::unexpected(JsonError{"Unterminated string"});
  }

  std::expected<Json, JsonError> parse_number() {
    size_t start = pos_;
    if (src_[pos_] == '-') ++pos_;
    while (pos_ < src_.size() && std::isdigit(static_cast<unsigned char>(src_[pos_]))) ++pos_;
    if (pos_ < src_.size() && src_[pos_] == '.') {
      ++pos_;
      while (pos_ < src_.size() && std::isdigit(static_cast<unsigned char>(src_[pos_]))) ++pos_;
    }
    if (pos_ < src_.size() && (src_[pos_] == 'e' || src_[pos_] == 'E')) {
      ++pos_;
      if (pos_ < src_.size() && (src_[pos_] == '+' || src_[pos_] == '-')) ++pos_;
      while (pos_ < src_.size() && std::isdigit(static_cast<unsigned char>(src_[pos_]))) ++pos_;
    }
    std::string num_str(src_.substr(start, pos_ - start));
    char* end_ptr = nullptr;
    double val = std::strtod(num_str.c_str(), &end_ptr);
    if (end_ptr != num_str.c_str() + num_str.size()) {
      return std::unexpected(JsonError{"Invalid JSON number: " + num_str});
    }
    return Json(val);
  }

  std::expected<Json, JsonError> parse_array() {
    ++pos_;
    Json::Array arr;
    skip_ws();
    if (pos_ < src_.size() && src_[pos_] == ']') {
      ++pos_;
      return Json(std::move(arr));
    }
    while (true) {
      auto item = parse_value();
      if (!item) return std::unexpected(item.error());
      arr.push_back(std::move(*item));
      skip_ws();
      if (pos_ >= src_.size()) return std::unexpected(JsonError{"Unterminated JSON array"});
      if (src_[pos_] == ']') {
        ++pos_;
        return Json(std::move(arr));
      }
      if (src_[pos_] != ',') return std::unexpected(JsonError{"Expected ',' in JSON array"});
      ++pos_;
    }
  }

  std::expected<Json, JsonError> parse_object() {
    ++pos_;
    Json::Object obj;
    skip_ws();
    if (pos_ < src_.size() && src_[pos_] == '}') {
      ++pos_;
      return Json(std::move(obj));
    }
    while (true) {
      skip_ws();
      if (pos_ >= src_.size() || src_[pos_] != '"') {
        return std::unexpected(JsonError{"Expected object key string in JSON"});
      }
      auto key = parse_string();
      if (!key) return std::unexpected(key.error());
      skip_ws();
      if (pos_ >= src_.size() || src_[pos_] != ':') {
        return std::unexpected(JsonError{"Expected ':' after object key"});
      }
      ++pos_;
      auto val = parse_value();
      if (!val) return std::unexpected(val.error());
      obj.insert_or_assign(std::move(*key), std::move(*val));
      skip_ws();
      if (pos_ >= src_.size()) return std::unexpected(JsonError{"Unterminated JSON object"});
      if (src_[pos_] == '}') {
        ++pos_;
        return Json(std::move(obj));
      }
      if (src_[pos_] != ',') return std::unexpected(JsonError{"Expected ',' in JSON object"});
      ++pos_;
    }
  }
};

}  // namespace

std::string json_escape_string(std::string_view s) {
  std::string out = "\"";
  for (unsigned char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[7];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back(static_cast<char>(c));
        }
    }
  }
  out.push_back('"');
  return out;
}

std::expected<Json, JsonError> Json::parse(std::string_view input) {
  Parser p(input);
  return p.parse_root();
}

const std::string& Json::as_string() const {
  return is_string() ? std::get<std::string>(data_) : empty_string_singleton();
}

const Json::Array& Json::as_array() const {
  return is_array() ? std::get<Array>(data_) : empty_array_singleton();
}

Json::Array& Json::as_array_mut() {
  if (!is_array()) data_ = Array{};
  return std::get<Array>(data_);
}

const Json::Object& Json::as_object() const {
  return is_object() ? std::get<Object>(data_) : empty_object_singleton();
}

Json::Object& Json::as_object_mut() {
  if (!is_object()) data_ = Object{};
  return std::get<Object>(data_);
}

bool Json::contains(std::string_view key) const {
  return find(key) != nullptr;
}

const Json* Json::find(std::string_view key) const {
  if (!is_object()) return nullptr;
  const auto& obj = std::get<Object>(data_);
  auto it = obj.find(key);
  return it == obj.end() ? nullptr : &it->second;
}

Json* Json::find_mut(std::string_view key) {
  if (!is_object()) return nullptr;
  auto& obj = std::get<Object>(data_);
  auto it = obj.find(key);
  return it == obj.end() ? nullptr : &it->second;
}

const Json& Json::operator[](std::string_view key) const {
  if (const Json* found = find(key)) return *found;
  return null_singleton();
}

Json& Json::operator[](std::string key) {
  return as_object_mut()[std::move(key)];
}

const Json& Json::at(size_t index) const {
  if (!is_array()) return null_singleton();
  const auto& arr = std::get<Array>(data_);
  return index < arr.size() ? arr[index] : null_singleton();
}

void Json::push_back(Json item) {
  as_array_mut().push_back(std::move(item));
}

std::string Json::dump(int indent) const {
  std::string out;
  dump_into(out, indent, 0);
  return out;
}

void Json::dump_into(std::string& out, int indent, int depth) const {
  auto append_indent = [&](int d) {
    if (indent >= 0) {
      out.push_back('\n');
      out.append(static_cast<size_t>(d * indent), ' ');
    }
  };

  if (is_null()) {
    out += "null";
  } else if (is_bool()) {
    out += std::get<bool>(data_) ? "true" : "false";
  } else if (is_number()) {
    double n = std::get<double>(data_);
    if (!std::isfinite(n)) {
      out += "null";
    } else if (std::floor(n) == n && std::abs(n) < 9.0e15) {
      out += std::to_string(static_cast<int64_t>(n));
    } else {
      char buf[64];
      std::snprintf(buf, sizeof(buf), "%.15g", n);
      out += buf;
    }
  } else if (is_string()) {
    out += json_escape_string(std::get<std::string>(data_));
  } else if (is_array()) {
    const auto& arr = std::get<Array>(data_);
    if (arr.empty()) {
      out += "[]";
      return;
    }
    out.push_back('[');
    for (size_t i = 0; i < arr.size(); ++i) {
      if (i > 0) out.push_back(',');
      append_indent(depth + 1);
      arr[i].dump_into(out, indent, depth + 1);
    }
    append_indent(depth);
    out.push_back(']');
  } else {
    const auto& obj = std::get<Object>(data_);
    if (obj.empty()) {
      out += "{}";
      return;
    }
    out.push_back('{');
    bool first = true;
    for (const auto& [k, v] : obj) {
      if (!first) out.push_back(',');
      first = false;
      append_indent(depth + 1);
      out += json_escape_string(k);
      out += (indent >= 0 ? ": " : ":");
      v.dump_into(out, indent, depth + 1);
    }
    append_indent(depth);
    out.push_back('}');
  }
}

}  // namespace liate
