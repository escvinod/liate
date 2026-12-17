use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CheckpointStatus {
    Paused,
    Completed,
    Rejected,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallRecord {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointSnapshot {
    pub checkpoint_id: String,
    pub agent_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub step: u32,
    pub max_steps: u32,
    pub model: String,
    pub pending_tool_calls: Vec<ToolCallRecord>,
    pub status: CheckpointStatus,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalDecision {
    pub approved: bool,
    pub reason: Option<String>,
    pub updated_args: Option<HashMap<String, Value>>,
}

pub fn apply_approval_decision(
    mut snapshot: CheckpointSnapshot,
    decision: &ApprovalDecision,
    updated_at: &str,
) -> Result<CheckpointSnapshot, String> {
    if snapshot.status != CheckpointStatus::Paused {
        return Err(format!(
            "[Liate Checkpoint Error]: Checkpoint '{}' is already finalized ({:?}).",
            snapshot.checkpoint_id, snapshot.status
        ));
    }

    if !decision.approved {
        snapshot.status = CheckpointStatus::Rejected;
        snapshot.updated_at = updated_at.to_string();
        return Ok(snapshot);
    }

    if let Some(overrides) = &decision.updated_args {
        for call in &mut snapshot.pending_tool_calls {
            if let Some(next_args) = overrides.get(&call.id).or_else(|| overrides.get(&call.name)) {
                call.arguments = next_args.clone();
            }
        }
    }

    snapshot.status = CheckpointStatus::Completed;
    snapshot.updated_at = updated_at.to_string();
    Ok(snapshot)
}
