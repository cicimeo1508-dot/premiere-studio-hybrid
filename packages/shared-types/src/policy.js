// Shared Safety & Execution Approval Policy (preserved from premiere-mcp-bridge/server/chat/policy.js).
// Prevents unapproved destructive actions on Premiere Pro or local disk.

export const DESTRUCTIVE_PREMIERE_ACTIONS = new Set([
  "timeline.remove",
  "tracks.remove",
  "project.save",
  "project.save_as",
  "project.open",
  "run_jsx",
]);

export function requiresConfirmation(commandName, args = {}) {
  const key = args?.action ? `${commandName}.${args.action}` : commandName;
  if (DESTRUCTIVE_PREMIERE_ACTIONS.has(key) || DESTRUCTIVE_PREMIERE_ACTIONS.has(commandName)) {
    return {
      ask: true,
      reason:
        key === "timeline.remove"
          ? args.ripple ? "Xoá clip và kéo khít (ripple delete)" : "Xoá clip khỏi timeline"
          : key === "project.save"
            ? "Lưu đè file project cục bộ"
            : key === "project.save_as"
              ? "Lưu project sang file khác"
              : key === "project.open"
                ? "Mở project khác trên Premiere Pro"
                : `Thao tác cần xác nhận: ${key}`,
    };
  }
  return { ask: false };
}
