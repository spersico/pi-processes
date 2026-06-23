// Uses node:child_process directly instead of pi.exec() because process
// management requires long-lived streaming processes with stdin/stdout piping
// and detached process groups, which pi.exec() does not support.
import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { isAbsolute } from "node:path";

interface ResolveShellExecutableOptions {
  configuredShell?: string;
  knownPaths: string[];
}

const DEFAULT_KNOWN_SHELL_PATHS = [
  "/run/current-system/sw/bin/bash",
  "/bin/bash",
  "/usr/bin/bash",
  "/usr/local/bin/bash",
];

function isExistingAbsolutePath(shell: string | undefined): shell is string {
  return typeof shell === "string" && isAbsolute(shell) && existsSync(shell);
}

export function resolveShellExecutable({
  configuredShell,
  knownPaths,
}: ResolveShellExecutableOptions): string {
  if (isExistingAbsolutePath(configuredShell)) {
    return configuredShell;
  }

  for (const path of knownPaths) {
    if (isExistingAbsolutePath(path)) {
      return path;
    }
  }

  throw new Error(
    "Unable to resolve shell executable. Checked configured shell and known shell paths.",
  );
}

export function spawnCommand(
  command: string,
  cwd: string,
  stdoutFile: string,
  stderrFile: string,
  configuredShell?: string,
): ChildProcess {
  const shellExecutable = resolveShellExecutable({
    configuredShell,
    knownPaths: DEFAULT_KNOWN_SHELL_PATHS,
  });

  // Open log files as fds so the child writes directly to disk.
  // This eliminates SIGPIPE: pi can exit without closing any read-end
  // pipes that the child depends on for stdout/stderr.
  const stdoutFd = openSync(stdoutFile, "a");
  const stderrFd = openSync(stderrFile, "a");

  const child = spawn(shellExecutable, ["-lc", command], {
    cwd,
    env: process.env,
    stdio: ["pipe", stdoutFd, stderrFd],
    detached: true,
  });

  // Parent closes its copy; child has inherited them.
  closeSync(stdoutFd);
  closeSync(stderrFd);

  return child;
}
