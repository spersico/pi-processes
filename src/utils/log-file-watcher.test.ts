import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LogFileWatcher } from "./log-file-watcher";

function makeDir(): string {
  const dir = join(
    tmpdir(),
    `pi-watcher-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe("LogFileWatcher", () => {
  let dir: string;
  let watchers: LogFileWatcher[] = [];

  beforeEach(() => {
    dir = makeDir();
    watchers = [];
  });

  afterEach(() => {
    for (const w of watchers) w.stop();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore
    }
  });

  it("does not replay existing content (starts from EOF)", async () => {
    const file = join(dir, "out.log");
    writeFileSync(file, "existing line\n");

    const lines: string[] = [];
    const w = new LogFileWatcher(file, (l) => lines.push(...l), {
      source: "stdout",
      intervalMs: 50,
    });
    watchers.push(w);
    w.start();

    await new Promise((r) => setTimeout(r, 200));
    expect(lines).toHaveLength(0);
  });

  it("picks up new content appended after start", async () => {
    const file = join(dir, "out.log");
    writeFileSync(file, "");

    const lines: string[] = [];
    const w = new LogFileWatcher(file, (l) => lines.push(...l), {
      source: "stdout",
      intervalMs: 50,
    });
    watchers.push(w);
    w.start();

    await new Promise((r) => setTimeout(r, 80));
    appendFileSync(file, "hello\nworld\n");
    await new Promise((r) => setTimeout(r, 200));

    expect(lines).toContain("hello");
    expect(lines).toContain("world");
  });

  it("buffers partial lines until newline arrives", async () => {
    const file = join(dir, "out.log");
    writeFileSync(file, "");

    const lines: string[] = [];
    const w = new LogFileWatcher(file, (l) => lines.push(...l), {
      source: "stdout",
      intervalMs: 50,
    });
    watchers.push(w);
    w.start();

    await new Promise((r) => setTimeout(r, 80));
    appendFileSync(file, "partial");
    await new Promise((r) => setTimeout(r, 150));
    // Partial line (no newline) should NOT have been emitted yet
    expect(lines).toHaveLength(0);

    appendFileSync(file, " line\n");
    await new Promise((r) => setTimeout(r, 150));
    expect(lines).toContain("partial line");
  });

  it("stop() prevents further callbacks", async () => {
    const file = join(dir, "out.log");
    writeFileSync(file, "");

    const lines: string[] = [];
    const w = new LogFileWatcher(file, (l) => lines.push(...l), {
      source: "stdout",
      intervalMs: 50,
    });
    watchers.push(w);
    w.start();

    await new Promise((r) => setTimeout(r, 80));
    w.stop();

    appendFileSync(file, "should not appear\n");
    await new Promise((r) => setTimeout(r, 200));

    expect(lines).toHaveLength(0);
  });

  it("raw mode: all lines attributed to the specified source", async () => {
    const file = join(dir, "out.log");
    writeFileSync(file, "");

    const calls: Array<{ lines: string[]; source: string }> = [];
    const w = new LogFileWatcher(
      file,
      (lines, source) => calls.push({ lines, source }),
      { source: "stderr", intervalMs: 50 },
    );
    watchers.push(w);
    w.start();

    await new Promise((r) => setTimeout(r, 80));
    appendFileSync(file, "error line\n");
    await new Promise((r) => setTimeout(r, 200));

    expect(calls.length).toBeGreaterThanOrEqual(1);
    for (const call of calls) {
      expect(call.source).toBe("stderr");
    }
    expect(calls.flatMap((c) => c.lines)).toContain("error line");
  });

  it("combined mode: parses 1:/2: prefixes correctly", async () => {
    const file = join(dir, "combined.log");
    writeFileSync(file, "");

    const stdoutLines: string[] = [];
    const stderrLines: string[] = [];
    // No source option = combined mode; use fast interval so test doesn't timeout
    const w = new LogFileWatcher(
      file,
      (lines, source) => {
        if (source === "stdout") stdoutLines.push(...lines);
        else stderrLines.push(...lines);
      },
      { intervalMs: 50 },
    );
    watchers.push(w);
    w.start();

    await new Promise((r) => setTimeout(r, 80));
    appendFileSync(file, "1:stdout line\n2:stderr line\n");
    await new Promise((r) => setTimeout(r, 200));

    expect(stdoutLines).toContain("stdout line");
    expect(stderrLines).toContain("stderr line");
  });

  it("handles multiple lines arriving in a single tick", async () => {
    const file = join(dir, "out.log");
    writeFileSync(file, "");

    const lines: string[] = [];
    const w = new LogFileWatcher(file, (l) => lines.push(...l), {
      source: "stdout",
      intervalMs: 50,
    });
    watchers.push(w);
    w.start();

    await new Promise((r) => setTimeout(r, 80));
    appendFileSync(file, "line1\nline2\nline3\n");
    await new Promise((r) => setTimeout(r, 200));

    expect(lines).toContain("line1");
    expect(lines).toContain("line2");
    expect(lines).toContain("line3");
  });
});
