/**
 * Process commands with /ps: prefix.
 *
 * /ps                         - View and manage all background processes
 * /ps:logs [id]               - Open log viewer overlay (search, scroll, stream filter)
 * /ps:pin [id]                - Pin the dock to a specific process
 * /ps:kill [id]               - Kill a running process
 * /ps:clear                   - Remove all finished processes from the list
 * /ps:dock [show|hide|toggle] - Control dock visibility
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ProcessWidgetControls } from "../hooks/widget";
import type { ProcessManager } from "../manager";
import { registerPsClearCommand } from "./clear";
import { registerPsDockCommand } from "./dock";
import { registerPsKillCommand } from "./kill";
import { registerPsLogsCommand } from "./logs";
import { registerPsPinCommand } from "./pin";
import { registerPsCommand } from "./processes";

export function setupProcessesCommands(
  pi: ExtensionAPI,
  manager: ProcessManager,
  processWidgetControls: ProcessWidgetControls,
): void {
  registerPsCommand(pi, manager, processWidgetControls);
  registerPsPinCommand(pi, manager, processWidgetControls.dockActions);
  registerPsLogsCommand(pi, manager);
  registerPsKillCommand(pi, manager, processWidgetControls.dockActions);
  registerPsClearCommand(pi, manager);
  registerPsDockCommand(pi, processWidgetControls.dockActions);
}
