// Premiere Studio Hybrid — Cloud Backend HTTP + WebSocket API Server (Phase 2).
import "./env.js";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CreateTaskSchema, REF_PRESET_LIBRARY } from "@psh/shared-types";
import { runAiWorkflowChat } from "./ai-orchestrator.js";
import { createRealtimeHub } from "./hub.js";
import { signToken, verifyToken } from "./security.js";
import {
  PREVIEWS_DIR,
  SUPABASE_ENABLED,
  activateClientStyle,
  authenticateUser,
  autoPairDevice,
  cancelTask,
  confirmAndLockBuildManifest,
  createPairingCode,
  createProject,
  createTask,
  deleteClientStyle,
  deleteProject,
  downloadPreviewFromSupabase,
  ensureOpenWorkspaceUser,
  getAiConfig,
  getOrCreateSceneSession,
  getProject,
  getTask,
  getUserById,
  getUserDevice,
  initStore,
  listClientStyles,
  listProjects,
  listUserDevices,
  listUserTasks,
  pairDevice,
  registerUser,
  renameOrUpdateDevice,
  retryTask,
  revokeDevice,
  savePreviewImage,
  updateProject,
  updateSceneBeat,
  upsertAiConfig,
  upsertClientStyle,
  verifyDeviceToken,
} from "./store.js";

const MIME_MAP = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "0.0.0.0";

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type, authorization, x-device-token",
    "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
  });
  res.end(body);
}

function readBody(req, maxBytes = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk.toString("utf8");
      if (raw.length > maxBytes) {
        reject(new Error("Payload quá lớn."));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error("JSON không hợp lệ.")); }
    });
    req.on("error", reject);
  });
}

function requireAuth(req) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : null;
  const claims = verifyToken(token);
  if (!claims?.sub) {
    const e = new Error("Chưa đăng nhập hoặc phiên đã hết hạn.");
    e.status = 401;
    throw e;
  }
  const user = getUserById(claims.sub);
  if (!user) {
    const e = new Error("Tài khoản không tồn tại.");
    e.status = 401;
    throw e;
  }
  return user;
}

