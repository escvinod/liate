#ifndef LIATE_RUST_CORE_H
#define LIATE_RUST_CORE_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * Frees any heap-allocated UTF-8 JSON string returned by liate_rust_core functions.
 */
void liate_rust_free_str(char* ptr);

/**
 * Parses TypeScript agent class source (`class X extends liate`) or JSON into normalized AUM JSON.
 */
char* liate_aum_parse(const char* input);

/**
 * Normalizes a plain JSON AUM spec (`L/LLM/llm`, `I/Integration`, `A/Agent`, `T/Tools`, `E/Environment`).
 */
char* liate_aum_normalize(const char* json_input);

/**
 * Expands `$VAR` placeholders in module layers using `{"module": ..., "env": {...}}`.
 */
char* liate_aum_resolve_env(const char* json_input);

/**
 * Validates DAG acyclicity and returns parallel topological waves.
 */
char* liate_aum_validate_dag(const char* json_input);

/**
 * Parses SemVer 2.0.0 version string.
 */
char* liate_aum_parse_semver(const char* version);

/**
 * Compares two SemVer strings: `{"a": "...", "b": "..."}`.
 */
char* liate_aum_compare_semver(const char* json_input);

/**
 * Checks SemVer range satisfaction: `{"current": "...", "range": "..."}`.
 */
char* liate_aum_satisfies_range(const char* json_input);

/**
 * Asserts minimum version requirement: `{"requirement": "...", "subject": "...", "current": "..."}`.
 */
char* liate_aum_assert_min_version(const char* json_input);

/**
 * Prepares and validates an OM run plan (`{"spec": ..., "env": {...}, "modelTag": ...}`).
 */
char* liate_om_prepare_run(const char* json_input);

/**
 * Recursively redacts secrets, Bearer tokens, and API key patterns (`{"value": ..., "secrets": [...]}`).
 */
char* liate_om_redact_secrets(const char* json_input);

/**
 * Extracts JSON object/array from raw or markdown-fenced LLM output.
 */
char* liate_om_extract_json(const char* raw_input);

/**
 * Connects to a stdio or stateless HTTP MCP server via official Rust SDK (`rmcp`)
 * and discovers tools: returns `{"ok":true,"data":{"handle":...,"tools":[...]}}`.
 */
char* liate_mcp_connect(const char* config_json);

/**
 * Invokes a discovered tool on an open MCP client handle:
 * `req_json` = `{"name":"...","arguments":{...}}`.
 */
char* liate_mcp_call_tool(uint64_t handle, const char* req_json);

/**
 * Closes and releases an open MCP client handle.
 */
char* liate_mcp_disconnect(uint64_t handle);

typedef void (*liate_http_chunk_cb)(const char* chunk, uintptr_t len, void* user_data);

/**
 * Executes cross-platform HTTP/HTTPS request (Windows/Linux/macOS) via Rust reqwest + native-tls,
 * with automatic 8.8.8.8 DNS resolution when local OS DNS fails.
 */
char* liate_http_execute(const char* req_json, liate_http_chunk_cb on_chunk, void* user_data);

#ifdef __cplusplus
}
#endif

#endif /* LIATE_RUST_CORE_H */
