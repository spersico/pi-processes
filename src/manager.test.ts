import { appendFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ManagerEvent } from "./constants";
import { ProcessManager } from "./manager";

function makeManager(): ProcessManager {
  return new ProcessManager({
    registryPath: join(
      tmpdir(),
      `pi-manager-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`,
    ),
  });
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
  // Unsubscribe not stored; manager.cleanup() in afterEach clears all listeners.
  manager.onEvent((e) => events.push(e));
  return events;
}

describe("process_output_changed", () => {
  let manager: ProcessManager;

  afterEach(() => {
    manager.cleanup();
  });

  it("emits process_output_changed on stdout", async () => {
    manager = makeManager();
    const events = collectEvents(manager);
    const info = manager.start("test", "echo hello", "/tmp");
    await waitForEnd(manager, info.id);
    // File watcher polls at 500ms — wait for it to fire
    await new Promise((r) => setTimeout(r, 800));

    const outputEvents = events.filter(
      (e) => e.type === "process_output_changed",
    );
    expect(outputEvents.length).toBeGreaterThanOrEqual(1);
    expect(outputEvents[0]).toEqual({
      type: "process_output_changed",
      id: info.id,
    });
  }, 10000);

  it("emits process_output_changed on stderr", async () => {
    manager = makeManager();
    const events = collectEvents(manager);
    const info = manager.start("test", "echo err >&2", "/tmp");
    await waitForEnd(manager, info.id);
    await new Promise((r) => setTimeout(r, 800));

    const outputEvents = events.filter(
      (e) => e.type === "process_output_changed",
    );
    expect(outputEvents.length).toBeGreaterThanOrEqual(1);
    expect(outputEvents[0]).toEqual({
      type: "process_output_changed",
      id: info.id,
    });
  }, 10000);

  it("throttles rapid output", async () => {
    manager = makeManager();
    const events = collectEvents(manager);
    const info = manager.start("test", "seq 1 200", "/tmp");
    await waitForEnd(manager, info.id);
    await new Promise((r) => setTimeout(r, 800));

    const outputEvents = events.filter(
      (e) => e.type === "process_output_changed",
    );
    // Should be significantly fewer than 200 due to throttling
    expect(outputEvents.length).toBeGreaterThanOrEqual(1);
    expect(outputEvents.length).toBeLessThan(50);
  }, 10000);

  it("stdout and stderr share one throttle bucket", async () => {
    manager = makeManager();

    // Dual-stream burst: writes to both stdout and stderr rapidly
    const events2 = collectEvents(manager);
    const info2 = manager.start(
      "dual",
      "bash -c 'for i in $(seq 1 50); do echo out$i; echo err$i >&2; done'",
      "/tmp",
    );
    await waitForEnd(manager, info2.id);
    await new Promise((r) => setTimeout(r, 800));
    const dualCount = events2.filter(
      (e) => e.type === "process_output_changed",
    ).length;

    // Both streams share one throttle bucket, so total events should be low
    expect(dualCount).toBeLessThan(30);
  }, 10000);

  it("trailing emit fires after burst ends", async () => {
    manager = makeManager();
    const events = collectEvents(manager);
    const info = manager.start("test", "seq 1 100", "/tmp");
    await waitForEnd(manager, info.id);
    await new Promise((r) => setTimeout(r, 800));

    // There should be at least one output event, and a process_ended event
    const outputEvents = events.filter(
      (e) => e.type === "process_output_changed",
    );
    const endEvents = events.filter((e) => e.type === "process_ended");
    expect(outputEvents.length).toBeGreaterThanOrEqual(1);
    expect(endEvents.length).toBe(1);
  }, 10000);

  it("output events fire around process end", async () => {
    // With fd-based stdio + file-watcher polling, process_ended may fire
    // before the watcher picks up the last output. Both events must arrive
    // eventually; the ordering is no longer guaranteed.
    manager = makeManager();
    const events = collectEvents(manager);
    const info = manager.start("test", "echo hello", "/tmp");
    await waitForEnd(manager, info.id);
    await new Promise((r) => setTimeout(r, 800));

    const outputEvents = events.filter(
      (e) => e.type === "process_output_changed",
    );
    const endEvents = events.filter((e) => e.type === "process_ended");

    expect(outputEvents.length).toBeGreaterThanOrEqual(1);
    expect(endEvents.length).toBe(1);
  }, 10000);

  it("no output events for silent process", async () => {
    manager = makeManager();
    const events = collectEvents(manager);
    const info = manager.start("test", "true", "/tmp");
    await waitForEnd(manager, info.id);

    // Wait a bit for any stale trailing emits
    await new Promise((r) => setTimeout(r, 200));

    const outputEvents = events.filter(
      (e) => e.type === "process_output_changed",
    );
    expect(outputEvents.length).toBe(0);
  });

  it("no stale events after clearFinished", async () => {
    manager = makeManager();
    const info = manager.start("test", "seq 1 50", "/tmp");
    await waitForEnd(manager, info.id);

    manager.clearFinished();

    const lateEvents: ManagerEvent[] = [];
    manager.onEvent((e) => lateEvents.push(e));

    await new Promise((r) => setTimeout(r, 200));

    const staleOutput = lateEvents.filter(
      (e) => e.type === "process_output_changed",
    );
    expect(staleOutput.length).toBe(0);
  });

  it("events carry correct process id with multiple processes", async () => {
    manager = makeManager();
    const events = collectEvents(manager);

    const info1 = manager.start("proc1", "echo one", "/tmp");
    const info2 = manager.start("proc2", "echo two", "/tmp");

    await Promise.all([
      waitForEnd(manager, info1.id),
      waitForEnd(manager, info2.id),
    ]);
    await new Promise((r) => setTimeout(r, 800));

    const outputEvents = events.filter(
      (e) => e.type === "process_output_changed",
    );

    for (const e of outputEvents) {
      if (e.type === "process_output_changed") {
        expect([info1.id, info2.id]).toContain(e.id);
      }
    }

    // Both processes should have at least one output event
    const ids = new Set(
      outputEvents
        .filter(
          (e): e is Extract<ManagerEvent, { type: "process_output_changed" }> =>
            e.type === "process_output_changed",
        )
        .map((e) => e.id),
    );
    expect(ids.has(info1.id)).toBe(true);
    expect(ids.has(info2.id)).toBe(true);
  }, 10000);
});

