/**
 * Check if a process group is still alive.
 * Uses signal 0 to test existence without actually sending a signal.
 */
export function isProcessGroupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    // EPERM: exists, but we can't signal it
    return err.code === "EPERM";
  }
}

/**
 * Send a signal to an entire process group.
 * Negative PID targets the process group.
 */
export function killProcessGroup(pgid: number, signal: NodeJS.Signals): void {
  process.kill(-pgid, signal);
}

/**
 * Check if a single process (by PID) is still alive.
 * Used to detect whether the Pi process that owned a session is still running.
 */
export function isProcessAlive(pid: number): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    // EPERM: process exists but we can't signal it — still alive
    return err.code === "EPERM";
  }
}
