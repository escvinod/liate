#include "liate/env.hpp"

#include <algorithm>
#include <cmath>
#include <random>

namespace liate {

namespace {

std::string gen_hex_id(size_t bytes) {
  static thread_local std::mt19937_64 rng(std::random_device{}());
  static constexpr char kHex[] = "0123456789abcdef";
  std::string out;
  out.reserve(bytes * 2);
  for (size_t i = 0; i < bytes; ++i) {
    uint64_t r = rng() & 0xFF;
    out.push_back(kHex[(r >> 4) & 0xF]);
    out.push_back(kHex[r & 0xF]);
  }
  return out;
}

double round3(double v) {
  return std::round(v * 1000.0) / 1000.0;
}

double percentile(const std::vector<double>& sorted, double p) {
  if (sorted.empty()) return 0.0;
  size_t raw = static_cast<size_t>(std::ceil((p / 100.0) * static_cast<double>(sorted.size())));
  size_t idx = raw == 0 ? 0 : std::min(sorted.size() - 1, raw - 1);
  return round3(sorted[idx]);
}

}  // namespace

std::string span_kind_to_string(SpanKind kind) {
  switch (kind) {
    case SpanKind::Agent: return "agent";
    case SpanKind::Llm: return "llm";
    case SpanKind::Tool: return "tool";
    case SpanKind::Eval: return "eval";
    case SpanKind::Internal: return "internal";
  }
  return "internal";
}

void ActiveSpan::mark_first_chunk() {
  if (!ttfc_ms_.has_value()) {
    double elapsed = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start_perf_).count();
    ttfc_ms_ = round3(elapsed);
  }
}

void ActiveSpan::mark_first_token() {
  mark_first_chunk();
  if (!ttft_ms_.has_value()) {
    double elapsed = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start_perf_).count();
    ttft_ms_ = round3(elapsed);
  }
}

void ActiveSpan::set_attribute(std::string key, Json value) {
  attributes_.insert_or_assign(std::move(key), std::move(value));
}

SpanRecord ActiveSpan::end(std::string status, std::string error_message) {
  auto now_sys = std::chrono::duration_cast<std::chrono::milliseconds>(
                     std::chrono::system_clock::now().time_since_epoch())
                     .count();
  double elapsed = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start_perf_).count();

  SpanRecord rec{
      .trace_id = trace_id_,
      .span_id = span_id_,
      .parent_span_id = parent_span_id_,
      .name = name_,
      .kind = kind_,
      .start_time_ms = start_time_ms_,
      .end_time_ms = now_sys,
      .duration_ms = round3(elapsed),
      .status = std::move(status),
      .error_message = std::move(error_message),
      .ttft_ms = ttft_ms_,
      .ttfc_ms = ttfc_ms_,
      .attributes = attributes_,
  };
  if (!ended_ && tracer_) {
    ended_ = true;
    tracer_->record_span(rec);
  }
  return rec;
}

Tracer::Tracer(std::string service_name) : service_name_(std::move(service_name)) {}

std::unique_ptr<ActiveSpan> Tracer::start_span(std::string name,
                                               SpanKind kind,
                                               std::string trace_id,
                                               std::string parent_span_id,
                                               std::map<std::string, Json> attributes) {
  auto span = std::unique_ptr<ActiveSpan>(new ActiveSpan());
  span->tracer_ = this;
  span->trace_id_ = trace_id.empty() ? gen_hex_id(16) : std::move(trace_id);
  span->span_id_ = gen_hex_id(8);
  span->parent_span_id_ = std::move(parent_span_id);
  span->name_ = std::move(name);
  span->kind_ = kind;
  span->start_time_ms_ = std::chrono::duration_cast<std::chrono::milliseconds>(
                             std::chrono::system_clock::now().time_since_epoch())
                             .count();
  span->start_perf_ = std::chrono::steady_clock::now();
  span->attributes_ = std::move(attributes);
  return span;
}

void Tracer::record_span(SpanRecord span) {
  std::lock_guard lock(mutex_);
  spans_.push_back(std::move(span));
}

std::vector<SpanRecord> Tracer::spans() const {
  std::lock_guard lock(mutex_);
  return spans_;
}

void Tracer::clear() {
  std::lock_guard lock(mutex_);
  spans_.clear();
}

