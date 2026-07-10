import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ManagerEvent } from "./constants";
import { ProcessManager } from "./manager";
import { loadFromDisk, saveToDisk } from "./persistence";
import { isProcessGroupAlive } from "./utils/process-group";

function tmpRegistryPath(): string {
  return join(
    tmpdir(),
    `pi-persist-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`,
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

function collectEvents(manager: ProcessManager): ManagerEvent[] {
  const events: ManagerEvent[] = [];
  manager.onEvent((e) => events.push(e));
  return events;
}

describe("process persistence", () => {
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
      rmSync(`${registryPath}.tmp`, { force: true });
    } catch {
      // Ignore
    }
  });

  it("JSON written on start", () => {
    manager.start("alpha", "sleep 5", "/tmp");

    const data = loadFromDisk(registryPath);
    expect(data).not.toBeNull();
    expect(data?.length).toBe(1);
    expect(data?.[0].name).toBe("alpha");
    expect(data?.[0].status).toBe("running");
  });

  it("JSON updated on kill", async () => {
    const info = manager.start("beta", "sleep 5", "/tmp");
    await manager.kill(info.id, { signal: "SIGKILL" });

    const data = loadFromDisk(registryPath);
    const entry = data?.find((p) => p.id === info.id);
    expect(entry?.status).toBe("killed");
  });

  it("JSON updated on natural exit", async () => {
    const info = manager.start("gamma", "echo done", "/tmp");
    await waitForEnd(manager, info.id);
    await new Promise((r) => setTimeout(r, 200));

    const data = loadFromDisk(registryPath);
    const entry = data?.find((p) => p.id === info.id);
    expect(entry?.status).toBe("exited");
    expect(entry?.exitCode).toBe(0);
  });

  it("JSON cleared on clearFinished", async () => {
    const info = manager.start("delta", "echo bye", "/tmp");
    await waitForEnd(manager, info.id);

    manager.clearFinished();

    const data = loadFromDisk(registryPath);
    expect(data?.find((p) => p.id === info.id)).toBeUndefined();
  });

  it("counter derived on restore — no ID collision", () => {
    const info1 = manager.start("p1", "sleep 5", "/tmp");
    const info2 = manager.start("p2", "sleep 5", "/tmp");

    const manager2 = new ProcessManager({ registryPath });
    manager2.restoreFromDisk();

    // New start on manager2 must not collide with proc_1 or proc_2
    const info3 = manager2.start("p3", "echo ok", "/tmp");
    expect(info3.id).not.toBe(info1.id);
    expect(info3.id).not.toBe(info2.id);

    manager2.cleanup();
  });

  it("restore: live process stays running", async () => {
    const info = manager.start("live", "sleep 30", "/tmp");
    const pid = info.pid;
    expect(isProcessGroupAlive(pid)).toBe(true);

    // Simulate shutdown: stop watchers but keep process alive
    manager.stopWatcher();

    const manager2 = new ProcessManager({ registryPath });
    const count = manager2.restoreFromDisk();

    expect(count).toBe(1);
    const restored = manager2.get(info.id);
    expect(restored?.status).toBe("running");
    expect(isProcessGroupAlive(pid)).toBe(true);

    manager2.cleanup();
  });

  it("restore: dead process (JSON says 'running') → 'exited' on restore", () => {
    // Write JSON with a dead PID claiming running status
    const fakePid = 9999999; // virtually guaranteed to not exist
    saveToDisk(
      [
        {
          id: "proc_99",
          name: "ghost",
          pid: fakePid,
          command: "echo ghost",
          cwd: "/tmp",
          startTime: Date.now() - 5000,
          endTime: null,
          status: "running",
          exitCode: null,
          success: null,
          stdoutFile: "/tmp/ghost-stdout.log",
          stderrFile: "/tmp/ghost-stderr.log",
          alertOnSuccess: false,
          alertOnFailure: true,
          alertOnKill: false,
          sessionId: "test-session",
          ownerPiPid: 0,
          lastUpdatedAt: Date.now(),
          owned: true,
        },
      ],
      registryPath,
      "test-session",
    );

    const manager2 = new ProcessManager({ registryPath });
    manager2.restoreFromDisk();

    const restored = manager2.get("proc_99");
    expect(restored?.status).toBe("exited");
    expect(restored?.exitCode).toBeNull();

    manager2.cleanup();
  });

  it("restore: output continues accumulating after restore", async () => {
    // Start a process that writes slowly
    const info = manager.start(
      "writer",
      "bash -c 'echo before; sleep 0.3; echo after'",
      "/tmp",
    );

    // Wait for first line
    await new Promise((r) => setTimeout(r, 150));

    // Simulate shutdown: stop watchers but keep process alive
    manager.stopWatcher();

    // Create a fresh manager and restore
    const manager2 = new ProcessManager({ registryPath });
    const events2 = collectEvents(manager2);
    manager2.restoreFromDisk();

    // Wait for the process to finish and watcher to pick up output
    await waitForEnd(manager2, info.id);
    await new Promise((r) => setTimeout(r, 800));

    // manager2 should have received output events
    const outputEvents = events2.filter(
      (e) => e.type === "process_output_changed" && e.id === info.id,
    );
    expect(outputEvents.length).toBeGreaterThanOrEqual(1);

    manager2.cleanup();
  }, 10000);

  it("restore: log watch fires on post-restore output", async () => {
    // Start a process that writes a trigger word after a delay
    const info = manager.start(
      "watcher",
      "bash -c 'echo starting; sleep 0.3; echo trigger_word'",
      "/tmp",
      { logWatches: [{ pattern: "trigger_word" }] },
    );

    await new Promise((r) => setTimeout(r, 150));

    // Simulate shutdown
    manager.stopWatcher();

    const manager2 = new ProcessManager({ registryPath });
    const events2 = collectEvents(manager2);
    manager2.restoreFromDisk();

    await waitForEnd(manager2, info.id);
    await new Promise((r) => setTimeout(r, 800));

    const matches = events2.filter((e) => e.type === "process_watch_matched");
    expect(matches.length).toBeGreaterThanOrEqual(1);

    manager2.cleanup();
  }, 10000);

  it("restore: no alerts for deaths during downtime", async () => {
    const info = manager.start("short", "echo quick", "/tmp");
    await waitForEnd(manager, info.id);
    // Process is now dead; JSON has status 'exited'

    const manager2 = new ProcessManager({ registryPath });
    const events2 = collectEvents(manager2);
    manager2.restoreFromDisk();

    // No process_ended should fire for a process that died before restore
    await new Promise((r) => setTimeout(r, 300));
    const endedEvents = events2.filter((e) => e.type === "process_ended");
    expect(endedEvents).toHaveLength(0);

    manager2.cleanup();
  }, 10000);

  it("restore: stdin marked closed", () => {
    const info = manager.start("stdin-test", "sleep 5", "/tmp");
    manager.stopWatcher();

    const manager2 = new ProcessManager({ registryPath });
    manager2.restoreFromDisk();

    const result = manager2.writeToStdin(info.id, "data\n");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("stdin_closed");
    }

    manager2.cleanup();
  });

  it("process genuinely survives watcher stop (no SIGPIPE)", async () => {
    const info = manager.start(
      "survivor",
      "bash -c 'while true; do echo alive; sleep 0.1; done'",
      "/tmp",
    );
    const pid = info.pid;

    await new Promise((r) => setTimeout(r, 300));
    expect(isProcessGroupAlive(pid)).toBe(true);

    // Simulate pi shutdown: stop watchers but do NOT kill
    manager.stopWatcher();

    await new Promise((r) => setTimeout(r, 500));

    // Process should still be alive — not killed by SIGPIPE or watcher stop
    expect(isProcessGroupAlive(pid)).toBe(true);

    // Cleanup: kill it manually
    await manager.kill(info.id, { signal: "SIGKILL" });
  }, 10000);
});
