#include "liate/env.hpp"

#include <cstdlib>
#include <fstream>
#include <random>

namespace liate {

namespace fs = std::filesystem;

std::filesystem::path LiateFs::user_liate_root() {
#ifdef _WIN32
  const char* home = std::getenv("USERPROFILE");
  if (!home || !*home) home = std::getenv("HOME");
#else
  const char* home = std::getenv("HOME");
#endif
  if (home && *home) {
    return fs::path(home) / ".liate";
  }
  return fs::current_path() / ".liate";
}

std::filesystem::path LiateFs::workspace_liate_root(const fs::path& base_dir) {
  return base_dir / ".liate";
}

std::filesystem::path LiateFs::subdir(Subdir kind, const fs::path& base_dir) {
  std::string name;
  switch (kind) {
    case Subdir::Logs: name = "logs"; break;
    case Subdir::Checkpoints: name = "checkpoints"; break;
    case Subdir::Sessions: name = "sessions"; break;
    case Subdir::Versions: name = "versions"; break;
    case Subdir::Skills: name = "skills"; break;
  }
  return workspace_liate_root(base_dir) / name;
}

std::string LiateFs::sanitize_slug(std::string_view name) {
  std::string out;
  out.reserve(name.size());
  bool prev_dash = false;
  for (unsigned char c : name) {
    if (std::isalnum(c) || c == '_' || c == '-') {
      out.push_back(static_cast<char>(std::tolower(c)));
      prev_dash = false;
    } else if (!prev_dash && !out.empty()) {
      out.push_back('-');
      prev_dash = true;
    }
  }
  while (!out.empty() && out.back() == '-') out.pop_back();
  return out.empty() ? "agent" : out;
}

std::expected<void, EnvError> LiateFs::atomic_write_text(const fs::path& path, std::string_view content) {
  std::error_code ec;
  if (path.has_parent_path()) {
    fs::create_directories(path.parent_path(), ec);
    if (ec) {
      return std::unexpected(EnvError{"Failed to create parent directories for " + path.string() + ": " + ec.message()});
    }
  }

  std::random_device rd;
  std::string tmp_name = path.filename().string() + ".tmp." + std::to_string(rd());
  fs::path tmp_path = path.parent_path() / tmp_name;

  {
    std::ofstream ofs(tmp_path, std::ios::binary | std::ios::trunc);
    if (!ofs) {
      return std::unexpected(EnvError{"Failed to open temp file for atomic write: " + tmp_path.string()});
    }
    ofs.write(content.data(), static_cast<std::streamsize>(content.size()));
    ofs.flush();
    if (!ofs) {
      fs::remove(tmp_path, ec);
      return std::unexpected(EnvError{"Failed writing temp file: " + tmp_path.string()});
    }
  }

  fs::rename(tmp_path, path, ec);
  if (ec) {
    fs::remove(tmp_path, ec);
    return std::unexpected(EnvError{"Failed finalizing atomic write to " + path.string() + ": " + ec.message()});
  }
  return {};
}

std::expected<void, EnvError> LiateFs::append_jsonl_line(const fs::path& path, std::string_view json_line) {
  std::error_code ec;
  if (path.has_parent_path()) {
    fs::create_directories(path.parent_path(), ec);
    if (ec) {
      return std::unexpected(EnvError{"Failed to create log directory: " + ec.message()});
    }
  }
  std::ofstream ofs(path, std::ios::binary | std::ios::app);
  if (!ofs) {
    return std::unexpected(EnvError{"Failed to open log file for append: " + path.string()});
  }
  ofs.write(json_line.data(), static_cast<std::streamsize>(json_line.size()));
  if (json_line.empty() || json_line.back() != '\n') {
    ofs.put('\n');
  }
  ofs.flush();
  if (!ofs) {
    return std::unexpected(EnvError{"Failed appending JSONL line to " + path.string()});
  }
  return {};
}

}  // namespace liate
