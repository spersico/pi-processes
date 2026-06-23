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

  // Restore persisted processes immediately at boot (before any session_start).
  const restoredCount = manager.restoreFromDisk();

  const config = configLoader.getConfig();

  const { update: updateWidget, dockActions } = setupProcessesHooks(
    pi,
    manager,
    config,
  );
  setupProcessesCommands(pi, manager, dockActions);
  setupProcessesTools(pi, manager);
  registerProcessesSettings(pi, () => {
    updateWidget();
  });

  // Send a persistent chat message on the first session_start if processes
  // were restored at boot. Using sendMessage (not ui.notify) so it survives
  // the reload transition and is visible in the conversation.
  if (restoredCount > 0) {
    let pending = restoredCount;
    pi.on("session_start", async () => {
      if (pending === 0) return;
      const count = pending;
      pending = 0;
      safeSendMessage(
        pi,
        {
          customType: "ad-process:update",
          content: `Restored ${count} process${count === 1 ? "" : "es"} from previous session`,
          display: true,
        },
        { triggerTurn: false },
      );
    });
  }
}
