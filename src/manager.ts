import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { appendFileSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";

import {
  type ClaimOwnershipResult,
  type KillResult,
  LIVE_STATUSES,
  type LogWatch,
  type LogWatchStream,
  type ManagerEvent,
  type ProcessInfo,
  type ProcessStatus,
  type StartOptions,
  type WatchAddResult,
  type WatchEntry,
  type WatchMutateResult,
  type WriteResult,
} from "./constants";
import { loadFromDisk, saveToDisk } from "./persistence";
import { isProcessAlive, isProcessGroupAlive, killProcessGroup } from "./utils";
import { spawnCommand } from "./utils/command-executor";
import { LogFileWatcher } from "./utils/log-file-watcher";

const DEFAULT_REGISTRY_PATH = join(
  homedir(),
  ".pi/agent/extensions/process-current.json",
);

interface ResolvedWatch {
  index: number;
  pattern: string;
  regex: RegExp;
  stream: LogWatchStream;
  repeat: boolean;
  fired: boolean;
  sessionId?: string;
}

interface ManagedProcess extends ProcessInfo {
  process: ChildProcess | null;
  stdin: Writable | null;
  stdinClosed: boolean;
  lastSignalSent: NodeJS.Signals | null;
  combinedFile: string;
  stdoutPendingLine: string;
  stderrPendingLine: string;
  watches: ResolvedWatch[];
  fileWatchers: LogFileWatcher[];
}

interface ProcessManagerOptions {
  getConfiguredShellPath?: () => string | undefined;
  registryPath?: string;
}

export class ProcessManager {
  private processes: Map<string, ManagedProcess> = new Map();
  private counter = 0;
  private logDir: string;
  private events = new EventEmitter();
  private watcher: ReturnType<typeof setInterval> | null = null;
  private getConfiguredShellPath: () => string | undefined;
  private registryPath: string;
  private sessionId = "unknown";
  private ownerPiPid = 0;

  private lastOutputEmitAt: Map<string, number> = new Map();
  private pendingOutputEmit: Map<string, NodeJS.Timeout> = new Map();

  constructor(options?: ProcessManagerOptions) {
    this.logDir = join(tmpdir(), `pi-processes-${Date.now()}`);
    mkdirSync(this.logDir, { recursive: true });
    this.getConfiguredShellPath =
      options?.getConfiguredShellPath ?? (() => undefined);
    this.registryPath = options?.registryPath ?? DEFAULT_REGISTRY_PATH;
  }

  /**
   * Set the current session identity. Call once from session_start before restoreFromDisk.
   * Triggers background orphan auto-claim via setImmediate.
   */
  setSessionId(id: string): void {
    this.sessionId = id;
    this.ownerPiPid = process.pid;
  }

  getSessionId(): string {
    return this.sessionId;
  }

  /**
   * Claim ownership of a process. The current session becomes the owner.
   * Use to take over orphaned processes from a dead session.
   */
  claimOwnership(id: string): ClaimOwnershipResult {
    const managed = this.processes.get(id);
    if (!managed) return { ok: false, reason: "not_found" };
    if (managed.sessionId === this.sessionId)
      return { ok: false, reason: "already_owned" };
    managed.sessionId = this.sessionId;
    managed.ownerPiPid = this.ownerPiPid;
    managed.lastUpdatedAt = Date.now();
    this.persistToDisk();
    return { ok: true, info: this.toProcessInfo(managed) };
  }

  /**
   * Auto-claim processes whose owner Pi process is dead (orphaned).
   * Fast and synchronous — safe to call in session_start.
   * Returns the number of processes claimed.
   */
  autoClaimOrphans(): number {
    let claimed = 0;
    for (const managed of this.processes.values()) {
      if (managed.sessionId === this.sessionId) continue;
      // ownerPiPid === 0 means legacy data with no liveness tracking — treat as orphaned
      if (isProcessAlive(managed.ownerPiPid)) continue;
      managed.sessionId = this.sessionId;
      managed.ownerPiPid = this.ownerPiPid;
      managed.lastUpdatedAt = Date.now();
      claimed++;
    }
    if (claimed > 0) this.persistToDisk();
    return claimed;
  }

  onEvent(listener: (event: ManagerEvent) => void): () => void {
    this.events.on("event", listener);
    return () => this.events.off("event", listener);
  }

  private emit(event: ManagerEvent): void {
    this.events.emit("event", event);
  }

  private notifyOutputChanged(id: string): void {
    const now = Date.now();
    const lastEmit = this.lastOutputEmitAt.get(id) ?? 0;
    const elapsed = now - lastEmit;

    if (elapsed >= 100) {
      this.lastOutputEmitAt.set(id, now);
      this.emit({ type: "process_output_changed", id });
      return;
    }

    if (!this.pendingOutputEmit.has(id)) {
      const delay = 100 - elapsed;
      const timeout = setTimeout(() => {
        this.pendingOutputEmit.delete(id);
        if (!this.processes.has(id)) return;
        this.lastOutputEmitAt.set(id, Date.now());
        this.emit({ type: "process_output_changed", id });
      }, delay);
      this.pendingOutputEmit.set(id, timeout);
    }
  }

  private flushPendingOutputChanged(id: string): void {
    const timeout = this.pendingOutputEmit.get(id);
    if (!timeout) return;
    clearTimeout(timeout);
    this.pendingOutputEmit.delete(id);
    this.lastOutputEmitAt.set(id, Date.now());
    this.emit({ type: "process_output_changed", id });
  }

  private clearOutputChangedState(id: string): void {
    const timeout = this.pendingOutputEmit.get(id);
    if (timeout) clearTimeout(timeout);
    this.pendingOutputEmit.delete(id);
    this.lastOutputEmitAt.delete(id);
  }

  private transition(managed: ManagedProcess, next: ProcessStatus): void {
    if (managed.status === next) return;
    // Terminal states are irreversible — never transition out of exited/killed
    if (managed.status === "exited" || managed.status === "killed") return;
    managed.status = next;
    managed.lastUpdatedAt = Date.now();

    if (next === "exited" || next === "killed") {
      this.emit({ type: "process_ended", info: this.toProcessInfo(managed) });
    }

    this.persistToDisk();
    this.ensureWatcherRunning();
    this.stopWatcherIfIdle();
  }

  private ensureWatcherRunning(): void {
    if (this.watcher) return;
    if (!this.hasAliveishProcesses()) return;

    this.watcher = setInterval(() => {
      this.livenessTick();
    }, 5000);
  }

  private stopWatcherIfIdle(): void {
    if (!this.watcher) return;
    if (this.hasAliveishProcesses()) return;

    clearInterval(this.watcher);
    this.watcher = null;
  }

  private hasAliveishProcesses(): boolean {
    for (const p of this.processes.values()) {
      if (LIVE_STATUSES.has(p.status)) return true;
    }
    return false;
  }

  private livenessTick(): void {
    for (const managed of this.processes.values()) {
      if (!LIVE_STATUSES.has(managed.status)) continue;
      if (!managed.pid || managed.pid <= 0) continue;

      const alive = isProcessGroupAlive(managed.pid);
      if (alive) continue;

      if (!managed.endTime) {
        managed.endTime = Date.now();
      }

      this.flushPendingOutputChanged(managed.id);
      this.flushPendingLines(managed);

      managed.success = false;
      managed.exitCode = null;
      // Use "killed" whenever a signal was sent (including from kill() before
      // lastSignalSent could be set) OR when the process was in "terminating"
      // state (meaning kill() had already been called).
      if (
        managed.lastSignalSent ||
        managed.status === "terminating" ||
        managed.status === "terminate_timeout"
      ) {
        this.transition(managed, "killed");
      } else {
        this.transition(managed, "exited");
      }
    }
  }

  start(
    name: string,
    command: string,
    cwd: string,
    options?: StartOptions,
  ): ProcessInfo {
    const resolvedWatches = this.resolveLogWatches(options?.logWatches);
    const id = `proc_${++this.counter}`;
    const stdoutFile = join(this.logDir, `${id}-stdout.log`);
    const stderrFile = join(this.logDir, `${id}-stderr.log`);
    const combinedFile = join(this.logDir, `${id}-combined.log`);

    // Create empty log files before spawning
    appendFileSync(stdoutFile, "");
    appendFileSync(stderrFile, "");
    appendFileSync(combinedFile, "");

    const child = spawnCommand(
      command,
      cwd,
      stdoutFile,
      stderrFile,
      this.getConfiguredShellPath(),
    );

    child.unref();

    const managed: ManagedProcess = {
      id,
      name,
      pid: child.pid ?? -1,
      command,
      cwd,
      startTime: Date.now(),
      endTime: null,
      status: "running",
      exitCode: null,
      success: null,
      stdoutFile,
      stderrFile,
      combinedFile,
      alertOnSuccess: options?.alertOnSuccess ?? false,
      alertOnFailure: options?.alertOnFailure ?? true,
      alertOnKill: options?.alertOnKill ?? false,
      sessionId: this.sessionId,
      ownerPiPid: this.ownerPiPid,
      lastUpdatedAt: Date.now(),
      owned: true,
      process: child,
      stdin: child.stdin,
      stdinClosed: false,
      lastSignalSent: null,
      stdoutPendingLine: "",
      stderrPendingLine: "",
      watches: resolvedWatches,
      fileWatchers: [],
    };

    this.processes.set(id, managed);

    if (!child.pid) {
      try {
        appendFileSync(stderrFile, "Spawn error: missing pid\n");
      } catch {
        // Ignore
      }
      managed.exitCode = -1;
      managed.success = false;
      managed.endTime = Date.now();
      this.transition(managed, "exited");
      return this.toProcessInfo(managed);
    }

    // With fd-based stdio, child.stdout and child.stderr are null.
    // Output is read via file watchers polling the log files.
    this.startFileWatchersForProcess(managed);

    child.on("close", (code, signal) => {
      if (managed.endTime) return;

      managed.exitCode = code;
      managed.endTime = Date.now();
      managed.success = code === 0;

      // Flush any incomplete partial line (no trailing newline) from file watchers
      for (const watcher of managed.fileWatchers) {
        watcher.flushPending();
      }

      this.flushPendingOutputChanged(id);
      this.flushPendingLines(managed);

      if (signal) {
        this.transition(managed, "killed");
      } else {
        this.transition(managed, "exited");
      }
    });

    child.on("error", (err) => {
      try {
        appendFileSync(stderrFile, `Process error: ${err.message}\n`);
      } catch {
        // Ignore
      }

      if (!managed.endTime) {
        managed.exitCode = -1;
        managed.success = false;
        managed.endTime = Date.now();
        this.flushPendingOutputChanged(id);
        this.flushPendingLines(managed);
        this.transition(managed, "exited");
      }
    });

    this.emit({ type: "process_started", info: this.toProcessInfo(managed) });
    this.ensureWatcherRunning();
    this.persistToDisk();

    return this.toProcessInfo(managed);
  }

  /** Restore processes from the persisted registry. Returns number of restored entries. */
  restoreFromDisk(): number {
    const persisted = loadFromDisk(this.registryPath);
    if (!persisted || persisted.length === 0) return 0;

    // Derive counter from max numeric suffix to avoid ID collisions
    let maxCounter = this.counter;
    for (const p of persisted) {
      const match = /^proc_(\d+)$/.exec(p.id);
      if (match) {
        const n = parseInt(match[1], 10);
        if (n > maxCounter) maxCounter = n;
      }
    }
    this.counter = maxCounter;

    let restoredCount = 0;

    for (const p of persisted) {
      if (this.processes.has(p.id)) continue; // already in memory

      const wasLive = LIVE_STATUSES.has(p.status);
      const alive = wasLive ? isProcessGroupAlive(p.pid) : false;
      const status: ProcessStatus = alive
        ? p.status
        : wasLive
          ? "exited"
          : p.status;

      // Derive combinedFile from stdoutFile path (not persisted)
      const combinedFile = p.stdoutFile.replace(
        /-stdout\.log$/,
        "-combined.log",
      );

      // Reconstruct resolved watches from persisted WatchEntry data
      const watches: ResolvedWatch[] = [];
      if (p.logWatches) {
        for (const w of p.logWatches) {
          try {
            watches.push({
              index: w.index,
              pattern: w.pattern,
              regex: new RegExp(w.pattern),
              stream: w.stream ?? "both",
              repeat: w.repeat ?? false,
              fired: w.fired ?? false,
              sessionId: w.sessionId,
            });
          } catch {
            // Skip watches with invalid patterns (shouldn't happen)
          }
        }
      }

      const managed: ManagedProcess = {
        id: p.id,
        name: p.name,
        pid: p.pid,
        command: p.command,
        cwd: p.cwd,
        startTime: p.startTime,
        endTime:
          p.endTime !== null
            ? p.endTime
            : wasLive && !alive
              ? Date.now()
              : null,
        status,
        exitCode: wasLive && !alive ? null : p.exitCode,
        success: wasLive && !alive ? null : p.success,
        stdoutFile: p.stdoutFile,
        stderrFile: p.stderrFile,
        combinedFile,
        alertOnSuccess: p.alertOnSuccess,
        alertOnFailure: p.alertOnFailure,
        alertOnKill: p.alertOnKill,
        sessionId: p.sessionId ?? "unknown",
        ownerPiPid: p.ownerPiPid ?? 0,
        lastUpdatedAt: p.lastUpdatedAt ?? Date.now(),
        owned: false, // recomputed in toProcessInfo
        process: null,
        stdin: null,
        stdinClosed: true,
        lastSignalSent: null,
        stdoutPendingLine: "",
        stderrPendingLine: "",
        watches,
        fileWatchers: [],
      };

      this.processes.set(p.id, managed);
      restoredCount++;

      if (alive) {
        this.startFileWatchersForProcess(managed);
        this.ensureWatcherRunning();
      }
    }

    // Persist updated state (dead processes now marked "exited")
    if (restoredCount > 0) {
      this.persistToDisk();
    }

    // Return only the number of live (running/terminating) restored processes.
    // Dead processes are silently restored for list/logs access but don't
    // warrant a "restored" notification.
    return Array.from(this.processes.values()).filter((p) =>
      LIVE_STATUSES.has(p.status),
    ).length;
  }

  list(): ProcessInfo[] {
    return Array.from(this.processes.values())
      .map((p) => this.toProcessInfo(p))
      .reverse();
  }

  get(id: string): ProcessInfo | null {
    const managed = this.processes.get(id);
    return managed ? this.toProcessInfo(managed) : null;
  }

  getOutput(
    id: string,
    tailLines = 100,
  ): { stdout: string[]; stderr: string[]; status: string } | null {
    const managed = this.processes.get(id);
    if (!managed) return null;

    return {
      stdout: this.readTailLines(managed.stdoutFile, tailLines),
      stderr: this.readTailLines(managed.stderrFile, tailLines),
      status: managed.status,
    };
  }

  getCombinedOutput(
    id: string,
    tailLines = 100,
  ): { type: "stdout" | "stderr"; text: string }[] | null {
    const managed = this.processes.get(id);
    if (!managed) return null;

    const rawLines = this.readTailLines(managed.combinedFile, tailLines);
    return rawLines.map((line) => {
      if (line.startsWith("2:")) {
        return { type: "stderr", text: line.slice(2) };
      }
      return {
        type: "stdout",
        text: line.startsWith("1:") ? line.slice(2) : line,
      };
    });
  }

  getFullOutput(id: string): { stdout: string; stderr: string } | null {
    const managed = this.processes.get(id);
    if (!managed) return null;

    try {
      return {
        stdout: readFileSync(managed.stdoutFile, "utf-8"),
        stderr: readFileSync(managed.stderrFile, "utf-8"),
      };
    } catch {
      return { stdout: "", stderr: "" };
    }
  }

  getLogFiles(
    id: string,
  ): { stdoutFile: string; stderrFile: string; combinedFile: string } | null {
    const managed = this.processes.get(id);
    if (!managed) return null;
    return {
      stdoutFile: managed.stdoutFile,
      stderrFile: managed.stderrFile,
      combinedFile: managed.combinedFile,
    };
  }

  async kill(
    id: string,
    opts?: { signal?: NodeJS.Signals; timeoutMs?: number },
  ): Promise<KillResult> {
    const managed = this.processes.get(id);
    if (!managed) {
      return {
        ok: false,
        info: {
          id,
          name: "(unknown)",
          pid: -1,
          command: "",
          cwd: "",
          startTime: 0,
          endTime: null,
          status: "exited",
          exitCode: null,
          success: false,
          stdoutFile: "",
          stderrFile: "",
          alertOnSuccess: false,
          alertOnFailure: true,
          alertOnKill: false,
          sessionId: "unknown",
          ownerPiPid: 0,
          lastUpdatedAt: 0,
          owned: false,
        },
        reason: "not_found",
      };
    }

    const signal = opts?.signal ?? "SIGTERM";
    const timeoutMs = opts?.timeoutMs ?? 3000;

    managed.alertOnKill = false;

    if (!LIVE_STATUSES.has(managed.status)) {
      return { ok: true, info: this.toProcessInfo(managed) };
    }

    this.transition(managed, "terminating");

    try {
      killProcessGroup(managed.pid, signal);
      managed.lastSignalSent = signal;
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== "EPERM") {
        return {
          ok: false,
          info: this.toProcessInfo(managed),
          reason: "error",
        };
      }
    }

    const graceMs = signal === "SIGKILL" ? 200 : timeoutMs;

    await new Promise((r) => setTimeout(r, graceMs));

    const alive = isProcessGroupAlive(managed.pid);

    if (alive) {
      this.transition(managed, "terminate_timeout");
      return {
        ok: false,
        info: this.toProcessInfo(managed),
        reason: "timeout",
      };
    }

    if (!managed.endTime) {
      managed.endTime = Date.now();
      managed.exitCode = null;
      managed.success = false;
    }

    this.flushPendingOutputChanged(id);
    this.flushPendingLines(managed);
    this.transition(managed, "killed");
    return { ok: true, info: this.toProcessInfo(managed) };
  }

  writeToStdin(
    id: string,
    data: string,
    opts?: { end?: boolean },
  ): WriteResult {
    const managed = this.processes.get(id);
    if (!managed) {
      return { ok: false, reason: "not_found" };
    }

    if (!LIVE_STATUSES.has(managed.status)) {
      return { ok: false, reason: "process_exited" };
    }

    if (managed.stdinClosed || !managed.stdin) {
      return { ok: false, reason: "stdin_closed" };
    }

    try {
      managed.stdin.write(data);

      if (opts?.end) {
        managed.stdin.end();
        managed.stdinClosed = true;
      }

      return { ok: true };
    } catch {
      return { ok: false, reason: "write_error" };
    }
  }

  clearFinished(): number {
    let cleared = 0;
    for (const [id, managed] of this.processes) {
      if (LIVE_STATUSES.has(managed.status)) continue;

      // Log files are intentionally NOT deleted — they survive for restore
      this.stopFileWatchersForProcess(managed);
      this.clearOutputChangedState(id);
      this.processes.delete(id);
      cleared++;
    }

    if (cleared > 0) {
      this.emit({ type: "processes_changed" });
      this.persistToDisk();
    }

    this.stopWatcherIfIdle();
    return cleared;
  }

  shutdownKillAll(): void {
    for (const p of this.processes.values()) {
      if (!LIVE_STATUSES.has(p.status)) continue;
      try {
        killProcessGroup(p.pid, "SIGKILL");
      } catch {
        // Ignore - process may already be dead
      }
    }
  }

  stopWatcher(): void {
    if (this.watcher) {
      clearInterval(this.watcher);
      this.watcher = null;
    }
    this.stopAllFileWatchers();
  }

  stopAllFileWatchers(): void {
    for (const managed of this.processes.values()) {
      this.stopFileWatchersForProcess(managed);
    }
  }

  /**
   * Remove all 'close' and 'error' listeners from live child processes.
   * Call this on session_shutdown so the old manager instance goes silent
   * after the extension is reloaded into a new session — preventing the old
   * manager's child.on('close') from double-firing process_ended events
   * alongside the new session's liveness tick.
   */
  detachChildren(): void {
    for (const managed of this.processes.values()) {
      if (managed.process) {
        managed.process.removeAllListeners("close");
        managed.process.removeAllListeners("error");
      }
    }
  }

  cleanup(): void {
    this.stopWatcher();

    for (const timeout of this.pendingOutputEmit.values()) {
      clearTimeout(timeout);
    }
    this.pendingOutputEmit.clear();
    this.lastOutputEmitAt.clear();

    for (const p of this.processes.values()) {
      if (!LIVE_STATUSES.has(p.status)) continue;
      try {
        killProcessGroup(p.pid, "SIGKILL");
      } catch {
        // Ignore
      }
    }

    // Log dir intentionally NOT deleted — log files must survive across pi sessions
  }

  getFileSize(id: string): { stdout: number; stderr: number } | null {
    const managed = this.processes.get(id);
    if (!managed) return null;

    try {
      return {
        stdout: statSync(managed.stdoutFile).size,
        stderr: statSync(managed.stderrFile).size,
      };
    } catch {
      return { stdout: 0, stderr: 0 };
    }
  }

  // ─── Watch CRUD ───────────────────────────────────────────────────────────

  addWatch(
    id: string,
    watch: LogWatch & { sessionId?: string },
  ): WatchAddResult {
    const managed = this.processes.get(id);
    if (!managed) return { ok: false, reason: "process_not_found" };

    if (!LIVE_STATUSES.has(managed.status)) {
      return { ok: false, reason: "process_not_running" };
    }

    const pattern = watch.pattern?.trim();
    if (!pattern) return { ok: false, reason: "missing_pattern" };

    let regex: RegExp;
    try {
      regex = new RegExp(pattern);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "invalid regular expression";
      return { ok: false, reason: `invalid_pattern: ${msg}` };
    }

    const stream = watch.stream ?? "both";
    const index = managed.watches.length;

    managed.watches.push({
      index,
      pattern,
      regex,
      stream,
      repeat: watch.repeat ?? false,
      fired: false,
      sessionId: watch.sessionId,
    });

    this.persistToDisk();
    return { ok: true, index };
  }

  removeWatch(id: string, watchIndex: number): WatchMutateResult {
    const managed = this.processes.get(id);
    if (!managed) return { ok: false, reason: "process_not_found" };

    if (watchIndex < 0 || watchIndex >= managed.watches.length) {
      return { ok: false, reason: "invalid_index" };
    }

    managed.watches.splice(watchIndex, 1);

    // Re-index remaining watches
    for (let i = watchIndex; i < managed.watches.length; i++) {
      managed.watches[i].index = i;
    }

    this.persistToDisk();
    return { ok: true };
  }

  updateWatch(
    id: string,
    watchIndex: number,
    patch: Partial<Pick<LogWatch, "stream" | "repeat">>,
  ): WatchMutateResult {
    const managed = this.processes.get(id);
    if (!managed) return { ok: false, reason: "process_not_found" };

    const watch = managed.watches[watchIndex];
    if (!watch) return { ok: false, reason: "invalid_index" };

    if (patch.stream !== undefined) {
      const s = patch.stream;
      if (s !== "stdout" && s !== "stderr" && s !== "both") {
        return { ok: false, reason: "invalid_stream" };
      }
      watch.stream = s;
    }

    if (patch.repeat !== undefined) {
      watch.repeat = patch.repeat;
    }

    this.persistToDisk();
    return { ok: true };
  }

  getWatches(id: string): WatchEntry[] | null {
    const managed = this.processes.get(id);
    if (!managed) return null;

    return managed.watches.map((w) => ({
      index: w.index,
      pattern: w.pattern,
      stream: w.stream,
      repeat: w.repeat,
      fired: w.fired,
      sessionId: w.sessionId,
    }));
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  private startFileWatchersForProcess(managed: ManagedProcess): void {
    const stdoutWatcher = new LogFileWatcher(
      managed.stdoutFile,
      (lines, source) => this.handleWatcherLines(managed.id, lines, source),
      { source: "stdout" },
    );
    const stderrWatcher = new LogFileWatcher(
      managed.stderrFile,
      (lines, source) => this.handleWatcherLines(managed.id, lines, source),
      { source: "stderr" },
    );
    stdoutWatcher.start();
    stderrWatcher.start();
    managed.fileWatchers = [stdoutWatcher, stderrWatcher];
  }

  private stopFileWatchersForProcess(managed: ManagedProcess): void {
    for (const watcher of managed.fileWatchers) {
      watcher.stop();
    }
    managed.fileWatchers = [];
  }

  private handleWatcherLines(
    id: string,
    lines: string[],
    source: "stdout" | "stderr",
  ): void {
    const managed = this.processes.get(id);
    if (!managed) return;

    try {
      const prefix = source === "stdout" ? "1:" : "2:";
      const tagged = lines.map((line) => `${prefix}${line}\n`).join("");
      if (tagged) appendFileSync(managed.combinedFile, tagged);
    } catch {
      // Ignore
    }

    this.matchWatches(managed, source, lines);
    this.notifyOutputChanged(id);
  }

  private persistToDisk(): void {
    try {
      const owned = Array.from(this.processes.values())
        .filter((p) => p.sessionId === this.sessionId)
        .map((p) => this.toProcessInfo(p));
      saveToDisk(owned, this.registryPath, this.sessionId);
    } catch {
      // Persistence failures must not crash the manager
    }
  }

  private resolveLogWatches(input?: LogWatch[]): ResolvedWatch[] {
    if (!input || input.length === 0) return [];

    return input.map((watch, index) => {
      const pattern = watch.pattern?.trim();
      if (!pattern) {
        throw new Error(`logWatches[${index}].pattern is required`);
      }

      let regex: RegExp;
      try {
        regex = new RegExp(pattern);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "invalid regular expression";
        throw new Error(
          `Invalid log watch pattern at logWatches[${index}]: ${message}`,
        );
      }

      const stream = watch.stream ?? "both";
      if (stream !== "stdout" && stream !== "stderr" && stream !== "both") {
        throw new Error(
          `Invalid logWatches[${index}].stream: ${stream}. Expected stdout, stderr, or both`,
        );
      }

      return {
        index,
        pattern,
        regex,
        stream,
        repeat: watch.repeat ?? false,
        fired: false,
      };
    });
  }

  private flushPendingLines(managed: ManagedProcess): void {
    // With fd-based stdio, stdoutPendingLine/stderrPendingLine are always "".
    // This method is retained for backward compatibility.
    if (managed.stdoutPendingLine) {
      try {
        appendFileSync(
          managed.combinedFile,
          `1:${managed.stdoutPendingLine}\n`,
        );
      } catch {
        // Ignore
      }
      this.matchWatches(managed, "stdout", [managed.stdoutPendingLine]);
      managed.stdoutPendingLine = "";
    }

    if (managed.stderrPendingLine) {
      try {
        appendFileSync(
          managed.combinedFile,
          `2:${managed.stderrPendingLine}\n`,
        );
      } catch {
        // Ignore
      }
      this.matchWatches(managed, "stderr", [managed.stderrPendingLine]);
      managed.stderrPendingLine = "";
    }
  }

  private matchWatches(
    managed: ManagedProcess,
    source: "stdout" | "stderr",
    lines: string[],
  ): void {
    if (managed.watches.length === 0 || lines.length === 0) return;

    for (const line of lines) {
      for (const watch of managed.watches) {
        if (!watch.repeat && watch.fired) continue;
        if (watch.stream !== "both" && watch.stream !== source) continue;

        if (!watch.regex.test(line)) continue;

        watch.fired = true;
        // Only persist for one-shot watches — fired=true is what silences them.
        // Repeat watches fire regardless of fired state, so no need to persist.
        if (!watch.repeat) this.persistToDisk();

        this.emit({
          type: "process_watch_matched",
          match: {
            processId: managed.id,
            processName: managed.name,
            processCommand: managed.command,
            source,
            line,
            owned: managed.sessionId === this.sessionId,
            watch: {
              index: watch.index,
              pattern: watch.pattern,
              stream: watch.stream,
              repeat: watch.repeat,
            },
          },
        });
      }
    }
  }

  private readTailLines(filePath: string, lines: number): string[] {
    try {
      const content = readFileSync(filePath, "utf-8");
      const allLines = content.split("\n");
      if (allLines.length > 0 && allLines[allLines.length - 1] === "") {
        allLines.pop();
      }
      return allLines.slice(-lines);
    } catch {
      return [];
    }
  }

  private toProcessInfo(managed: ManagedProcess): ProcessInfo {
    return {
      id: managed.id,
      name: managed.name,
      pid: managed.pid,
      command: managed.command,
      cwd: managed.cwd,
      startTime: managed.startTime,
      endTime: managed.endTime,
      status: managed.status,
      exitCode: managed.exitCode,
      success: managed.success,
      stdoutFile: managed.stdoutFile,
      stderrFile: managed.stderrFile,
      alertOnSuccess: managed.alertOnSuccess,
      alertOnFailure: managed.alertOnFailure,
      alertOnKill: managed.alertOnKill,
      sessionId: managed.sessionId,
      ownerPiPid: managed.ownerPiPid,
      lastUpdatedAt: managed.lastUpdatedAt,
      owned: managed.sessionId === this.sessionId,
      logWatches:
        managed.watches.length > 0
          ? managed.watches.map((w) => ({
              index: w.index,
              pattern: w.pattern,
              stream: w.stream,
              repeat: w.repeat,
              fired: w.fired,
              sessionId: w.sessionId,
            }))
          : undefined,
    };
  }
}

export type {
  ClaimOwnershipResult,
  KillResult,
  ManagerEvent,
  ProcessInfo,
  ProcessStatus,
  WatchAddResult,
  WatchEntry,
  WatchMutateResult,
  WriteResult,
};
