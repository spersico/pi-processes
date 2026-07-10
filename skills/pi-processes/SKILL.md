---
name: pi-processes
description: Manage long-running commands in the background with the process tool. Use when a task needs a dev server, test watcher, build watcher, local API, or log tail to keep running while the conversation continues.
---

# pi-processes

Use this skill when work needs a long-running command to stay alive while Pi continues with other steps.

## Prefer this workflow

- Use the `process` tool for long-running commands.
- Avoid shell background patterns when the process tool fits.
- Give processes stable, clear names.
- Continue the task after starting a process instead of waiting on it.
- Inspect output or log files only when needed.
- Kill and clear processes when they are no longer useful.
- **Never use `bash` to kill or signal a process started via the `process` tool.** Use `process kill <id>` only — bash kill races the tool's state tracking and causes double notifications.

## Good fits

- `pnpm dev`
- `npm run server`
- `pnpm test --watch`
- `tail -f <logfile>`
- local preview or build watchers

## Typical flow

1. Start the long-running command with a clear name.
2. Continue the main task.
3. Inspect `output` or `logs` if something needs attention.
4. Use alert flags when success or failure should trigger a follow-up turn.
5. Kill and clear the process when done.

## Notes

- Users can inspect and manage running processes from `/ps`.
- Use `write` when a process expects stdin input.
- Use `watch_add` to add a runtime log watch to a running process without restarting it.
- Use `watch_list`/`watch_remove`/`watch_update` to manage watches on a running process.
- Use `output` for a quick tail and `logs` when the full log files are more useful.

## Session ownership

- Every process is owned by the session that started it.
- `list` shows **all** processes across sessions with a clear `[OWNER]` or `[observer: SESSION]` badge.
- Only the **owner** session receives alerts (`alertOnSuccess`, `alertOnFailure`, `alertOnKill`, log watch matches).
- Only the **owner** can `kill` a process. Observers must `claim_ownership` first.
- Use `claim_ownership` (requires `id`) to take over a process from another or dead session. This makes the current session the owner and enables alerts and kill.
- On startup, orphaned processes (whose original Pi process has died) are **automatically claimed** by the new session. A `/resume <name>` auto-reclaims all processes previously owned by that session name with no action needed.
