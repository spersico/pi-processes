import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ProcessesComponent } from "../../components/processes-component";
import type { ProcessWidgetControls } from "../../hooks/widget";
import type { ProcessManager } from "../../manager";

export function registerPsCommand(
  pi: ExtensionAPI,
  manager: ProcessManager,
  processWidgetControls: ProcessWidgetControls,
): void {
  pi.registerCommand("ps", {
    description: "View and manage background processes",
    handler: async (_args, ctx) => {
      if (!ctx.hasUI) {
        return;
      }

      processWidgetControls.setStatusWidgetSuppressed(true);
      try {
        await ctx.ui.custom<string | null>((tui, theme, _keybindings, done) => {
          return new ProcessesComponent(
            tui,
            theme,
            (processId?: string) => {
              if (processId) {
                processWidgetControls.dockActions.setFocus(processId);
              }
              done(processId ?? null);
            },
            manager,
          );
        });
      } finally {
        processWidgetControls.setStatusWidgetSuppressed(false);
      }
    },
  });
}
