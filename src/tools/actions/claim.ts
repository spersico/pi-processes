import type { ExecuteResult } from "../../constants";
import type { ProcessManager } from "../../manager";

export function executeClaimOwnership(
  params: { id?: string },
  manager: ProcessManager,
): ExecuteResult {
  const { id } = params;

  if (!id) {
    return {
      content: [{ type: "text", text: "claim_ownership requires 'id'" }],
      details: {
        action: "claim_ownership",
        success: false,
        message: "claim_ownership requires 'id'",
      },
    };
  }

  const result = manager.claimOwnership(id);

  if (!result.ok) {
    const msg =
      result.reason === "not_found"
        ? `Process '${id}' not found`
        : `Process '${id}' is already owned by this session`;
    return {
      content: [{ type: "text", text: msg }],
      details: { action: "claim_ownership", success: false, message: msg },
    };
  }

  const msg = `Claimed ownership of process '${result.info.name}' (${id})`;
  return {
    content: [{ type: "text", text: msg }],
    details: {
      action: "claim_ownership",
      success: true,
      message: msg,
      process: result.info,
    },
  };
}