std::map<std::string, SpanAggregateStats> Tracer::aggregate() const {
  std::lock_guard lock(mutex_);
  std::map<std::string, std::vector<SpanRecord>> grouped;
  for (const auto& s : spans_) {
    grouped[s.name].push_back(s);
  }

  std::map<std::string, SpanAggregateStats> out;
  for (const auto& [name, list] : grouped) {
    std::vector<double> durations;
    durations.reserve(list.size());
    double total = 0.0;
    size_t errors = 0;
    double ttft_sum = 0.0;
    size_t ttft_count = 0;
    double ttfc_sum = 0.0;
    size_t ttfc_count = 0;

    for (const auto& s : list) {
      durations.push_back(s.duration_ms);
      total += s.duration_ms;
      if (s.status == "error") ++errors;
      if (s.ttft_ms.has_value()) {
        ttft_sum += *s.ttft_ms;
        ++ttft_count;
      }
      if (s.ttfc_ms.has_value()) {
        ttfc_sum += *s.ttfc_ms;
        ++ttfc_count;
      }
    }
    std::sort(durations.begin(), durations.end());

    SpanAggregateStats stats;
    stats.name = name;
    stats.count = list.size();
    stats.error_count = errors;
    stats.error_rate = std::round((static_cast<double>(errors) / static_cast<double>(list.size())) * 10000.0) / 10000.0;
    stats.min_ms = durations.empty() ? 0.0 : round3(durations.front());
    stats.avg_ms = round3(total / static_cast<double>(list.size()));
    stats.p50_ms = percentile(durations, 50.0);
    stats.p95_ms = percentile(durations, 95.0);
    stats.p99_ms = percentile(durations, 99.0);
    stats.max_ms = durations.empty() ? 0.0 : round3(durations.back());
    if (ttft_count > 0) stats.avg_ttft_ms = round3(ttft_sum / static_cast<double>(ttft_count));
    if (ttfc_count > 0) stats.avg_ttfc_ms = round3(ttfc_sum / static_cast<double>(ttfc_count));
    out.insert_or_assign(name, std::move(stats));
  }
  return out;
}

Json Tracer::export_otlp_json() const {
  std::lock_guard lock(mutex_);
  Json otlp_spans = Json::array();
  for (const auto& s : spans_) {
    Json attrs = Json::array();
    auto push_attr = [&](const std::string& key, const Json& val) {
      Json a = Json::object();
      a["key"] = key;
      Json v = Json::object();
      if (val.is_bool()) v["boolValue"] = val.as_bool();
      else if (val.is_number()) v["doubleValue"] = val.as_number();
      else v["stringValue"] = val.is_string() ? val.as_string() : val.dump();
      a["value"] = std::move(v);
      attrs.push_back(std::move(a));
    };
    push_attr("liate.span.kind", Json(span_kind_to_string(s.kind)));
    for (const auto& [k, v] : s.attributes) {
      push_attr(k, v);
    }

    Json sp = Json::object();
    sp["traceId"] = s.trace_id;
    sp["spanId"] = s.span_id;
    if (!s.parent_span_id.empty()) sp["parentSpanId"] = s.parent_span_id;
    sp["name"] = s.name;
    sp["startTimeUnixNano"] = std::to_string(s.start_time_ms) + "000000";
    sp["endTimeUnixNano"] = std::to_string(s.end_time_ms) + "000000";
    sp["attributes"] = std::move(attrs);
    Json status = Json::object();
    status["code"] = (s.status == "error") ? 2 : 1;
    if (!s.error_message.empty()) status["message"] = s.error_message;
    sp["status"] = std::move(status);
    otlp_spans.push_back(std::move(sp));
  }

  Json svc_attr = Json::object();
  svc_attr["key"] = "service.name";
  Json svc_val = Json::object();
  svc_val["stringValue"] = service_name_;
  svc_attr["value"] = std::move(svc_val);

  Json scope_span = Json::object();
  scope_span["spans"] = std::move(otlp_spans);

  Json res_span = Json::object();
  Json res_obj = Json::object();
  Json res_attrs = Json::array();
  res_attrs.push_back(std::move(svc_attr));
  res_obj["attributes"] = std::move(res_attrs);
  res_span["resource"] = std::move(res_obj);
  Json scope_arr = Json::array();
  scope_arr.push_back(std::move(scope_span));
  res_span["scopeSpans"] = std::move(scope_arr);

  Json root = Json::object();
  Json arr = Json::array();
  arr.push_back(std::move(res_span));
  root["resourceSpans"] = std::move(arr);
  return root;
}

}  // namespace liate
