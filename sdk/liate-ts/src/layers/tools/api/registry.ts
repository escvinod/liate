import type { ApiToolSpec } from "@/layers/tools/types";

/**
 * Layer [T] API Tool Preset Registry.
 * Register reusable REST/HTTP API tool definitions under `"api:<name>"` aliases cleanly.
 */
export const API_TOOL_PRESETS: Record<string, ApiToolSpec> = {};

function normalizePresetKey(name: string): string {
  return name.replace(/^api:/i, "").trim().toLowerCase();
}

export function registerApiToolPreset(spec: ApiToolSpec): void {
  if (!spec || !spec.name || !spec.url) {
    throw new Error("[Liate Tool Error]: registerApiToolPreset requires non-empty 'name' and 'url'.");
  }
  const key = normalizePresetKey(spec.name);
  API_TOOL_PRESETS[key] = { ...spec, type: "api" };
}

export function unregisterApiToolPreset(name: string): boolean {
  const key = normalizePresetKey(name);
  if (!(key in API_TOOL_PRESETS)) return false;
  delete API_TOOL_PRESETS[key];
  return true;
}

export function clearApiToolPresets(): void {
  for (const key of Object.keys(API_TOOL_PRESETS)) {
    delete API_TOOL_PRESETS[key];
  }
}

export function listApiToolPresets(): string[] {
  return Object.keys(API_TOOL_PRESETS);
}

export function resolveApiToolPreset(name: string): ApiToolSpec | undefined {
  const clean = normalizePresetKey(name);
  return API_TOOL_PRESETS[clean];
}
