import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ProcessManager } from "../manager";

export function setupCleanupHook(pi: ExtensionAPI, manager: ProcessManager) {
  // Only stop watchers on shutdown — processes survive pi exit intentionally.
  // Do NOT kill or clean up: the registry persists them for the next session.
  // Detach child listeners so this (now-stale) manager instance goes silent
  // after the extension reloads into a new session.
  pi.on("session_shutdown", () => {
    manager.stopWatcher();
    manager.detachChildren();
  });
}
