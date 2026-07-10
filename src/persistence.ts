import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { ProcessInfo } from "./constants";

interface PersistedRegistry {
  version: 1;
  processes: ProcessInfo[];
}

const REGISTRY_VERSION = 1;

/**
 * Merge-write: replace only entries owned by `sessionId`, keep all others.
 * Prevents one session from clobbering another session's process entries.
 */
export function saveToDisk(
  processes: ProcessInfo[],
  path: string,
  sessionId: string,
): void {
  const existing = loadFromDisk(path) ?? [];
  // Keep entries that belong to other sessions unchanged
  const others = existing.filter((p) => p.sessionId !== sessionId);
  const merged = [...others, ...processes];
  const registry: PersistedRegistry = {
    version: REGISTRY_VERSION,
    processes: merged,
  };
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(registry, null, 2), "utf-8");
  renameSync(tmp, path);
}

export function loadFromDisk(path: string): ProcessInfo[] | null {
  try {
    const raw = readFileSync(path, "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as Record<string, unknown>).version !== REGISTRY_VERSION ||
      !Array.isArray((parsed as Record<string, unknown>).processes)
    ) {
      return null;
    }
    return (parsed as PersistedRegistry).processes;
  } catch {
    return null;
  }
}
