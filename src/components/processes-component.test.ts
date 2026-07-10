import { visibleWidth } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import { configLoader } from "../config";
import type { ProcessInfo } from "../constants";
import { ProcessesComponent } from "./processes-component";

const plainTheme = {
  fg: (_color: string, text: string) => text,
};

function processInfo(overrides: Partial<ProcessInfo>): ProcessInfo {
  return {
    id: "proc_1",
    name: "process",
    pid: 123,
    command: "echo test",
    cwd: "/tmp",
    startTime: 1,
    endTime: 1001,
    status: "exited",
    exitCode: 0,
    success: true,
    stdoutFile: "/tmp/stdout.log",
    stderrFile: "/tmp/stderr.log",
    alertOnSuccess: false,
    alertOnFailure: true,
    alertOnKill: false,
    sessionId: "current-session",
    ownerPiPid: 999,
    lastUpdatedAt: 1,
    owned: true,
    ...overrides,
  };
}

function makeManager(processes: ProcessInfo[]) {
  return {
    list: () => processes,
    onEvent: () => () => {},
    getFileSize: () => ({ stdout: 0, stderr: 0 }),
    getOutput: () => ({ stdout: [], stderr: [], status: "exited" }),
    clearFinished: () => 0,
    kill: async () => undefined,
  };
}

describe("ProcessesComponent", () => {
  beforeAll(async () => {
    await configLoader.load();
  });
  it("renders commands with embedded newlines as one physical table row", () => {
    const component = new ProcessesComponent(
      { requestRender: () => {} },
      plainTheme as never,
      () => {},
      makeManager([
        processInfo({
          id: "proc_multiline",
          name: "multiline-command",
          command:
            "bash -lc 'set -euo pipefail\nLOCAL_PI_AGENT_DIR=/tmp/pi\necho done'",
        }),
      ]) as never,
    );

    const width = 180;
    const lines = component.render(width);

    expect(lines.every((line) => !line.includes("\n"))).toBe(true);
    expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
    expect(lines.join("\n")).toContain(" bash -lc");
    expect(lines.join("\n")).toContain("LOCAL_PI_AGENT_DIR");
  });
});
