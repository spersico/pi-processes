import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import type { ProcessInfo, ProcessStatus } from "../../constants";
import { renderStatusWidget } from "./status-widget";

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
    endTime: null,
    status: "running",
    exitCode: null,
    success: null,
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

function finishedProcess(
  name: string,
  endTime: number,
  overrides: Partial<ProcessInfo> = {},
): ProcessInfo {
  const status = overrides.status ?? "exited";
  const success = overrides.success ?? status === "exited";
  return processInfo({
    id: `proc_${name}`,
    name,
    status: status as ProcessStatus,
    endTime,
    exitCode: success ? 0 : 1,
    success,
    ...overrides,
  });
}

describe("renderStatusWidget", () => {
  it("shows only processes owned by the current session", () => {
    const lines = renderStatusWidget(
      [
        processInfo({ id: "proc_owned", name: "owned" }),
        processInfo({ id: "proc_other", name: "other", owned: false }),
      ],
      plainTheme as never,
      120,
    );

    expect(lines).toEqual(["processes: owned running"]);
  });

  it("returns no widget lines when only observer processes exist", () => {
    const lines = renderStatusWidget(
      [processInfo({ id: "proc_other", name: "other", owned: false })],
      plainTheme as never,
      120,
    );

    expect(lines).toEqual([]);
  });

  it("keeps live processes first and sorts finished processes by end time", () => {
    const lines = renderStatusWidget(
      [
        finishedProcess("older", 10),
        processInfo({ id: "proc_live", name: "live", status: "running" }),
        finishedProcess("newer", 20),
      ],
      plainTheme as never,
      120,
    );

    expect(lines).toEqual([
      "processes: live running | newer done | older done",
    ]);
  });

  it("summarizes hidden owned processes with a +N more suffix", () => {
    const lines = renderStatusWidget(
      [
        processInfo({ id: "proc_alpha", name: "alpha" }),
        finishedProcess("beta", 30),
        finishedProcess("gamma", 20, { success: false, exitCode: null }),
        finishedProcess("delta", 10, { status: "killed", success: false }),
      ],
      plainTheme as never,
      34,
    );

    expect(lines).toEqual(["processes: alpha running | +3 more"]);
    expect(visibleWidth(lines[0])).toBeLessThanOrEqual(34);
  });
});
