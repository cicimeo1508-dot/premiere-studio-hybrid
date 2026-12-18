// Realtime WebSocket Hub connecting Web Browsers <-> Cloud Backend <-> Multi-Device Desktop Agents.
import { WebSocketServer } from "ws";
import { HeartbeatSchema } from "@psh/shared-types";
import { verifyToken } from "./security.js";
import {
  appendTaskLog,
  getPendingTasksForDevice,
  getTask,
  listClientStyles,
  saveAnalyzedSceneSession,
  savePreviewImage,
  setDeviceStatus,
  setSceneSessionPhase,
  updateDeviceHeartbeat,
  updateSceneBeat,
  updateTaskState,
  verifyDeviceToken,
} from "./store.js";
import { generateSceneDesignBeats } from "./ai-orchestrator.js";

export function createRealtimeHub(httpServer) {
  const wss = new WebSocketServer({ server: httpServer, path: "/ws" });

  // userId -> Set<WebSocket>
  const webClients = new Map();
  // deviceId -> { ws, userId, deviceId }
  const agentSockets = new Map();

  function broadcastToUser(userId, event, data) {
    const set = webClients.get(userId);
    if (!set) return;
    const msg = JSON.stringify({ event, data, ts: Date.now() });
    for (const ws of set) {
      if (ws.readyState === 1) ws.send(msg);
    }
  }

  function sendToDevice(deviceId, event, data) {
    const entry = agentSockets.get(deviceId);
    if (!entry || entry.ws.readyState !== 1) return false;
    entry.ws.send(JSON.stringify({ event, data, ts: Date.now() }));
    return true;
  }

  function disconnectDevice(deviceId, reason = "revoked") {
    const entry = agentSockets.get(deviceId);
    if (entry) {
      try {
        entry.ws.send(JSON.stringify({ event: "agent:revoked", data: { reason } }));
        entry.ws.close(4003, reason);
      } catch {}
      agentSockets.delete(deviceId);
    }
  }

  function dispatchTaskToAgent(task) {
    const sent = sendToDevice(task.deviceId, "task:dispatch", { task });
    if (sent && task.status === "pending") {
      const updated = updateTaskState(task.id, { status: "queued", stepMessage: "Đã gửi xuống Desktop Agent, đang chờ thực thi…" });
      broadcastToUser(task.userId, "task:updated", { task: updated });
    }
    return sent;
  }

  function sendCancelToAgent(task) {
    sendToDevice(task.deviceId, "task:cancel", { taskId: task.id });
  }

  wss.on("connection", (ws, req) => {
    const url = new URL(req.url || "/ws", "http://localhost");
    const role = url.searchParams.get("role");

    // ---------- WEB CLIENT SOCKET ----------
    if (role === "web") {
      const token = url.searchParams.get("token");
      const claims = verifyToken(token);
      if (!claims?.sub) {
        ws.close(4001, "Unauthorized");
        return;
      }
      const userId = claims.sub;
      if (!webClients.has(userId)) webClients.set(userId, new Set());
      webClients.get(userId).add(ws);
      ws.send(JSON.stringify({ event: "connected", data: { role: "web", userId } }));

      ws.on("close", () => {
        const set = webClients.get(userId);
        if (set) {
          set.delete(ws);
          if (!set.size) webClients.delete(userId);
        }
      });
      return;
    }

    // ---------- DESKTOP AGENT SOCKET ----------
    if (role === "agent") {
      const deviceToken = url.searchParams.get("deviceToken") || req.headers["x-device-token"];
      const device = verifyDeviceToken(deviceToken);
      if (!device) {
        ws.close(4001, "Invalid or revoked device token");
        return;
      }

      const prev = agentSockets.get(device.id);
      if (prev && prev.ws !== ws) {
        try { prev.ws.close(4000, "Replaced by newer connection"); } catch {}
      }
      agentSockets.set(device.id, { ws, userId: device.userId, deviceId: device.id });

      const onlineDev = setDeviceStatus(device.id, "online");
      broadcastToUser(device.userId, "device:updated", { device: onlineDev });
      ws.send(JSON.stringify({ event: "connected", data: { role: "agent", deviceId: device.id, userId: device.userId } }));

      // Flush any queued/pending tasks waiting for this device
      const pending = getPendingTasksForDevice(device.id);
      for (const task of pending) {
        dispatchTaskToAgent(task);
      }

      ws.on("message", async (raw) => {
        let msg;
        try { msg = JSON.parse(raw.toString("utf8")); } catch { return; }
        const { event, data } = msg || {};

        if (event === "heartbeat") {
          const parsed = HeartbeatSchema.safeParse(data || {});
          if (!parsed.success) return;
          const updated = updateDeviceHeartbeat(device.id, parsed.data);
          if (updated) broadcastToUser(device.userId, "device:updated", { device: updated });
          return;
        }

        if (event === "task:progress") {
          const task = getTask(device.userId, data?.taskId);
          if (!task || task.deviceId !== device.id) return;
          const updated = updateTaskState(task.id, {
            status: data.status || "running",
            progress: data.progress,
            currentStep: data.currentStep,
            stepMessage: data.stepMessage,
            checkpoint: data.checkpoint,
          });
          if (data.logMessage) {
            const log = appendTaskLog(task.id, device.userId, data.level || "info", data.stepLabel || "", data.logMessage);
            broadcastToUser(device.userId, "task:log", { taskId: task.id, log });
          }
          broadcastToUser(device.userId, "task:updated", { task: updated });
          return;
        }

        if (event === "task:complete") {
          const task = getTask(device.userId, data?.taskId);
          if (!task || task.deviceId !== device.id) return;
          let finalResult = data.result || {};

          // Post-processing on Cloud Backend for ANALYZE_SEQUENCE:
          // Desktop Agent returns sequenceMeta + transcriptSegments + captured preview JPGs (base64).
          // Cloud Backend stores lightweight preview JPGs, runs Cloud AI Orchestrator to segment Beats & Options,
          // and saves strictly in Phase 1 (preview) — NEVER auto-building!
          if (task.taskType === "ANALYZE_SEQUENCE" && task.projectId && finalResult.sequenceMeta) {
            try {
              const savedFrames = [];
              for (let i = 0; i < (finalResult.previewFrames || []).length; i++) {
                const fr = finalResult.previewFrames[i];
                if (fr?.base64) {
                  const saved = savePreviewImage(
                    device.userId,
                    `proj-${task.projectId.slice(0, 8)}-f${i + 1}-${Date.now().toString(36)}.jpg`,
                    fr.base64,
                  );
                  savedFrames.push({ ...saved, atSec: fr.atSec, base64: fr.base64 });
                }
              }
              const styles = listClientStyles(device.userId);
              const activeStyle = styles.find((s) => s.isActive) || styles[0] || null;
              const aiRes = await generateSceneDesignBeats(device.userId, {
                sequenceMeta: finalResult.sequenceMeta,
                transcriptSegments: finalResult.transcriptSegments || [],
                previewFrames: savedFrames,
                activeStyle,
              });
              const sceneData = saveAnalyzedSceneSession(device.userId, task.projectId, {
                deviceId: device.id,
                sequenceMeta: { ...finalResult.sequenceMeta, transcriptSummary: aiRes.transcriptSummary },
                beats: aiRes.beats,
              });
              broadcastToUser(device.userId, "scene:updated", { projectId: task.projectId, sceneData });
              finalResult = {
                sequenceName: finalResult.sequenceMeta.sequenceName,
                beatCount: sceneData.beats.length,
                framesStored: savedFrames.length,
                phase: "preview",
              };
            } catch (err) {
              appendTaskLog(task.id, device.userId, "error", "AI_SCENE", `Lỗi tạo Scene Design: ${err.message}`);
            }
          }

          // Post-processing for CAPTURE_FRAMES (updates previewFrameUrl on existing beats)
          if (task.taskType === "CAPTURE_FRAMES" && task.projectId && Array.isArray(finalResult.frames)) {
            let lastScene = null;
            for (const fr of finalResult.frames) {
              if (fr.beatId && fr.base64) {
                const saved = savePreviewImage(
                  device.userId,
                  `beat-${fr.beatId.slice(0, 8)}-${Date.now().toString(36)}.jpg`,
                  fr.base64,
                );
                try {
                  lastScene = updateSceneBeat(device.userId, fr.beatId, {
                    previewFrameUrl: saved.urlPath,
                    previewFrameAt: fr.atSec,
                  });
                } catch {}
              }
            }
            if (lastScene) {
              broadcastToUser(device.userId, "scene:updated", { projectId: task.projectId, sceneData: lastScene });
            }
          }

          // Post-processing for BUILD_TIMELINE (Phase 2 complete -> update session phase)
          if (task.taskType === "BUILD_TIMELINE" && task.payload?.sessionId) {
            setSceneSessionPhase(task.payload.sessionId, "completed");
            broadcastToUser(device.userId, "scene:phase", {
              projectId: task.projectId,
              sessionId: task.payload.sessionId,
              phase: "completed",
            });
          }

          const updated = updateTaskState(task.id, {
            status: "completed",
            progress: 100,
            currentStep: 6,
            stepMessage: data.stepMessage || "Hoàn tất tác vụ!",
            result: finalResult,
          });
          appendTaskLog(task.id, device.userId, "info", "DONE", updated.stepMessage);
          broadcastToUser(device.userId, "task:updated", { task: updated });
          return;
        }

        if (event === "task:fail") {
          const task = getTask(device.userId, data?.taskId);
          if (!task || task.deviceId !== device.id) return;
          const updated = updateTaskState(task.id, {
            status: "failed",
            errorMessage: String(data.error || "Tác vụ thất bại trên Desktop Agent."),
            stepMessage: String(data.error || "Tác vụ thất bại."),
          });
          if (task.taskType === "BUILD_TIMELINE" && task.payload?.sessionId) {
            setSceneSessionPhase(task.payload.sessionId, "error");
            broadcastToUser(device.userId, "scene:phase", {
              projectId: task.projectId,
              sessionId: task.payload.sessionId,
              phase: "error",
            });
          }
          appendTaskLog(task.id, device.userId, "error", "FAILED", updated.errorMessage);
          broadcastToUser(device.userId, "task:updated", { task: updated });
        }
      });

      ws.on("close", () => {
        const cur = agentSockets.get(device.id);
        if (cur && cur.ws === ws) {
          agentSockets.delete(device.id);
          const off = setDeviceStatus(device.id, "offline");
          if (off) broadcastToUser(device.userId, "device:updated", { device: off });
        }
      });
      return;
    }

    ws.close(4000, "Unknown role");
  });

  return {
    wss,
    broadcastToUser,
    dispatchTaskToAgent,
    sendCancelToAgent,
    disconnectDevice,
    isDeviceConnected: (deviceId) => {
      const e = agentSockets.get(deviceId);
      return !!(e && e.ws.readyState === 1);
    },
  };
}
