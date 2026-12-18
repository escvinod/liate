pub mod checkpoint;
pub mod edge_runtime;
pub mod edge_vm;
pub mod harness;
pub mod redact;
pub mod structured;

pub use checkpoint::{
    ApprovalDecision, CheckpointSnapshot, CheckpointStatus, ToolCallRecord, apply_approval_decision,
};
pub use edge_runtime::{
    EdgeApiTool, EdgeLlmResponse, EdgeLlmToolCall, EdgeRunOptions, EdgeRunResult, EdgeToolRegistry,
    ResolvedProviderHttp, build_a2a_agent_card, resolve_edge_provider, run_edge_agent_loop,
};
pub use edge_vm::{EdgeCodeOutcome, EdgeVmSession};
pub use harness::{PreparedRunPlan, prepare_run_plan, resolve_model_tag};
pub use redact::{mask_secret_value, redact_string, redact_value};
pub use structured::extract_json_payload;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::HashMap;

    #[test]
    fn prepares_multi_model_run_plan_and_collects_secrets() {
        let spec = json!({
            "L": { "default": "cloudflare/@cf/google/gemma-4-26b-a4b-it", "fast": "sarvam/sarvam-30b" },
            "A": { "name": "InboxAgent", "maxSteps": 6 },
            "E": { "AGENTMAIL_API_KEY": "$AM_KEY" }
        });
        let mut env = HashMap::new();
        env.insert("AM_KEY".to_string(), "am_secret_1234567890".to_string());

        let plan = prepare_run_plan(spec, &env, Some("fast")).unwrap();
        assert_eq!(plan.agent_name, "InboxAgent");
        assert_eq!(plan.model.as_deref(), Some("sarvam/sarvam-30b"));
        assert_eq!(plan.max_steps, 6);
        assert_eq!(plan.secret_values, vec!["am_secret_1234567890".to_string()]);
    }

    #[test]
    fn redacts_secrets_and_bearer_tokens() {
        let msg = "Authorization: Bearer super_secret_token_99 and key sk_live_abcdef123456";
        let scrubbed = redact_string(msg, &["super_secret_token_99".to_string()]);
        assert!(!scrubbed.contains("super_secret_token_99"));
        assert!(!scrubbed.contains("sk_live_abcdef123456"));
    }

    #[test]
    fn extracts_fenced_and_prose_json() {
        let fenced = "Here is the result:\n```json\n{\"status\": \"ok\", \"count\": 2}\n```\nDone.";
        let parsed = extract_json_payload(fenced).unwrap();
        assert_eq!(parsed["status"], "ok");
        assert_eq!(parsed["count"], 2);
    }

    #[test]
    fn transitions_hitl_checkpoint_cleanly() {
        let snap = CheckpointSnapshot {
            checkpoint_id: "chk_1".to_string(),
            agent_name: "InboxAgent".to_string(),
            session_id: None,
            step: 1,
            max_steps: 5,
            model: "sarvam/sarvam-105b".to_string(),
            pending_tool_calls: vec![ToolCallRecord {
                id: "call_1".to_string(),
                name: "send_mail".to_string(),
                arguments: json!({ "to": "old@example.com" }),
            }],
            status: CheckpointStatus::Paused,
            created_at: "2026-12-16T00:00:00Z".to_string(),
            updated_at: "2026-12-16T00:00:00Z".to_string(),
        };
        let mut updated = HashMap::new();
        updated.insert("call_1".to_string(), json!({ "to": "new@example.com" }));
        let next = apply_approval_decision(
            snap,
            &ApprovalDecision {
                approved: true,
                reason: None,
                updated_args: Some(updated),
            },
            "2026-12-16T00:01:00Z",
        )
        .unwrap();
        assert_eq!(next.status, CheckpointStatus::Completed);
        assert_eq!(next.pending_tool_calls[0].arguments["to"], "new@example.com");
    }
}
