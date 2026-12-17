#pragma once

#include <cstdint>
#include <expected>
#include <map>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace liate {

struct JsonError {
  std::string message;
};

/**
 * Self-contained RFC-8259 JSON value class for Liate C++23 core (zero third-party header deps).
 */
class Json {
 public:
  using Null = std::nullptr_t;
  using Array = std::vector<Json>;
  using Object = std::map<std::string, Json, std::less<>>;
  using Storage = std::variant<Null, bool, double, std::string, Array, Object>;

  Json() : data_(nullptr) {}
  Json(std::nullptr_t) : data_(nullptr) {}
  Json(bool b) : data_(b) {}
  Json(int n) : data_(static_cast<double>(n)) {}
  Json(int64_t n) : data_(static_cast<double>(n)) {}
  Json(double n) : data_(n) {}
  Json(const char* s) : data_(s ? std::string(s) : std::string()) {}
  Json(std::string s) : data_(std::move(s)) {}
  Json(std::string_view s) : data_(std::string(s)) {}
  Json(Array arr) : data_(std::move(arr)) {}
  Json(Object obj) : data_(std::move(obj)) {}

  static Json array() { return Json(Array{}); }
  static Json object() { return Json(Object{}); }

  static std::expected<Json, JsonError> parse(std::string_view input);

  bool is_null() const { return std::holds_alternative<Null>(data_); }
  bool is_bool() const { return std::holds_alternative<bool>(data_); }
  bool is_number() const { return std::holds_alternative<double>(data_); }
  bool is_string() const { return std::holds_alternative<std::string>(data_); }
  bool is_array() const { return std::holds_alternative<Array>(data_); }
  bool is_object() const { return std::holds_alternative<Object>(data_); }

  bool as_bool(bool default_val = false) const {
    return is_bool() ? std::get<bool>(data_) : default_val;
  }
  double as_number(double default_val = 0.0) const {
    return is_number() ? std::get<double>(data_) : default_val;
  }
  int64_t as_int(int64_t default_val = 0) const {
    return is_number() ? static_cast<int64_t>(std::get<double>(data_)) : default_val;
  }
  const std::string& as_string() const;
  std::string as_string_or(std::string_view default_val = "") const {
    return is_string() ? std::get<std::string>(data_) : std::string(default_val);
  }
  const Array& as_array() const;
  Array& as_array_mut();
  const Object& as_object() const;
  Object& as_object_mut();

  bool contains(std::string_view key) const;
  const Json* find(std::string_view key) const;
  Json* find_mut(std::string_view key);
  const Json& operator[](std::string_view key) const;
  Json& operator[](std::string key);
  const Json& at(size_t index) const;

  void push_back(Json item);
  std::string dump(int indent = -1) const;

 private:
  Storage data_;

  void dump_into(std::string& out, int indent, int depth) const;
};

std::string json_escape_string(std::string_view s);

}  // namespace liate
