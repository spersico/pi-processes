import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";

export type LogFileWatcherCallback = (
  lines: string[],
  source: "stdout" | "stderr",
) => void;

export interface LogFileWatcherOptions {
  /**
   * Raw mode: treat all lines as coming from this source.
   * When absent: combined mode — parse `1:`/`2:` prefixes to determine source.
   */
  source?: "stdout" | "stderr";
  intervalMs?: number;
}

export class LogFileWatcher {
  private interval: ReturnType<typeof setInterval> | null = null;
  private pos = 0;
  private pending = "";
  private readonly source: "stdout" | "stderr" | undefined;
  private readonly intervalMs: number;

  constructor(
    private readonly file: string,
    private readonly callback: LogFileWatcherCallback,
    options?: LogFileWatcherOptions,
  ) {
    this.source = options?.source;
    this.intervalMs = options?.intervalMs ?? 500;
  }

  /** Start watching from end-of-file (no replay of existing content). */
  start(): void {
    try {
      this.pos = statSync(this.file).size;
    } catch {
      this.pos = 0;
    }
    this.interval = setInterval(() => this.tick(), this.intervalMs);
  }

  stop(): void {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  /**
   * Do a final read pass and flush any incomplete partial line.
   * Call this when the underlying process closes to capture lines
   * that were written without a trailing newline.
   */
  flushPending(): void {
    this.tick(); // Read any remaining bytes from disk
    if (!this.pending) return;
    const line = this.pending;
    this.pending = "";
    this.dispatchLines([line]);
  }

  private dispatchLines(lines: string[]): void {
    if (this.source !== undefined) {
      this.callback(lines, this.source);
    } else {
      const stdoutLines: string[] = [];
      const stderrLines: string[] = [];
      for (const line of lines) {
        if (line.startsWith("2:")) {
          stderrLines.push(line.slice(2));
        } else {
          stdoutLines.push(line.startsWith("1:") ? line.slice(2) : line);
        }
      }
      if (stdoutLines.length > 0) this.callback(stdoutLines, "stdout");
      if (stderrLines.length > 0) this.callback(stderrLines, "stderr");
    }
  }

  private tick(): void {
    if (!existsSync(this.file)) return;

    try {
      const fd = openSync(this.file, "r");
      const CHUNK = 64 * 1024;
      const buf = Buffer.alloc(CHUNK);
      let newData = "";

      while (true) {
        const bytesRead = readSync(fd, buf, 0, CHUNK, this.pos);
        if (bytesRead === 0) break;
        this.pos += bytesRead;
        newData += buf.subarray(0, bytesRead).toString("utf-8");
      }
      closeSync(fd);

      if (!newData) return;

      const merged = this.pending + newData;
      const parts = merged.split(/\r?\n/);
      this.pending = parts[parts.length - 1] ?? "";
      const lines = parts.slice(0, -1);

      if (lines.length === 0) return;

      if (this.source !== undefined) {
        // Raw mode: all lines come from the specified source
        this.callback(lines, this.source);
      } else {
        // Combined mode: parse 1:/2: prefixes
        const stdoutLines: string[] = [];
        const stderrLines: string[] = [];
        for (const line of lines) {
          if (line.startsWith("2:")) {
            stderrLines.push(line.slice(2));
          } else {
            stdoutLines.push(line.startsWith("1:") ? line.slice(2) : line);
          }
        }
        if (stdoutLines.length > 0) this.callback(stdoutLines, "stdout");
        if (stderrLines.length > 0) this.callback(stderrLines, "stderr");
      }
    } catch {
      // Ignore read errors (file may be temporarily unavailable)
    }
  }
}