let hub = null;

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "content-type, authorization, x-device-token",
      "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
    });
    res.end();
    return;
  }

  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname;
  const method = req.method;

  try {
    // Health
    if (method === "GET" && pathname === "/health") {
      return sendJson(res, 200, {
        ok: true,
        service: "premiere-studio-hybrid-api",
        version: "1.0.0",
        supabaseEnabled: SUPABASE_ENABLED,
        geminiConfigured: !!process.env.GEMINI_API_KEY,
        time: new Date().toISOString(),
      });
    }

    // Preview image static serving (local cache + live Supabase Storage fallback)
    const prevM = /^\/api\/media\/previews\/([a-zA-Z0-9-]+)\/([a-zA-Z0-9._-]+)$/.exec(pathname);
    if (method === "GET" && prevM) {
      const imgPath = path.join(PREVIEWS_DIR, prevM[1], prevM[2]);
      if (fs.existsSync(imgPath)) {
        res.writeHead(200, {
          "content-type": "image/jpeg",
          "cache-control": "public, max-age=3600",
          "access-control-allow-origin": "*",
        });
        fs.createReadStream(imgPath).pipe(res);
        return;
      }
      if (SUPABASE_ENABLED) {
        const buf = await downloadPreviewFromSupabase(`${prevM[1]}/${prevM[2]}`);
        if (buf) {
          res.writeHead(200, {
            "content-type": "image/jpeg",
            "cache-control": "public, max-age=3600",
            "access-control-allow-origin": "*",
          });
          res.end(buf);
          return;
        }
      }
      return sendJson(res, 404, { error: "Không tìm thấy ảnh preview." });
    }

    // ---------- ZERO-LOGIN OPEN WORKSPACE SESSION ----------
    if (method === "GET" && pathname === "/api/workspace/session") {
      const user = await ensureOpenWorkspaceUser();
      const token = signToken({ sub: user.id, email: user.email });
      return sendJson(res, 200, { user, token, openMode: true });
    }

    // ---------- AUTH (Optional / Legacy compatibility) ----------
    if (method === "POST" && pathname === "/api/auth/register") {
      const body = await readBody(req);
      const user = await registerUser(body);
      const token = signToken({ sub: user.id, email: user.email });
      return sendJson(res, 201, { user, token });
    }
    if (method === "POST" && pathname === "/api/auth/login") {
      const body = await readBody(req);
      const user = await authenticateUser(body);
      const token = signToken({ sub: user.id, email: user.email });
      return sendJson(res, 200, { user, token });
    }
    if (method === "GET" && pathname === "/api/auth/me") {
      const user = requireAuth(req);
      return sendJson(res, 200, { user });
    }

    // ---------- DEVICE PAIRING (Auto-pair zero-login OR code/email pair) ----------
    if (method === "POST" && pathname === "/api/devices/auto-pair") {
      const body = await readBody(req);
      const paired = await autoPairDevice(body);
      hub.broadcastToUser(paired.user.id, "device:updated", { device: paired.device });
      return sendJson(res, 200, paired);
    }
    if (method === "POST" && pathname === "/api/devices/pair") {
      const body = await readBody(req);
      const paired = await pairDevice(body);
      hub.broadcastToUser(paired.user.id, "device:updated", { device: paired.device });
      return sendJson(res, 200, paired);
    }

    // Device preview frame upload endpoint (authenticated by x-device-token)
    if (method === "POST" && pathname === "/api/media/upload-preview") {
      const dev = verifyDeviceToken(req.headers["x-device-token"]);
      if (!dev) return sendJson(res, 401, { error: "Device token không hợp lệ hoặc đã bị thu hồi." });
      const body = await readBody(req);
      const saved = savePreviewImage(dev.userId, body.filename, body.base64);
      return sendJson(res, 200, saved);
    }

    // Static Web UI serving (for standalone all-in-one Desktop App mode)
    const staticDir = process.env.PSH_WEB_STATIC_DIR;
    if (method === "GET" && staticDir && !pathname.startsWith("/api/") && pathname !== "/ws") {
      const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      let target = path.resolve(staticDir, rel);
      if (!target.startsWith(path.resolve(staticDir))) {
        return sendJson(res, 403, { error: "Forbidden" });
      }
      if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
        target = path.join(target, "index.html");
      }
      if (!fs.existsSync(target)) {
        target = path.join(staticDir, "index.html");
      }
      if (fs.existsSync(target)) {
        const ext = path.extname(target).toLowerCase();
        res.writeHead(200, { "content-type": MIME_MAP[ext] || "application/octet-stream" });
        fs.createReadStream(target).pipe(res);
        return;
      }
    }

    // ---------- AUTHENTICATED USER ROUTES ----------
    const user = requireAuth(req);

    // Ref presets catalog
    if (method === "GET" && pathname === "/api/presets/scene-options") {
      return sendJson(res, 200, { presets: REF_PRESET_LIBRARY });
    }

    // AI Config
    if (method === "GET" && pathname === "/api/ai-config") {
      return sendJson(res, 200, { config: getAiConfig(user.id) });
    }
    if (method === "PUT" && pathname === "/api/ai-config") {
      const body = await readBody(req);
      return sendJson(res, 200, { config: upsertAiConfig(user.id, body) });
    }

    // Devices
    if (method === "POST" && pathname === "/api/devices/pairing-code") {
      return sendJson(res, 200, createPairingCode(user.id));
    }
    if (method === "GET" && pathname === "/api/devices") {
      return sendJson(res, 200, { devices: listUserDevices(user.id) });
    }
    const devPatchM = /^\/api\/devices\/([^/]+)$/.exec(pathname);
    if (method === "PATCH" && devPatchM) {
      const body = await readBody(req);
      const device = renameOrUpdateDevice(user.id, devPatchM[1], body);
      hub.broadcastToUser(user.id, "device:updated", { device });
      return sendJson(res, 200, { device });
    }
    const devRevokeM = /^\/api\/devices\/([^/]+)\/revoke$/.exec(pathname);
    if (method === "POST" && devRevokeM) {
      const device = revokeDevice(user.id, devRevokeM[1]);
      hub.disconnectDevice(device.id, "revoked_by_user");
      hub.broadcastToUser(user.id, "device:updated", { device });
      return sendJson(res, 200, { revoked: true, device });
    }

    // Client Styles
    if (method === "GET" && pathname === "/api/styles") {
      return sendJson(res, 200, { styles: listClientStyles(user.id) });
    }
    if (method === "POST" && pathname === "/api/styles") {
      const body = await readBody(req);
      const style = upsertClientStyle(user.id, body);
      hub.broadcastToUser(user.id, "style:updated", { styles: listClientStyles(user.id) });
      return sendJson(res, 200, { style });
    }
    const styleActM = /^\/api\/styles\/([^/]+)\/activate$/.exec(pathname);
    if (method === "POST" && styleActM) {
      const style = activateClientStyle(user.id, styleActM[1]);
      hub.broadcastToUser(user.id, "style:updated", { styles: listClientStyles(user.id) });
      return sendJson(res, 200, { activeStyle: style });
    }
    const styleDelM = /^\/api\/styles\/([^/]+)$/.exec(pathname);
    if (method === "DELETE" && styleDelM) {
      deleteClientStyle(user.id, styleDelM[1]);
      hub.broadcastToUser(user.id, "style:updated", { styles: listClientStyles(user.id) });
      return sendJson(res, 200, { deleted: true });
    }

    // Projects
    if (method === "GET" && pathname === "/api/projects") {
      return sendJson(res, 200, { projects: listProjects(user.id) });
    }
    if (method === "POST" && pathname === "/api/projects") {
      const body = await readBody(req);
      return sendJson(res, 201, { project: createProject(user.id, body) });
    }
    const projM = /^\/api\/projects\/([^/]+)$/.exec(pathname);
    if (method === "PATCH" && projM) {
      const body = await readBody(req);
      return sendJson(res, 200, { project: updateProject(user.id, projM[1], body) });
    }
    if (method === "DELETE" && projM) {
      deleteProject(user.id, projM[1]);
      return sendJson(res, 200, { deleted: true });
    }

    // ---------- 2-PHASE SCENE DESIGN ----------
    const sdGetM = /^\/api\/projects\/([^/]+)\/scene-design$/.exec(pathname);
    if (method === "GET" && sdGetM) {
      return sendJson(res, 200, getOrCreateSceneSession(user.id, sdGetM[1]));
    }

    // Phase 1: Dispatch Read-Only Sequence Analysis to chosen Desktop Agent
    const sdAnalyzeM = /^\/api\/projects\/([^/]+)\/scene-design\/analyze-sequence$/.exec(pathname);
    if (method === "POST" && sdAnalyzeM) {
      const body = await readBody(req);
      const task = createTask(user.id, {
        deviceId: body.deviceId,
        projectId: sdAnalyzeM[1],
        taskType: "ANALYZE_SEQUENCE",
        payload: { useWhisper: body.useWhisper !== false },
      });
      hub.dispatchTaskToAgent(task);
      hub.broadcastToUser(user.id, "task:updated", { task });
      return sendJson(res, 202, { task });
    }

    // Phase 1: Capture real Premiere frames for existing beats (or 1 beat at Playhead)
    const sdCapM = /^\/api\/projects\/([^/]+)\/scene-design\/capture-frames$/.exec(pathname);
    if (method === "POST" && sdCapM) {
      const body = await readBody(req);
      const current = getOrCreateSceneSession(user.id, sdCapM[1]);
      const targets = body.beatId
        ? current.beats.filter((b) => b.id === body.beatId)
        : current.beats;
      const task = createTask(user.id, {
        deviceId: body.deviceId,
        projectId: sdCapM[1],
        taskType: "CAPTURE_FRAMES",
        payload: {
          singlePlayhead: !!body.singlePlayhead,
          beats: targets.map((b) => ({ beatId: b.id, title: b.title, startSec: b.startSec, endSec: b.endSec })),
        },
      });
      hub.dispatchTaskToAgent(task);
      hub.broadcastToUser(user.id, "task:updated", { task });
      return sendJson(res, 202, { task });
    }

    // Phase 1: Update Beat draft selection / plan / add ref preset (ZERO Premiere mutation!)
    const beatPatchM = /^\/api\/scene-beats\/([^/]+)$/.exec(pathname);
    if (method === "PATCH" && beatPatchM) {
      const body = await readBody(req);
      const sceneData = updateSceneBeat(user.id, beatPatchM[1], body);
      hub.broadcastToUser(user.id, "scene:updated", { projectId: sceneData.session.projectId, sceneData });
      return sendJson(res, 200, sceneData);
    }

    // Phase 2 Approval Gate: SAVE & START BUILD TIMELINE
    const sdConfirmM = /^\/api\/projects\/([^/]+)\/scene-design\/confirm-build$/.exec(pathname);
    if (method === "POST" && sdConfirmM) {
      const body = await readBody(req);
      const { session, manifest } = confirmAndLockBuildManifest(user.id, sdConfirmM[1], body.deviceId);
      const styles = listClientStyles(user.id);
      const activeStyle = styles.find((s) => s.isActive) || styles[0] || null;
      const task = createTask(user.id, {
        deviceId: body.deviceId,
        projectId: sdConfirmM[1],
        manifestId: manifest.id,
        idempotencyKey: body.idempotencyKey || `build-${manifest.id}`,
        taskType: "BUILD_TIMELINE",
        payload: {
          sessionId: session.id,
          manifestId: manifest.id,
          strictLock: true,
          lockedBeats: manifest.lockedBeats,
          styleName: activeStyle?.name || "Minimal Style",
          styleDna: activeStyle?.analysis || {},
        },
      });
      hub.dispatchTaskToAgent(task);
      hub.broadcastToUser(user.id, "task:updated", { task });
      hub.broadcastToUser(user.id, "scene:updated", {
        projectId: sdConfirmM[1],
        sceneData: getOrCreateSceneSession(user.id, sdConfirmM[1]),
      });
      return sendJson(res, 202, { confirmed: true, manifest, task });
    }

    // ---------- TASK QUEUE ----------
    if (method === "GET" && pathname === "/api/tasks") {
      return sendJson(res, 200, { tasks: listUserTasks(user.id) });
    }
    if (method === "POST" && pathname === "/api/tasks") {
      const body = await readBody(req);
      const parsed = CreateTaskSchema.parse(body);
      const task = createTask(user.id, parsed);
      hub.dispatchTaskToAgent(task);
      hub.broadcastToUser(user.id, "task:updated", { task });
      return sendJson(res, 202, { task });
    }
    const taskGetM = /^\/api\/tasks\/([^/]+)$/.exec(pathname);
    if (method === "GET" && taskGetM) {
      const task = getTask(user.id, taskGetM[1]);
      if (!task) return sendJson(res, 404, { error: "Không tìm thấy tác vụ." });
      return sendJson(res, 200, { task });
    }
    const taskCancelM = /^\/api\/tasks\/([^/]+)\/cancel$/.exec(pathname);
    if (method === "POST" && taskCancelM) {
      const task = cancelTask(user.id, taskCancelM[1]);
      hub.sendCancelToAgent(task);
      hub.broadcastToUser(user.id, "task:updated", { task });
      return sendJson(res, 200, { task });
    }
    const taskRetryM = /^\/api\/tasks\/([^/]+)\/retry$/.exec(pathname);
    if (method === "POST" && taskRetryM) {
      const task = retryTask(user.id, taskRetryM[1]);
      hub.dispatchTaskToAgent(task);
      hub.broadcastToUser(user.id, "task:updated", { task });
      return sendJson(res, 200, { task });
    }

    // ---------- AI WORKFLOW CHAT ----------
    if (method === "POST" && pathname === "/api/ai/chat") {
      const body = await readBody(req);
      const styles = listClientStyles(user.id);
      const activeStyle = styles.find((s) => s.isActive) || styles[0] || null;
      const project = body.projectId ? getProject(user.id, body.projectId) : null;
      const device = body.deviceId ? getUserDevice(user.id, body.deviceId) : null;
      const out = await runAiWorkflowChat(user.id, {
        message: String(body.message || ""),
        activeStyle,
        project,
        selectedDevice: device,
        scriptExcerpt: body.scriptExcerpt || "",
      });
      return sendJson(res, 200, out);
    }

    return sendJson(res, 404, { error: `Route không tồn tại: ${method} ${pathname}` });
  } catch (err) {
    const status = err?.status || (err?.name === "ZodError" ? 400 : 400);
    return sendJson(res, status, { error: err?.message || String(err) });
  }
});

hub = createRealtimeHub(server);

export async function startApiServer({ port = PORT, host = HOST, webStaticDir = null } = {}) {
  if (webStaticDir) process.env.PSH_WEB_STATIC_DIR = webStaticDir;
  const info = await initStore();
  await ensureOpenWorkspaceUser();
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      console.log(
        `[Premiere Studio Hybrid API] Listening on http://${host}:${port} (WS: /ws | Storage: ${info.mode.toUpperCase()})`,
      );
      resolve({ server, port, host, info });
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  startApiServer().catch((err) => {
    console.error("[Premiere Studio Hybrid API] Fatal bootstrap error:", err);
    process.exit(1);
  });
}