describe("process_watch_matched", () => {
  let manager: ProcessManager;

  afterEach(() => {
    manager.cleanup();
  });

  it("fires once by default on first matching line", async () => {
    manager = makeManager();
    const events = collectEvents(manager);

    const info = manager.start(
      "watch-once",
      "bash -c 'echo ready; echo ready; echo ready'",
      "/tmp",
      {
        logWatches: [{ pattern: "ready" }],
      },
    );

    await waitForEnd(manager, info.id);
    await new Promise((r) => setTimeout(r, 800));

    const matches = events.filter((e) => e.type === "process_watch_matched");
    expect(matches).toHaveLength(1);

    const first = matches[0];
    if (first.type === "process_watch_matched") {
      expect(first.match.processId).toBe(info.id);
      expect(first.match.source).toBe("stdout");
      expect(first.match.watch.repeat).toBe(false);
      expect(first.match.line).toBe("ready");
    }
  }, 10000);

  it("supports repeat watches", async () => {
    manager = makeManager();
    const events = collectEvents(manager);

    const info = manager.start(
      "watch-repeat",
      "bash -c 'echo done; echo done; echo done'",
      "/tmp",
      {
        logWatches: [{ pattern: "done", repeat: true }],
      },
    );

    await waitForEnd(manager, info.id);
    await new Promise((r) => setTimeout(r, 800));

    const matches = events.filter((e) => e.type === "process_watch_matched");
    expect(matches).toHaveLength(3);
  }, 10000);

  it("respects stream scoping", async () => {
    manager = makeManager();
    const events = collectEvents(manager);

    const info = manager.start(
      "watch-stream",
      "bash -c 'echo out; echo err >&2'",
      "/tmp",
      {
        logWatches: [{ pattern: "err", stream: "stderr" }],
      },
    );

    await waitForEnd(manager, info.id);
    await new Promise((r) => setTimeout(r, 800));

    const matches = events.filter((e) => e.type === "process_watch_matched");
    expect(matches).toHaveLength(1);

    const match = matches[0];
    if (match.type === "process_watch_matched") {
      expect(match.match.source).toBe("stderr");
      expect(match.match.line).toBe("err");
    }
  }, 10000);

  it("stream both matches stdout and stderr", async () => {
    manager = makeManager();
    const events = collectEvents(manager);

    const info = manager.start(
      "watch-both",
      "bash -c 'echo marker; echo marker >&2'",
      "/tmp",
      {
        logWatches: [{ pattern: "marker", stream: "both", repeat: true }],
      },
    );

    await waitForEnd(manager, info.id);
    await new Promise((r) => setTimeout(r, 800));

    const matches = events.filter((e) => e.type === "process_watch_matched");
    expect(matches).toHaveLength(2);

    const sources = new Set(
      matches
        .filter(
          (e): e is Extract<ManagerEvent, { type: "process_watch_matched" }> =>
            e.type === "process_watch_matched",
        )
        .map((e) => e.match.source),
    );

    expect(sources.has("stdout")).toBe(true);
    expect(sources.has("stderr")).toBe(true);
  }, 10000);

  it("matches trailing partial line at process end", async () => {
    manager = makeManager();
    const events = collectEvents(manager);

    const info = manager.start("watch-trailing", "printf ready", "/tmp", {
      logWatches: [{ pattern: "ready" }],
    });

    await waitForEnd(manager, info.id);
    await new Promise((r) => setTimeout(r, 800));

    const matches = events.filter((e) => e.type === "process_watch_matched");
    expect(matches).toHaveLength(1);
  }, 10000);

  it("throws for invalid watch regex", () => {
    manager = makeManager();

    expect(() =>
      manager.start("bad-watch", "echo ok", "/tmp", {
        logWatches: [{ pattern: "(" }],
      }),
    ).toThrowError(/Invalid log watch pattern/);
  });
});

