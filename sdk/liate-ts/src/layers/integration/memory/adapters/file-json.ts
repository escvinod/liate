import path from "node:path";
import { resolveLiateSubdir } from "@/core/fs";
import type { SessionAdapterDefinition } from "@/layers/integration/types";

export const fileJsonSessionAdapter: SessionAdapterDefinition = {
  id: "file-json",
  name: "Local JSON File Session",
  matches: (target?: string) => Boolean(target && target.trim().length > 0),
  create: (target?: string) => {
    const raw = (target || "default").trim();
    const normalized = raw.endsWith(".json") ? raw : `${raw}.json`;

    let filePath: string;
    if (!path.isAbsolute(normalized)) {
      if (normalized.startsWith(".liate/") || normalized.startsWith(".liate\\")) {
        filePath = path.resolve(process.cwd(), normalized);
      } else if (normalized.startsWith("sessions/") || normalized.startsWith("sessions\\")) {
        const sub = normalized.slice("sessions/".length);
        filePath = path.join(resolveLiateSubdir("sessions"), sub);
      } else {
        filePath = path.join(resolveLiateSubdir("sessions"), normalized);
      }
    } else {
      filePath = normalized;
    }

    return {
      sessionId: path.basename(filePath, ".json"),
      filePath,
      isInMemory: false
    };
  }
};
