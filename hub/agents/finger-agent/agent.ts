import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { liate } from "@openliate/liate";

const HERE = dirname(fileURLToPath(import.meta.url));
const FINGER_MCP_SCRIPT = resolve(HERE, "finger_mcp.py");

/**
 * FingerAgent — Windows Hello Biometric Verification Agent ("1 Class = 1 AI Agent")
 *
 * Uses official, sanctioned Windows Hello OS verification
 * (`Windows.Security.Credentials.UI.UserConsentVerifier`) with `$0` Cloudflare Workers AI.
 * Never bypasses OS consent, accesses raw biometric templates, or spoofs identity.
 */
export class FingerAgent extends liate {
  llm = {
    default: "cloudflare/@cf/zai-org/glm-4.7-flash",
    reason: "cloudflare/@cf/google/gemma-4-26b-a4b-it",
  };

  integration = {
    memory: "sessions/finger-agent",
  };

  agent = {
    name: "finger-agent",
    version: "0.1.0",
    intent:
      "You are the Liate Biometric Identity Agent for Windows Hello laptops. " +
      "Call check_fingerprint_sensor or get_device_identity to inspect biometric availability and device identity, " +
      "and call verify_fingerprint with a clear reason when biometric verification is requested. " +
      "Strictly report the exact OS result ('Verified', 'Canceled', etc.) and signed-in account/SID without ever fabricating verification.",
    maxSteps: 5,
    skills: [resolve(HERE, "skills.md")],
  };

  tools = {
    finger_sensor: {
      command: "python",
      args: [FINGER_MCP_SCRIPT],
      tools: ["check_fingerprint_sensor", "verify_fingerprint", "get_device_identity"],
    },
  };

  environment = {
    CLOUDFLARE_ACCOUNT_ID: "$CLOUDFLARE_ACCOUNT_ID",
    CLOUDFLARE_API_TOKEN: "$CLOUDFLARE_API_TOKEN",
  };
}

export default FingerAgent;

if (import.meta.main) {
  const prompt =
    process.argv.slice(2).join(" ").trim() ||
    "Verify my identity with the laptop fingerprint sensor (Windows Hello) and summarize the verified Windows account, computer name, SID, and receipt.";
  const agent = new FingerAgent();
  const res = await agent.run(prompt);
  console.log(res.text);
  await agent.close();
}