describe("clearFinished and file watcher cleanup", () => {
  let manager: ProcessManager;

  afterEach(() => {
    manager.cleanup();
  });

  it("clearFinished does NOT delete log files", async () => {
    manager = makeManager();
    const info = manager.start("test", "echo hello", "/tmp");
    await waitForEnd(manager, info.id);

    const { stdoutFile, stderrFile } = info;
    manager.clearFinished();

    // Files must still exist after clear
    expect(existsSync(stdoutFile)).toBe(true);
    expect(existsSync(stderrFile)).toBe(true);
  }, 10000);

  it("stopAllFileWatchers stops callbacks for all processes", async () => {
    manager = makeManager();
    const events = collectEvents(manager);

    const info = manager.start("long", "sleep 10", "/tmp");
    await new Promise((r) => setTimeout(r, 100));

    manager.stopAllFileWatchers();
    const countBefore = events.filter(
      (e) => e.type === "process_output_changed",
    ).length;

    // Append something to stdout log directly — watcher should not fire
    const logFiles = manager.getLogFiles(info.id);
    if (logFiles) appendFileSync(logFiles.stdoutFile, "injected line\n");

    await new Promise((r) => setTimeout(r, 700));

    const countAfter = events.filter(
      (e) => e.type === "process_output_changed",
    ).length;

    expect(countAfter).toBe(countBefore);

    await manager.kill(info.id, { signal: "SIGKILL" });
  }, 10000);
});
