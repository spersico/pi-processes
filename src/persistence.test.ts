import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProcessInfo } from "./constants";
import { loadFromDisk, saveToDisk } from "./persistence";

function tmpPath(): string {
  return join(
    tmpdir(),
    `pi-persistence-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`,
  );
}

function makeProcess(overrides: Partial<ProcessInfo> = {}): ProcessInfo {
  return {
    id: "proc_1",
    name: "test",
    pid: 12345,
    command: "echo hello",
    cwd: "/tmp",
    startTime: 1000000,
    endTime: null,
    status: "running",
    exitCode: null,
    success: null,
    stdoutFile: "/tmp/pi-processes-test/proc_1-stdout.log",
    stderrFile: "/tmp/pi-processes-test/proc_1-stderr.log",
    alertOnSuccess: false,
    alertOnFailure: true,
    alertOnKill: false,
    sessionId: "test-session",
    ownerPiPid: 99999,
    lastUpdatedAt: 1000000,
    owned: true,
    ...overrides,
  };
}

describe("persistence", () => {
  let path: string;

  beforeEach(() => {
    path = tmpPath();
  });

  afterEach(() => {
    try {
      rmSync(path, { force: true });
      rmSync(`${path}.tmp`, { force: true });
    } catch {
      // Ignore
    }
  });

  it("saveToDisk writes valid JSON to the path", () => {
    const processes = [makeProcess()];
    saveToDisk(processes, path, "test-session");

    const raw = readFileSync(path, "utf-8");
    const parsed = JSON.parse(raw);
    expect(parsed.version).toBe(1);
    expect(parsed.processes).toHaveLength(1);
    expect(parsed.processes[0].id).toBe("proc_1");
  });

  it("saveToDisk uses atomic write (tmp + rename, no leftover .tmp)", () => {
    saveToDisk([makeProcess()], path, "test-session");
    // After successful save, the .tmp file should be gone
    expect(existsSync(`${path}.tmp`)).toBe(false);
    expect(existsSync(path)).toBe(true);
  });

  it("loadFromDisk returns null for a missing file", () => {
    expect(loadFromDisk("/nonexistent/path/file.json")).toBeNull();
  });

  it("loadFromDisk returns null for corrupt JSON", () => {
    writeFileSync(path, "{ not valid json", "utf-8");
    expect(loadFromDisk(path)).toBeNull();
  });

  it("loadFromDisk returns null for wrong version", () => {
    writeFileSync(
      path,
      JSON.stringify({ version: 99, processes: [] }),
      "utf-8",
    );
    expect(loadFromDisk(path)).toBeNull();
  });

  it("loadFromDisk returns null when processes is not an array", () => {
    writeFileSync(
      path,
      JSON.stringify({ version: 1, processes: "not-an-array" }),
      "utf-8",
    );
    expect(loadFromDisk(path)).toBeNull();
  });

  it("round-trip: save then load returns identical data", () => {
    const processes = [
      makeProcess({ id: "proc_1", name: "alpha" }),
      makeProcess({
        id: "proc_2",
        name: "beta",
        status: "exited",
        exitCode: 0,
        success: true,
        endTime: 2000000,
      }),
    ];

    saveToDisk(processes, path, "test-session");
    const loaded = loadFromDisk(path);

    expect(loaded).toHaveLength(2);
    expect(loaded?.[0]).toMatchObject({ id: "proc_1", name: "alpha" });
    expect(loaded?.[1]).toMatchObject({ id: "proc_2", name: "beta" });
  });

  it("round-trip: empty processes array", () => {
    saveToDisk([], path, "test-session");
    const loaded = loadFromDisk(path);
    expect(loaded).toEqual([]);
  });

  it("merge-write: keeps entries from other sessions", () => {
    const other = makeProcess({ id: "proc_1", sessionId: "other-session" });
    saveToDisk([other], path, "other-session");

    const mine = makeProcess({ id: "proc_2", sessionId: "test-session" });
    saveToDisk([mine], path, "test-session");

    const loaded = loadFromDisk(path);
    expect(loaded).toHaveLength(2);
    const ids = loaded?.map((p) => p.id);
    expect(ids).toContain("proc_1");
    expect(ids).toContain("proc_2");
  });

  it("merge-write: replaces own entries only", () => {
    const original = makeProcess({
      id: "proc_1",
      name: "old",
      sessionId: "test-session",
    });
    saveToDisk([original], path, "test-session");

    const updated = makeProcess({
      id: "proc_1",
      name: "new",
      sessionId: "test-session",
    });
    saveToDisk([updated], path, "test-session");

    const loaded = loadFromDisk(path);
    expect(loaded).toHaveLength(1);
    expect(loaded?.[0].name).toBe("new");
  });

  it("round-trip: process with logWatches survives", () => {
    const processes = [
      makeProcess({
        logWatches: [
          {
            index: 0,
            pattern: "ready",
            stream: "stdout",
            repeat: false,
            fired: true,
            sessionId: "sess-abc",
          },
        ],
      }),
    ];

    saveToDisk(processes, path, "test-session");
    const loaded = loadFromDisk(path);

    expect(loaded?.[0].logWatches).toHaveLength(1);
    expect(loaded?.[0].logWatches?.[0]).toMatchObject({
      pattern: "ready",
      stream: "stdout",
      fired: true,
      sessionId: "sess-abc",
    });
  });
});
