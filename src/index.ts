import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { setupProcessesCommands } from "./commands";
import { registerProcessesSettings } from "./commands/settings";
import { configLoader } from "./config";
import { setupProcessesHooks } from "./hooks";
import { safeSendMessage } from "./hooks/utils";
import { ProcessManager } from "./manager";
import { setupProcessesTools } from "./tools";

export default async function (pi: ExtensionAPI) {
  if (process.platform === "win32") {
    pi.on("session_start", async (_event, ctx) => {
      if (!ctx.hasUI) return;
      ctx.ui.notify("processes extension not available on Windows", "warning");
    });
    return;
  }

  await configLoader.load();
  const manager = new ProcessManager({
    getConfiguredShellPath: () => configLoader.getConfig().execution.shellPath,
  });

  const config = configLoader.getConfig();

  const processWidgetControls = setupProcessesHooks(pi, manager, config);
  const { update: updateWidget } = processWidgetControls;
  setupProcessesCommands(pi, manager, processWidgetControls);
  setupProcessesTools(pi, manager);
  registerProcessesSettings(pi, () => {
    updateWidget();
  });

  // Restore processes on session_start so ctx (and session identity) is available.
  // setSessionId must be called before restoreFromDisk so restored processes are
  // immediately owned correctly and auto-claim can run for orphans.
  pi.on("session_start", async (_event, ctx) => {
    const sessionName =
      ctx.sessionManager.getSessionName() ?? ctx.sessionManager.getSessionId();
    manager.setSessionId(sessionName);

    const restoredCount = manager.restoreFromDisk();
    const claimedCount = manager.autoClaimOrphans();

    if (restoredCount > 0) {
      const claimedSuffix =
        claimedCount > 0
          ? ` (${claimedCount} auto-claimed from dead session${claimedCount === 1 ? "" : "s"})`
          : "";
      safeSendMessage(
        pi,
        {
          customType: "ad-process:update",
          content: `Restored ${restoredCount} process${restoredCount === 1 ? "" : "es"} from previous session${claimedSuffix}`,
          display: true,
        },
        { triggerTurn: false },
      );
    }
  });
}
