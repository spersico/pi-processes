// Custom message type for process update notifications
export const MESSAGE_TYPE_PROCESS_UPDATE = "ad-process:update";

export type ProcessAction =
  | "start"
  | "list"
  | "output"
  | "logs"
  | "kill"
  | "clear"
  | "write"
  | "debug_preview"
  | "watch_add"
  | "watch_remove"
  | "watch_update"
  | "watch_list"
  | "claim_ownership";

export type ProcessStatus =
  | "running"
  | "terminating"
  | "terminate_timeout"
  | "exited"
  | "killed";

export const LIVE_STATUSES: ReadonlySet<ProcessStatus> = new Set([
  "running",
  "terminating",
  "terminate_timeout",
]);

export type LogWatchStream = "stdout" | "stderr" | "both";

export interface LogWatch {
  pattern: string;
  stream?: LogWatchStream;
  repeat?: boolean;
}

export interface WatchEntry {
  index: number;
  pattern: string;
  stream: LogWatchStream;
  repeat: boolean;
  fired: boolean;
  sessionId?: string;
}

export type WatchAddResult =
  | { ok: true; index: number }
  | { ok: false; reason: string };

export type WatchMutateResult = { ok: true } | { ok: false; reason: string };

export interface ProcessInfo {
  id: string;
  name: string;
  pid: number; // On Unix, this is also the PGID (process group leader)
  command: string;
  cwd: string;
  startTime: number;
  endTime: number | null;
  status: ProcessStatus;
  exitCode: number | null;
  success: boolean | null; // null if running, true if exit code 0, false otherwise
  stdoutFile: string;
  stderrFile: string;
  alertOnSuccess: boolean;
  alertOnFailure: boolean;
  alertOnKill: boolean;
  logWatches?: WatchEntry[];
  /** Session name/id that owns this process. Set at start or claim time. */
  sessionId: string;
  /** PID of the Pi process that owns this process. Used for orphan detection. */
  ownerPiPid: number;
  /** Epoch ms of last state change. */
  lastUpdatedAt: number;
  /** True when the current session is the owner. Computed at read time, not persisted reliably. */
  owned: boolean;
}

export interface LogWatchMatchEvent {
  processId: string;
  processName: string;
  processCommand: string;
  source: "stdout" | "stderr";
  line: string;
  /** True when the current session owns the process that triggered this watch. */
  owned: boolean;
  watch: {
    index: number;
    pattern: string;
    stream: LogWatchStream;
    repeat: boolean;
  };
}

export type ManagerEvent =
  | { type: "process_started"; info: ProcessInfo }
  | { type: "process_ended"; info: ProcessInfo }
  | { type: "process_output_changed"; id: string }
  | { type: "process_watch_matched"; match: LogWatchMatchEvent }
  | { type: "processes_changed" };

export type ClaimOwnershipResult =
  | { ok: true; info: ProcessInfo }
  | { ok: false; reason: "not_found" | "already_owned" };

export type KillResult =
  | { ok: true; info: ProcessInfo }
  | { ok: false; info: ProcessInfo; reason: "not_found" | "timeout" | "error" };

export type WriteResult =
  | { ok: true }
  | {
      ok: false;
      reason: "not_found" | "process_exited" | "stdin_closed" | "write_error";
    };

export interface StartOptions {
  alertOnSuccess?: boolean;
  alertOnFailure?: boolean;
  alertOnKill?: boolean;
  logWatches?: LogWatch[];
}

export interface ProcessesDetails {
  action: ProcessAction;
  success: boolean;
  message: string;
  process?: ProcessInfo;
  processes?: ProcessInfo[];
  output?: { stdout: string[]; stderr: string[]; status: string };
  logFiles?: { stdoutFile: string; stderrFile: string };
  cleared?: number;
}

export interface ExecuteResult {
  content: Array<{ type: "text"; text: string }>;
  details: ProcessesDetails;
}
