import { ToolBody } from "@aliou/pi-utils-ui";
import { StringEnum } from "@earendil-works/pi-ai";
import type {
  AgentToolResult,
  ExtensionAPI,
  Theme,
  ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { type Static, type TObjectOptions, Type } from "typebox";
import type { ProcessesDetails } from "../constants";
import type { ProcessManager } from "../manager";
import { executeAction, renderActionCall, renderActionResult } from "./actions";

const DEBUG_PREVIEW_ENABLED = process.env.PI_PROCESSES_DEBUG_PREVIEW === "1";

const WatchStream = StringEnum(["stdout", "stderr", "both"] as const, {
  description:
    "Which stream to watch (default: both). Use stdout/stderr to reduce noise.",
});

const LogWatch = Type.Object(
  {
    pattern: Type.String({
      description:
        "Regular expression pattern to match against process output lines",
    }),
    stream: Type.Optional(WatchStream),
    repeat: Type.Optional(
      Type.Boolean({
        description:
          "Trigger every time this pattern matches (default: false, one-time)",
      }),
    ),
  },
  { additionalProperties: false },
);

const BaseProcessIdParams = {
  id: Type.String({
    description: "Process ID, returned by start and list",
  }),
};

const ProcessParamVariants = [
  Type.Object(
    {
      action: Type.Literal("start"),
      command: Type.String({ description: "Command to run" }),
      name: Type.String({
        description:
          "Friendly name for the process, e.g. 'backend-dev', 'test-runner'",
      }),
      cwd: Type.Optional(
        Type.String({
          description:
            "Working directory for the command. Defaults to the session working directory. Prefer this over 'cd dir && command' shell wrappers.",
        }),
      ),
      alertOnSuccess: Type.Optional(
        Type.Boolean({
          description:
            "Get a turn to react when process completes successfully (default: false). Use for builds/tests where you need confirmation.",
        }),
      ),
      alertOnFailure: Type.Optional(
        Type.Boolean({
          description:
            "Get a turn to react when process fails/crashes (default: true). Use to be alerted of unexpected failures.",
        }),
      ),
      alertOnKill: Type.Optional(
        Type.Boolean({
          description:
            "Get a turn to react when process is killed by external signal (default: false). Note: killing via tool never triggers a turn.",
        }),
      ),
      logWatches: Type.Optional(Type.Array(LogWatch)),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("list"),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("output"),
      ...BaseProcessIdParams,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("logs"),
      ...BaseProcessIdParams,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("kill"),
      ...BaseProcessIdParams,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("clear"),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("write"),
      ...BaseProcessIdParams,
      input: Type.String({
        description: "Data to write to process stdin",
      }),
      end: Type.Optional(
        Type.Boolean({
          description:
            "Close stdin after writing (use for programs reading until EOF)",
        }),
      ),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("watch_add"),
      ...BaseProcessIdParams,
      pattern: Type.String({
        description: "Regex pattern to match per output line",
      }),
      stream: Type.Optional(WatchStream),
      repeat: Type.Optional(
        Type.Boolean({
          description:
            "Trigger every time this pattern matches (default: false, one-time)",
        }),
      ),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("watch_remove"),
      ...BaseProcessIdParams,
      watchIndex: Type.Number({
        description: "Watch index from watch_list",
      }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("watch_update"),
      ...BaseProcessIdParams,
      watchIndex: Type.Number({
        description: "Watch index from watch_list",
      }),
      stream: Type.Optional(WatchStream),
      repeat: Type.Optional(
        Type.Boolean({
          description: "Repeat flag for the existing watch",
        }),
      ),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("watch_list"),
      ...BaseProcessIdParams,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("claim_ownership"),
      ...BaseProcessIdParams,
    },
    { additionalProperties: false },
  ),
];

const DebugPreviewParams = Type.Object(
  {
    action: Type.Literal("debug_preview"),
    preview: Type.Optional(
      StringEnum(["start", "list", "output", "logs", "error"] as const, {
        description:
          "Which rendered result variant to preview (default: start)",
      }),
    ),
  },
  { additionalProperties: false },
);

const PROCESS_ACTIONS = [
  "start",
  "list",
  "output",
  "logs",
  "kill",
  "clear",
  "write",
  "watch_add",
  "watch_remove",
  "watch_update",
  "watch_list",
  "claim_ownership",
  ...(DEBUG_PREVIEW_ENABLED ? (["debug_preview"] as const) : []),
] as const;

const ActionSpecificParams = DEBUG_PREVIEW_ENABLED
  ? [...ProcessParamVariants, DebugPreviewParams]
  : ProcessParamVariants;

const ProcessesParams = Type.Object(
  {
    action: StringEnum(PROCESS_ACTIONS, {
      description: "Action to perform",
    }),
    command: Type.Optional(
      Type.String({ description: "Command to run (required for start)" }),
    ),
    name: Type.Optional(
      Type.String({
        description:
          "Friendly name for the process (required for start, e.g. 'backend-dev', 'test-runner')",
      }),
    ),
    id: Type.Optional(
      Type.String({
        description:
          "Process ID, returned by start and list (required for output/logs/kill/write/watch_add/watch_remove/watch_update/watch_list/claim_ownership)",
      }),
    ),
    input: Type.Optional(
      Type.String({
        description: "Data to write to process stdin (required for write)",
      }),
    ),
    end: Type.Optional(
      Type.Boolean({
        description:
          "Close stdin after writing (optional for write; use for programs reading until EOF)",
      }),
    ),
    cwd: Type.Optional(
      Type.String({
        description:
          "Working directory for the command (optional for start). Defaults to the session working directory. Prefer this over 'cd dir && command' shell wrappers.",
      }),
    ),
    alertOnSuccess: Type.Optional(
      Type.Boolean({
        description:
          "Get a turn to react when process completes successfully (default: false). Use for builds/tests where you need confirmation.",
      }),
    ),
    alertOnFailure: Type.Optional(
      Type.Boolean({
        description:
          "Get a turn to react when process fails/crashes (default: true). Use to be alerted of unexpected failures.",
      }),
    ),
    alertOnKill: Type.Optional(
      Type.Boolean({
        description:
          "Get a turn to react when process is killed by external signal (default: false). Note: killing via tool never triggers a turn.",
      }),
    ),
    logWatches: Type.Optional(
      Type.Array(LogWatch, {
        description: "Initial runtime log watches (optional for start)",
      }),
    ),
    preview: Type.Optional(
      StringEnum(["start", "list", "output", "logs", "error"] as const, {
        description:
          "Rendered result variant to preview (optional for debug_preview only; default: start)",
      }),
    ),
    pattern: Type.Optional(
      Type.String({
        description:
          "Regex pattern to match per output line (required for watch_add)",
      }),
    ),
    stream: Type.Optional(WatchStream),
    repeat: Type.Optional(
      Type.Boolean({
        description: "Repeat flag (optional for watch_add / watch_update)",
      }),
    ),
    watchIndex: Type.Optional(
      Type.Number({
        description:
          "Watch index from watch_list (required for watch_remove / watch_update)",
      }),
    ),
  },
  {
    additionalProperties: false,
    anyOf: ActionSpecificParams,
    description:
      "Visible flattened parameters plus action-specific validation selected by action.",
  } satisfies TObjectOptions,
);

type ProcessesParamsType = Static<typeof ProcessesParams>;

export function setupProcessesTools(pi: ExtensionAPI, manager: ProcessManager) {
  pi.registerTool<typeof ProcessesParams, ProcessesDetails>({
    name: "process",
    label: "Process",
    description: `Manage processes in the background. Get real-time notifications for output (with log watches), crashes, and completion.`,
    promptSnippet:
      "Manage background or long-running processes without blocking the conversation",
    promptGuidelines: [
      "Use the `process` tool for long-running commands, background tasks, and processes that need to be monitored for output or crashes.",
      "Use the `process` tool instead of shell background patterns such as &, nohup, disown, or setsid when the process tool fits.",
      "When using the `process` tool to run tests, always add a log watch for the test runner's pass/fail completion output, instead of waiting for the process to exit.",
    ],

    parameters: ProcessesParams,

    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      return executeAction(params, manager, ctx);
    },

    renderCall(args: ProcessesParamsType, theme: Theme, _context) {
      return renderActionCall(args, theme);
    },

    renderResult(
      result: AgentToolResult<ProcessesDetails>,
      options: ToolRenderResultOptions,
      theme: Theme,
      _context,
    ) {
      if (options.isPartial) {
        return new Text(theme.fg("muted", "Process: running..."), 0, 0);
      }

      const { details } = result;

      // Framework sets details to {} when tool throws.
      // Detect by checking for missing expected fields.
      if (!details?.action) {
        const textBlock = result.content.find((c) => c.type === "text");
        const errorMsg =
          (textBlock?.type === "text" && textBlock.text) ||
          "Tool execution failed";
        return new Text(theme.fg("error", errorMsg), 0, 0);
      }

      if (!details.success) {
        return new ToolBody(
          {
            fields: [
              {
                label: "Error",
                value: theme.fg("error", details.message),
                showCollapsed: true,
              },
            ],
          },
          options,
          theme,
        );
      }

      return renderActionResult(result, options, theme);
    },
  });
}
