#ifndef LIATE_C_API_H
#define LIATE_C_API_H

#ifdef _WIN32
#  ifdef LIATE_EXPORTS
#    define LIATE_API __declspec(dllexport)
#  else
#    define LIATE_API
#  endif
#else
#  define LIATE_API
#endif

#ifdef __cplusplus
extern "C" {
#endif

typedef struct liate_agent_t liate_agent_t;

LIATE_API const char* liate_cpp_version(void);
LIATE_API void liate_cpp_free_str(char* s);

LIATE_API char* liate_cpp_aum_parse(const char* input);
LIATE_API char* liate_cpp_aum_normalize(const char* json_input);
LIATE_API char* liate_cpp_aum_resolve_env(const char* json_input);
LIATE_API char* liate_cpp_aum_validate_dag(const char* dag_json);
LIATE_API char* liate_cpp_aum_compare_semver(const char* a, const char* b);
LIATE_API char* liate_cpp_om_redact_secrets(const char* json_input);
LIATE_API char* liate_cpp_om_extract_json(const char* raw_input);

LIATE_API liate_agent_t* liate_agent_create(
  const char* name,
  const char* model,
  const char* intent,
  int max_steps
);
LIATE_API liate_agent_t* liate_agent_create_from_spec(const char* aum_json);
LIATE_API liate_agent_t* liate_agent_from_file(const char* path);
LIATE_API void liate_agent_free(liate_agent_t* agent);

/**
 * Returns normalized AUM JSON string prepared via Rust `liate_aum_normalize`.
 * Caller must free with `liate_cpp_free_str`.
 */
LIATE_API char* liate_agent_normalized_json(const liate_agent_t* agent);

/**
 * Prepares and validates an OM run plan JSON string via Rust `liate_om_prepare_run`.
 * Caller must free with `liate_cpp_free_str`.
 */
LIATE_API char* liate_agent_prepare_run_json(const liate_agent_t* agent, const char* env_json, const char* model_tag);

/**
 * Executes a prompt using Layer [E] + Rust AUM/OM validation + Layer [L] LLM router.
 * Caller must free with `liate_cpp_free_str`.
 */
LIATE_API char* liate_agent_run_prompt(liate_agent_t* agent, const char* prompt, const char* model_tag);

/**
 * Runs full Layer [A] ReActLoop with tools, memory, and HITL checkpoints; returns structured JSON.
 * Caller must free with `liate_cpp_free_str`.
 */
LIATE_API char* liate_agent_run_json(liate_agent_t* agent, const char* prompt, const char* model_tag);

/**
 * Stateless 1-call execution from serialized OOP L·I·A·T·E spec JSON via C++23 Agent + ReActLoop.
 * Caller must free with `liate_cpp_free_str`.
 */
LIATE_API char* liate_cpp_run_spec(const char* spec_json, const char* prompt, const char* model_tag);

/**
 * Executes a declarative DAG JSON via Rust topological validation + C++23 std::jthread waves.
 * Caller must free with `liate_cpp_free_str`.
 */
LIATE_API char* liate_cpp_run_dag_json(const char* dag_json, const char* input, const char* vars_json);

/**
 * Checks a URL against Layer [E] SSRF/hostname sandbox rules and returns `{ok, error?}` JSON.
 * Caller must free with `liate_cpp_free_str`.
 */
LIATE_API char* liate_cpp_eval_sandbox_url(const char* url, const char* sandbox_json);

/**
 * Builds an A2A v1.0 AgentCard JSON payload from a serialized L·I·A·T·E spec.
 * Caller must free with `liate_cpp_free_str`.
 */
LIATE_API char* liate_cpp_build_a2a_card(const char* spec_json, const char* base_url);

#ifdef __cplusplus
}
#endif

#endif /* LIATE_C_API_H */
