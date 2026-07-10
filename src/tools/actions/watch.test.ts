import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProcessManager } from "../../manager";
import {
  executeWatchAdd,
  executeWatchList,
  executeWatchRemove,
  executeWatchUpdate,
} from "./watch";

function tmpRegistryPath(): string {
  return join(
    tmpdir(),
    `pi-watch-tool-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`,
  );
}

function makeCtx(sessionId = "test-session-id"): ExtensionContext {
  return {
    sessionManager: { getSessionId: () => sessionId },
  } as unknown as ExtensionContext;
}

describe("executeWatchAdd", () => {
  let manager: ProcessManager;
  let registryPath: string;
  let ctx: ExtensionContext;

  beforeEach(() => {
    registryPath = tmpRegistryPath();
    manager = new ProcessManager({ registryPath });
    ctx = makeCtx();
  });

  afterEach(() => {
    manager.cleanup();
    try {
      rmSync(registryPath, { force: true });
    } catch {
      /* Ignore */
    }
  });

  it("injects sessionId from ctx.sessionManager.getSessionId()", () => {
    const info = manager.start("p", "sleep 10", "/tmp");
    executeWatchAdd(
      { id: info.id, pattern: "ready" },
      manager,
      makeCtx("my-session"),
    );

    const watches = manager.getWatches(info.id);
    expect(watches?.[0].sessionId).toBe("my-session");
  });

  it("returns error when id is missing", () => {
    const result = executeWatchAdd({ pattern: "ready" }, manager, ctx);
    expect(result.details.success).toBe(false);
    expect(result.details.message).toMatch(/id is required/);
  });

  it("returns error when pattern is missing", () => {
    const info = manager.start("p", "sleep 10", "/tmp");
    const result = executeWatchAdd({ id: info.id }, manager, ctx);
    expect(result.details.success).toBe(false);
    expect(result.details.message).toMatch(/pattern is required/);
  });

  it("returns error for invalid regex", () => {
    const info = manager.start("p", "sleep 10", "/tmp");
    const result = executeWatchAdd({ id: info.id, pattern: "(" }, manager, ctx);
    expect(result.details.success).toBe(false);
    expect(result.details.message).toMatch(/invalid_pattern/);
  });

  it("returns error for unknown process", () => {
    const result = executeWatchAdd(
      { id: "proc_999", pattern: "ready" },
      manager,
      ctx,
    );
    expect(result.details.success).toBe(false);
    expect(result.details.message).toBe("process_not_found");
  });

  it("returns success with index on valid add", () => {
    const info = manager.start("p", "sleep 10", "/tmp");
    const result = executeWatchAdd(
      { id: info.id, pattern: "ready" },
      manager,
      ctx,
    );
    expect(result.details.success).toBe(true);
    expect(result.details.message).toMatch(/index 0/);
  });
});

describe("executeWatchRemove", () => {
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
      /* Ignore */
    }
  });

  it("removes a watch and returns success message", () => {
    const info = manager.start("p", "sleep 10", "/tmp");
    manager.addWatch(info.id, { pattern: "ready" });

    const result = executeWatchRemove({ id: info.id, watchIndex: 0 }, manager);
    expect(result.details.success).toBe(true);
    expect(result.details.message).toMatch(/removed/);
    expect(manager.getWatches(info.id)).toHaveLength(0);
  });

  it("returns error for invalid index", () => {
    const info = manager.start("p", "sleep 10", "/tmp");
    const result = executeWatchRemove({ id: info.id, watchIndex: 99 }, manager);
    expect(result.details.success).toBe(false);
    expect(result.details.message).toBe("invalid_index");
  });
});

describe("executeWatchUpdate", () => {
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
      /* Ignore */
    }
  });

  it("updates stream and repeat, returns success message", () => {
    const info = manager.start("p", "sleep 10", "/tmp");
    manager.addWatch(info.id, {
      pattern: "tick",
      stream: "both",
      repeat: false,
    });

    const result = executeWatchUpdate(
      { id: info.id, watchIndex: 0, stream: "stdout", repeat: true },
      manager,
    );
    expect(result.details.success).toBe(true);
    expect(result.details.message).toMatch(/updated/);

    const watches = manager.getWatches(info.id);
    expect(watches?.[0].stream).toBe("stdout");
    expect(watches?.[0].repeat).toBe(true);
  });
});

describe("executeWatchList", () => {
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
      /* Ignore */
    }
  });

  it("returns 'No watches' for empty list", () => {
    const info = manager.start("p", "sleep 10", "/tmp");
    const result = executeWatchList({ id: info.id }, manager);
    expect(result.details.success).toBe(true);
    expect(result.details.message).toBe("No watches");
  });

  it("formats watch list with sessionId and fired state", () => {
    const info = manager.start("p", "sleep 10", "/tmp");
    manager.addWatch(info.id, {
      pattern: "ready",
      stream: "stdout",
      sessionId: "sess-abc",
    });

    const result = executeWatchList({ id: info.id }, manager);
    expect(result.details.success).toBe(true);
    expect(result.details.message).toMatch(/\[0\]/);
    expect(result.details.message).toMatch(/pattern=ready/);
    expect(result.details.message).toMatch(/stream=stdout/);
    expect(result.details.message).toMatch(/fired=false/);
    expect(result.details.message).toMatch(/session=sess-abc/);
  });
});
