#include "liate/integration.hpp"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <fstream>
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

std::vector<std::string> tokenize_words(std::string_view text) {
  std::vector<std::string> words;
  std::string cur;
  for (unsigned char c : text) {
    if (std::isalnum(c)) {
      cur.push_back(static_cast<char>(std::tolower(c)));
    } else if (!cur.empty()) {
      words.push_back(std::move(cur));
      cur.clear();
    }
  }
  if (!cur.empty()) words.push_back(std::move(cur));
  return words;
}

std::string read_text_file(const fs::path& p) {
  std::ifstream ifs(p, std::ios::binary);
  if (!ifs) return "";
  std::ostringstream oss;
  oss << ifs.rdbuf();
  return oss.str();
}

}  // namespace

double KnowledgeManager::cosine_similarity(const std::vector<double>& a, const std::vector<double>& b) {
  if (a.empty() || a.size() != b.size()) return 0.0;
  double dot = 0.0;
  double na = 0.0;
  double nb = 0.0;
  for (size_t i = 0; i < a.size(); ++i) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  double denom = std::sqrt(na) * std::sqrt(nb);
  return denom > 0.0 ? (dot / denom) : 0.0;
}

std::expected<KnowledgeManager, IntegrationError> KnowledgeManager::resolve(
    const std::vector<std::string>& sources,
    const fs::path& base_dir,
    const SandboxConfig* sandbox) {
  KnowledgeManager mgr;
  size_t inline_idx = 1;
  std::error_code ec;

  for (const auto& item : sources) {
    if (item.empty()) continue;
    fs::path candidate = fs::path(item).is_absolute() ? fs::path(item) : (base_dir / item);

    if (fs::exists(candidate, ec)) {
      if (sandbox) {
        auto ok = SandboxGuard::assert_path_allowed(candidate.string(), SandboxGuard::AccessMode::Read, *sandbox);
        if (!ok) return std::unexpected(IntegrationError{ok.error().message});
      }
      if (fs::is_regular_file(candidate, ec)) {
        mgr.add_document(KnowledgeDoc{
            .id = candidate.filename().string(),
            .source = candidate.string(),
            .content = read_text_file(candidate),
        });
        continue;
      }
      if (fs::is_directory(candidate, ec)) {
        for (fs::recursive_directory_iterator it(candidate, ec), end; it != end && !ec; it.increment(ec)) {
          if (!it->is_regular_file(ec)) continue;
          if (sandbox) {
            auto ok = SandboxGuard::assert_path_allowed(it->path().string(), SandboxGuard::AccessMode::Read, *sandbox);
            if (!ok) continue;
          }
          std::string ext = to_lower_copy(it->path().extension().string());
          if (ext == ".md" || ext == ".txt" || ext == ".json" || ext == ".ts" || ext == ".py" || ext == ".cpp" ||
              ext == ".hpp" || ext == ".rs") {
            mgr.add_document(KnowledgeDoc{
                .id = fs::relative(it->path(), base_dir, ec).string(),
                .source = it->path().string(),
                .content = read_text_file(it->path()),
            });
          }
        }
        continue;
      }
    }

    mgr.add_document(KnowledgeDoc{
        .id = "inline-" + std::to_string(inline_idx++),
        .source = "inline",
        .content = item,
    });
  }
  return mgr;
}

void KnowledgeManager::add_document(KnowledgeDoc doc) {
  documents_.push_back(std::move(doc));
}

size_t KnowledgeManager::total_chars() const {
  size_t total = 0;
  for (const auto& d : documents_) total += d.content.size();
  return total;
}

std::vector<KnowledgeHit> KnowledgeManager::search(std::string_view query, size_t top_k) const {
  auto q_words = tokenize_words(query);
  if (q_words.empty()) return {};

  std::vector<KnowledgeHit> hits;
  for (const auto& doc : documents_) {
    std::string lower_content = to_lower_copy(doc.content);
    double matches = 0.0;
    for (const auto& w : q_words) {
      if (lower_content.find(w) != std::string::npos) {
        matches += 1.0;
      }
    }
    if (matches > 0.0) {
      hits.push_back(KnowledgeHit{
          .id = doc.id,
          .source = doc.source,
          .content = doc.content,
          .score = matches / static_cast<double>(q_words.size()),
      });
    }
  }
  std::sort(hits.begin(), hits.end(), [](const KnowledgeHit& a, const KnowledgeHit& b) {
    return a.score > b.score;
  });
  if (top_k > 0 && hits.size() > top_k) hits.resize(top_k);
  return hits;
}

std::vector<KnowledgeHit> KnowledgeManager::search_vector(const std::vector<double>& query_embedding, size_t top_k) const {
  std::vector<KnowledgeHit> hits;
  for (const auto& doc : documents_) {
    if (doc.embedding.empty()) continue;
    double sim = cosine_similarity(query_embedding, doc.embedding);
    hits.push_back(KnowledgeHit{
        .id = doc.id,
        .source = doc.source,
        .content = doc.content,
        .score = sim,
    });
  }
  std::sort(hits.begin(), hits.end(), [](const KnowledgeHit& a, const KnowledgeHit& b) {
    return a.score > b.score;
  });
  if (top_k > 0 && hits.size() > top_k) hits.resize(top_k);
  return hits;
}

}  // namespace liate
