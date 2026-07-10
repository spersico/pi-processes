import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { ProcessInfo, ProcessStatus } from "../../constants";

const STATUS_WIDGET_PREFIX = "processes: ";
const PROCESS_SEPARATOR = " | ";
const DEFAULT_MAX_WIDTH = 200;
const MAX_PROCESS_NAME_WIDTH = 20;
const TRUNCATED_PROCESS_NAME_WIDTH = 17;

function isLiveStatus(status: ProcessStatus): boolean {
  return (
    status === "running" ||
    status === "terminating" ||
    status === "terminate_timeout"
  );
}

function truncateProcessName(name: string): string {
  return name.length > MAX_PROCESS_NAME_WIDTH
    ? `${name.slice(0, TRUNCATED_PROCESS_NAME_WIDTH)}...`
    : name;
}

function formatProcessStatus(
  proc: ProcessInfo,
  theme: ExtensionContext["ui"]["theme"],
): string {
  const name = truncateProcessName(proc.name);

  switch (proc.status) {
    case "running":
      return `${theme.fg("accent", name)} ${theme.fg("dim", "running")}`;
    case "terminating":
      return `${theme.fg("warning", name)} ${theme.fg("dim", "terminating")}`;
    case "terminate_timeout":
      return `${theme.fg("error", name)} ${theme.fg("error", "terminate_timeout")}`;
    case "killed":
      return `${theme.fg("warning", name)} ${theme.fg("dim", "killed")}`;
    case "exited":
      if (proc.success) {
        return `${theme.fg("dim", name)} ${theme.fg("success", "done")}`;
      }
      return `${theme.fg("error", name)} ${theme.fg("error", `exit(${proc.exitCode ?? "?"})`)}`;
    default:
      return `${theme.fg("dim", name)} ${theme.fg("dim", proc.status)}`;
  }
}

function sortFinishedByMostRecentEnd(
  first: ProcessInfo,
  second: ProcessInfo,
): number {
  return (second.endTime ?? 0) - (first.endTime ?? 0);
}

function getStatusWidgetProcesses(processes: ProcessInfo[]): ProcessInfo[] {
  // The status bar is session-local chrome. Other sessions' processes still show
  // in /ps list, but the always-visible bottom bar should not be noisy by default.
  const ownedProcesses = processes.filter((process) => process.owned);
  const liveProcesses = ownedProcesses.filter((process) =>
    isLiveStatus(process.status),
  );
  const finishedProcesses = ownedProcesses
    .filter((process) => !isLiveStatus(process.status))
    .sort(sortFinishedByMostRecentEnd);

  // Preserve manager/list order for live processes so running commands do not
  // jump around while output arrives; only finished entries are recency-sorted.
  return [...liveProcesses, ...finishedProcesses];
}

function buildVisibleProcessParts(
  processes: ProcessInfo[],
  theme: ExtensionContext["ui"]["theme"],
  maxWidth: number,
): string[] {
  const prefixWidth = visibleWidth(theme.fg("dim", STATUS_WIDGET_PREFIX));
  const separator = theme.fg("dim", PROCESS_SEPARATOR);
  const separatorWidth = visibleWidth(separator);
  const parts: string[] = [];
  let currentWidth = prefixWidth;

  for (const process of processes) {
    const formattedProcess = formatProcessStatus(process, theme);
    const processWidth = visibleWidth(formattedProcess);
    const precedingSeparatorWidth = parts.length > 0 ? separatorWidth : 0;
    const remainingCountAfterThisProcess = processes.length - parts.length - 1;

    // Reserve space for "+N more" while deciding whether the current process fits.
    // This avoids rendering a line that only fits before the hidden-count suffix is added.
    const suffixWidth =
      remainingCountAfterThisProcess > 0
        ? separatorWidth +
          visibleWidth(`+${remainingCountAfterThisProcess} more`)
        : 0;

    if (
      currentWidth + precedingSeparatorWidth + processWidth + suffixWidth >
        maxWidth &&
      parts.length > 0
    ) {
      const hiddenCount = processes.length - parts.length;
      parts.push(theme.fg("dim", `+${hiddenCount} more`));
      break;
    }

    parts.push(formattedProcess);
    currentWidth += precedingSeparatorWidth + processWidth;
  }

  return parts;
}

export function renderStatusWidget(
  processes: ProcessInfo[],
  theme: ExtensionContext["ui"]["theme"],
  maxWidth?: number,
): string[] {
  const statusProcesses = getStatusWidgetProcesses(processes);
  if (statusProcesses.length === 0) return [];

  const effectiveMaxWidth = maxWidth ?? DEFAULT_MAX_WIDTH;
  const prefix = theme.fg("dim", STATUS_WIDGET_PREFIX);
  const separator = theme.fg("dim", PROCESS_SEPARATOR);
  const processParts = buildVisibleProcessParts(
    statusProcesses,
    theme,
    effectiveMaxWidth,
  );

  if (processParts.length === 0) return [];

  const line = prefix + processParts.join(separator);
  return [
    visibleWidth(line) > effectiveMaxWidth
      ? truncateToWidth(line, effectiveMaxWidth)
      : line,
  ];
}
