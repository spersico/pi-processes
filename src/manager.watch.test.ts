import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProcessManager } from "./manager";
import { loadFromDisk } from "./persistence";

function tmpRegistryPath(): string {
  return join(
    tmpdir(),
    `pi-watch-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`,
  );
}

function waitForEnd(manager: ProcessManager, id: string): Promise<void> {
  return new Promise((resolve) => {
    const unsub = manager.onEvent((e) => {
      if (e.type === "process_ended" && e.info.id === id) {
        unsub();
        resolve();
      }
    });
  });
}

describe("watch CRUD", () => {
  let manager: ProcessManager;
  let registryPath: string;

  beforeEach(() => {
    registryPath = tmpRegistryPath();
    manager = new ProcessManager({ registryPath });
  });

  afterEach(() => {
    manager.cleanup();
    try {
      rmSync(registryPath, { force: true });
    } catch {
      // Ignore
    }
  });

  it("addWatch returns the new watch index", () => {
    const info = manager.start("p", "sleep 10", "/tmp");

    const r = manager.addWatch(info.id, { pattern: "ready" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.index).toBe(0);

    const r2 = manager.addWatch(info.id, { pattern: "error" });
    expect(r2.ok).toBe(true);
    if (r2.ok) expect(r2.index).toBe(1);
  });

  it("addWatch rejects an invalid regex pattern", () => {
    const info = manager.start("p", "sleep 10", "/tmp");

    const r = manager.addWatch(info.id, { pattern: "(" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/invalid_pattern/);
  });

  it("addWatch returns error for unknown process", () => {
    const r = manager.addWatch("proc_999", { pattern: "ready" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("process_not_found");
  });

  it("addWatch returns error for a dead process", async () => {
    const info = manager.start("p", "echo done", "/tmp");
    await waitForEnd(manager, info.id);

    const r = manager.addWatch(info.id, { pattern: "anything" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("process_not_running");
  }, 10000);

  it("removeWatch removes by index and re-indexes remaining", () => {
    const info = manager.start("p", "sleep 10", "/tmp");
    manager.addWatch(info.id, { pattern: "a" });
    manager.addWatch(info.id, { pattern: "b" });
    manager.addWatch(info.id, { pattern: "c" });

    const r = manager.removeWatch(info.id, 1); // remove "b"
    expect(r.ok).toBe(true);

    const watches = manager.getWatches(info.id);
    expect(watches).toHaveLength(2);
    expect(watches?.[0]).toMatchObject({ index: 0, pattern: "a" });
    expect(watches?.[1]).toMatchObject({ index: 1, pattern: "c" });
  });

  it("removeWatch returns error for invalid index", () => {
    const info = manager.start("p", "sleep 10", "/tmp");

    const r = manager.removeWatch(info.id, 5);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("invalid_index");
  });

  it("updateWatch patches stream", () => {
    const info = manager.start("p", "sleep 10", "/tmp");
    manager.addWatch(info.id, { pattern: "ready", stream: "both" });

    const r = manager.updateWatch(info.id, 0, { stream: "stdout" });
    expect(r.ok).toBe(true);

    const watches = manager.getWatches(info.id);
    expect(watches?.[0].stream).toBe("stdout");
  });

  it("updateWatch patches repeat", () => {
    const info = manager.start("p", "sleep 10", "/tmp");
    manager.addWatch(info.id, { pattern: "tick", repeat: false });

    manager.updateWatch(info.id, 0, { repeat: true });

    const watches = manager.getWatches(info.id);
    expect(watches?.[0].repeat).toBe(true);
  });

  it("getWatches returns null for unknown process", () => {
    expect(manager.getWatches("proc_999")).toBeNull();
  });

  it("getWatches returns all watches with fired state", async () => {
    const info = manager.start("p", "sleep 10", "/tmp", {
      logWatches: [{ pattern: "nope", repeat: false }],
    });

    const watches = manager.getWatches(info.id);
    expect(watches).toHaveLength(1);
    expect(watches?.[0].fired).toBe(false);
    expect(watches?.[0].index).toBe(0);
  });

  it("sessionId round-trip: addWatch with sessionId, getWatches shows it", () => {
    const info = manager.start("p", "sleep 10", "/tmp");
    manager.addWatch(info.id, { pattern: "ready", sessionId: "sess-xyz" });

    const watches = manager.getWatches(info.id);
    expect(watches?.[0].sessionId).toBe("sess-xyz");
  });

  it("persistence: watches added via addWatch appear in persisted logWatches", () => {
    const info = manager.start("p", "sleep 10", "/tmp");
    manager.addWatch(info.id, { pattern: "trigger", sessionId: "sess-1" });

    const data = loadFromDisk(registryPath);
    const entry = data?.find((p) => p.id === info.id);
    expect(entry?.logWatches).toHaveLength(1);
    expect(entry?.logWatches?.[0].pattern).toBe("trigger");
    expect(entry?.logWatches?.[0].sessionId).toBe("sess-1");
  });

  it("persistence: removeWatch is reflected in persisted logWatches", () => {
    const info = manager.start("p", "sleep 10", "/tmp");
    manager.addWatch(info.id, { pattern: "a" });
    manager.addWatch(info.id, { pattern: "b" });

    manager.removeWatch(info.id, 0); // remove "a"

    const data = loadFromDisk(registryPath);
    const entry = data?.find((p) => p.id === info.id);
    expect(entry?.logWatches).toHaveLength(1);
    expect(entry?.logWatches?.[0].pattern).toBe("b");
  });

  it("restore: addWatch watches survive restore", () => {
    const info = manager.start("p", "sleep 30", "/tmp");
    manager.addWatch(info.id, {
      pattern: "alive",
      stream: "stdout",
      sessionId: "sess-restore",
    });

    manager.stopWatcher();

    const manager2 = new ProcessManager({ registryPath });
    manager2.restoreFromDisk();

    const watches = manager2.getWatches(info.id);
    expect(watches).not.toBeNull();
    expect(watches).toHaveLength(1);
    expect(watches?.[0]).toMatchObject({
      pattern: "alive",
      stream: "stdout",
      sessionId: "sess-restore",
    });

    manager2.cleanup();
  });

  it("restore: removed watch is absent after restore", () => {
    const info = manager.start("p", "sleep 30", "/tmp");
    manager.addWatch(info.id, { pattern: "keep" });
    manager.addWatch(info.id, { pattern: "drop" });
    manager.removeWatch(info.id, 1); // remove "drop"

    manager.stopWatcher();

    const manager2 = new ProcessManager({ registryPath });
    manager2.restoreFromDisk();

    const watches = manager2.getWatches(info.id);
    expect(watches).toHaveLength(1);
    expect(watches?.[0].pattern).toBe("keep");

    manager2.cleanup();
  });
});
