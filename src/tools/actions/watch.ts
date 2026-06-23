import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type {
  ExecuteResult,
  LogWatchStream,
  ProcessAction,
} from "../../constants";
import type { ProcessManager } from "../../manager";

interface WatchAddParams {
  id?: string;
  pattern?: string;
  stream?: LogWatchStream;
  repeat?: boolean;
}

interface WatchRemoveParams {
  id?: string;
  watchIndex?: number;
}

interface WatchUpdateParams {
  id?: string;
  watchIndex?: number;
  stream?: LogWatchStream;
  repeat?: boolean;
}

interface WatchListParams {
  id?: string;
}

export function executeWatchAdd(
  params: WatchAddParams,
  manager: ProcessManager,
  ctx: ExtensionContext,
): ExecuteResult {
  if (!params.id) return makeError("watch_add", "id is required");
  if (!params.pattern) return makeError("watch_add", "pattern is required");

  const sessionId = ctx.sessionManager.getSessionId();

  const result = manager.addWatch(params.id, {
    pattern: params.pattern,
    stream: params.stream,
    repeat: params.repeat,
    sessionId,
  });

  if (!result.ok) return makeError("watch_add", result.reason);

  return makeSuccess("watch_add", `Watch added at index ${result.index}`);
}

export function executeWatchRemove(
  params: WatchRemoveParams,
  manager: ProcessManager,
): ExecuteResult {
  if (!params.id) return makeError("watch_remove", "id is required");
  if (params.watchIndex === undefined)
    return makeError("watch_remove", "watchIndex is required");

  const result = manager.removeWatch(params.id, params.watchIndex);

  if (!result.ok) return makeError("watch_remove", result.reason);

  return makeSuccess(
    "watch_remove",
    `Watch at index ${params.watchIndex} removed`,
  );
}

export function executeWatchUpdate(
  params: WatchUpdateParams,
  manager: ProcessManager,
): ExecuteResult {
  if (!params.id) return makeError("watch_update", "id is required");
  if (params.watchIndex === undefined)
    return makeError("watch_update", "watchIndex is required");

  const result = manager.updateWatch(params.id, params.watchIndex, {
    stream: params.stream,
    repeat: params.repeat,
  });

  if (!result.ok) return makeError("watch_update", result.reason);

  return makeSuccess(
    "watch_update",
    `Watch at index ${params.watchIndex} updated`,
  );
}

export function executeWatchList(
  params: WatchListParams,
  manager: ProcessManager,
): ExecuteResult {
  if (!params.id) return makeError("watch_list", "id is required");

  const watches = manager.getWatches(params.id);

  if (watches === null)
    return makeError("watch_list", `Process ${params.id} not found`);

  if (watches.length === 0) return makeSuccess("watch_list", "No watches");

  const lines = watches
    .map(
      (w) =>
        `[${w.index}] pattern=${w.pattern} stream=${w.stream} repeat=${w.repeat} fired=${w.fired}${w.sessionId ? ` session=${w.sessionId}` : ""}`,
    )
    .join("\n");

  return makeSuccess("watch_list", lines);
}

function makeError(action: ProcessAction, message: string): ExecuteResult {
  return {
    content: [{ type: "text", text: message }],
    details: { action, success: false, message },
  };
}

function makeSuccess(action: ProcessAction, message: string): ExecuteResult {
  return {
    content: [{ type: "text", text: message }],
    details: { action, success: true, message },
  };
}
