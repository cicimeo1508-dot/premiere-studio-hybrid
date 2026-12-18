// Core Desktop Agent Worker:
// - Manages persistent Device ID, encrypted credentials, Allowed Local Directories, and diagnostics logs
// - Maintains Outbound WebSocket connection with exponential backoff auto-reconnect + 15s Heartbeat
// - Executes Cloud tasks safely on local Premiere Pro via PremiereBridgeManager (with Mutex Lock & Idempotency)
import crypto from "node:crypto";
import EventEmitter from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { PremiereBridgeManager, installPremierePlugin, isPremierePluginInstalled } from "@psh/premiere-bridge";

const AGENT_VERSION = "1.0.0";

export class DesktopAgentWorker extends EventEmitter {
  constructor({ configDir, apiUrl, secretCodec = null, deviceName = null } = {}) {
    super();
    const defaultBase = process.platform === "win32"
      ? (process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"))
      : path.join(os.homedir(), "Library", "Application Support");
    this.configDir = configDir || path.join(defaultBase, "premiere-studio-hybrid-agent");
    this.configFile = path.join(this.configDir, "agent-config.json");
    this.logFile = path.join(this.configDir, "agent.log");
    this.secretCodec = secretCodec; // Electron safeStorage adapter when running in Electron
    this.bridge = new PremiereBridgeManager();

    this.config = this._loadConfig(apiUrl, deviceName);
    this.ws = null;
    this.heartbeatTimer = null;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.stopped = false;
    this.status = "offline"; // online | offline | connecting | busy | error | premiere_not_found
    this.lastPremiereStatus = {};
    this.activeTaskId = null;
    this.cancelledTasks = new Set();
    this.completedIdempotencyKeys = new Set();
    this.recentLogs = [];
  }

  _loadConfig(apiUrl, deviceName) {
    fs.mkdirSync(this.configDir, { recursive: true });
    let saved = {};
    try {
      if (fs.existsSync(this.configFile)) saved = JSON.parse(fs.readFileSync(this.configFile, "utf8"));
    } catch {}
    return {
      apiUrl: apiUrl || saved.apiUrl || process.env.PSH_API_URL || "http://127.0.0.1:8787",
      deviceId: saved.deviceId || crypto.randomUUID(),
      deviceName: deviceName || saved.deviceName || os.hostname() || "Windows PC",
      userEmail: saved.userEmail || null,
      encryptedDeviceToken: saved.encryptedDeviceToken || null,
      plainDeviceToken: saved.plainDeviceToken || null, // used only in non-Electron CLI mode
      allowedDirectories: Array.isArray(saved.allowedDirectories) ? saved.allowedDirectories : [],
      autoLaunch: !!saved.autoLaunch,
    };
  }

  _saveConfig() {
    fs.mkdirSync(this.configDir, { recursive: true });
    const tmp = `${this.configFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, this.configFile);
  }

  _getDeviceToken() {
    if (this.secretCodec && this.config.encryptedDeviceToken) {
      return this.secretCodec.decrypt(this.config.encryptedDeviceToken);
    }
    return this.config.plainDeviceToken || null;
  }

  _setDeviceToken(token) {
    if (!token) {
      this.config.encryptedDeviceToken = null;
      this.config.plainDeviceToken = null;
    } else if (this.secretCodec) {
      this.config.encryptedDeviceToken = this.secretCodec.encrypt(token);
      this.config.plainDeviceToken = null;
    } else {
      this.config.plainDeviceToken = token;
    }
    this._saveConfig();
  }

  log(level, msg) {
    const line = `[${new Date().toISOString()}] [${level.toUpperCase()}] ${msg}`;
    this.recentLogs.unshift({ ts: new Date().toISOString(), level, msg });
    if (this.recentLogs.length > 150) this.recentLogs.pop();
    try { fs.appendFileSync(this.logFile, line + "\n", "utf8"); } catch {}
    this.emit("log", { level, msg, ts: new Date().toISOString() });
  }

  isPaired() {
    return !!this._getDeviceToken();
  }

  getSnapshot() {
    return {
      status: this.status,
      paired: this.isPaired(),
      apiUrl: this.config.apiUrl,
      deviceId: this.config.deviceId,
      deviceName: this.config.deviceName,
      userEmail: this.config.userEmail,
      agentVersion: AGENT_VERSION,
      autoLaunch: this.config.autoLaunch,
      allowedDirectories: this.config.allowedDirectories,
      premiereStatus: this.lastPremiereStatus,
      pluginInstalled: isPremierePluginInstalled(),
      activeTaskId: this.activeTaskId,
      logFile: this.logFile,
      recentLogs: this.recentLogs.slice(0, 40),
    };
  }

  installPlugin() {
    const res = installPremierePlugin();
    this.log("info", `Đã cài đặt Plugin Premiere Pro vào ${res.cepDest} (CSXS Debug: ${res.debugKeys.join(", ")}).`);
    this._emitState();
    return res;
  }

  async autoPair({ apiUrl, deviceName } = {}) {
    if (apiUrl) this.config.apiUrl = String(apiUrl).replace(/\/+$/, "");
    if (deviceName) this.config.deviceName = String(deviceName).trim();

    const res = await fetch(`${this.config.apiUrl}/api/devices/auto-pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        deviceId: this.config.deviceId,
        name: this.config.deviceName,
        hostname: os.hostname(),
        osVersion: `${os.type()} ${os.release()}`,
        agentVersion: AGENT_VERSION,
      }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || `Tự kết nối thất bại (HTTP ${res.status})`);

    this.config.deviceId = json.device.id;
    this.config.deviceName = json.device.name;
    this.config.userEmail = json.user?.displayName || "Premiere Studio";
    this._setDeviceToken(json.deviceToken);
    this.log("info", `Đã tự động kết nối thiết bị "${this.config.deviceName}" (không cần đăng nhập).`);
    this.connect();
    return this.getSnapshot();
  }

  setAllowedDirectories(dirs = []) {
    this.config.allowedDirectories = [...new Set(dirs.map((d) => path.resolve(d)))];
    this._saveConfig();
    this._emitState();
    this.sendHeartbeat().catch(() => {});
  }

  isPathAllowed(filePath) {
    if (!this.config.allowedDirectories.length) return true; // If user hasn't restricted yet, allow Premiere project paths
    const norm = path.resolve(filePath).toLowerCase();
    return this.config.allowedDirectories.some((d) => norm.startsWith(path.resolve(d).toLowerCase()));
  }

  /**
   * Pairs this Desktop Agent with a user account via 6-char Pairing Code OR Email + Password.
   */
  async pair({ apiUrl, pairingCode, email, password, deviceName }) {
    if (apiUrl) this.config.apiUrl = String(apiUrl).replace(/\/+$/, "");
    if (deviceName) this.config.deviceName = String(deviceName).trim();

    const res = await fetch(`${this.config.apiUrl}/api/devices/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        pairingCode,
        email,
        password,
        deviceId: this.config.deviceId,
        name: this.config.deviceName,
        hostname: os.hostname(),
        osVersion: `${os.type()} ${os.release()}`,
        agentVersion: AGENT_VERSION,
      }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || `Ghép nối thất bại (HTTP ${res.status})`);

    this.config.deviceId = json.device.id;
    this.config.deviceName = json.device.name;
    this.config.userEmail = json.user.email;
    this._setDeviceToken(json.deviceToken);
    this.log("info", `Đã ghép nối thiết bị "${this.config.deviceName}" (${this.config.deviceId}) với tài khoản ${this.config.userEmail}.`);
    this.connect();
    return this.getSnapshot();
  }

  unpair() {
    this.disconnect();
    this.config.userEmail = null;
    this._setDeviceToken(null);
    this.status = "offline";
    this.log("warn", "Đã đăng xuất thiết bị khỏi tài khoản.");
    this._emitState();
  }

  _emitState() {
    this.emit("state", this.getSnapshot());
  }

  _wsUrl() {
    const base = this.config.apiUrl.replace(/^http/i, "ws");
    return `${base}/ws?role=agent&deviceToken=${encodeURIComponent(this._getDeviceToken() || "")}`;
  }

  connect() {
    if (!this.isPaired()) {
      this.status = "offline";
      this._emitState();
      return;
    }
    this.stopped = false;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    if (this.ws) { try { this.ws.close(); } catch {} this.ws = null; }

    this.status = "connecting";
    this._emitState();
    this.log("info", `Đang kết nối tới Cloud Backend (${this.config.apiUrl})…`);

    const ws = new WebSocket(this._wsUrl());
    this.ws = ws;

    ws.on("open", () => {
      this.reconnectAttempts = 0;
      this.log("info", "Đã kết nối Realtime tới Cloud Backend.");
      this.sendHeartbeat().catch(() => {});
      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = setInterval(() => this.sendHeartbeat().catch(() => {}), 15000);
    });

    ws.on("message", (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString("utf8")); } catch { return; }
      this._handleServerEvent(msg).catch((err) => this.log("error", `Lỗi xử lý message: ${err.message}`));
    });

    ws.on("close", (code, reasonBuf) => {
      if (this.heartbeatTimer) { clearInterval(this.heartbeatTimer); this.heartbeatTimer = null; }
      const reason = reasonBuf ? reasonBuf.toString("utf8") : "";
      this.status = "offline";
      this._emitState();
      if (code === 4001 || code === 4003) {
        this.log("warn", `Thiết bị đã bị thu hồi quyền hoặc token hết hạn (${code} ${reason}).`);
        this._setDeviceToken(null);
        this._emitState();
        return;
      }
      if (!this.stopped && this.isPaired()) {
        const delayMs = Math.min(30000, 1500 * Math.pow(1.6, this.reconnectAttempts++));
        this.log("warn", `Mất kết nối Cloud (${code}). Tự động kết nối lại sau ${Math.round(delayMs / 1000)}s…`);
        this.reconnectTimer = setTimeout(() => this.connect(), delayMs);
      }
    });

    ws.on("error", (err) => {
      this.log("error", `Lỗi kết nối WS: ${err.message}`);
    });
  }

  disconnect() {
    this.stopped = true;
    if (this.heartbeatTimer) { clearInterval(this.heartbeatTimer); this.heartbeatTimer = null; }
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    if (this.ws) { try { this.ws.close(); } catch {} this.ws = null; }
    this.status = "offline";
    this._emitState();
  }

  _send(event, data) {
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify({ event, data }));
    }
  }

  async sendHeartbeat() {
    const probed = await this.bridge.probeStatus();
    this.lastPremiereStatus = probed.premiereStatus;
    if (this.activeTaskId) this.status = "busy";
    else this.status = probed.agentStatus;

    this._send("heartbeat", {
      status: this.status,
      agentVersion: AGENT_VERSION,
      hostname: os.hostname(),
      osVersion: `${os.type()} ${os.release()}`,
      premiereStatus: probed.premiereStatus,
      capabilities: {
        ffmpeg: !!this.bridge.ffmpeg,
        uxpAdapter: true,
        cepAdapter: true,
      },
      allowedDirectories: this.config.allowedDirectories,
    });
    this._emitState();
  }

  async _handleServerEvent({ event, data }) {
    if (event === "agent:revoked") {
      this.unpair();
      return;
    }
    if (event === "task:cancel" && data?.taskId) {
      this.cancelledTasks.add(data.taskId);
      this.log("warn", `Nhận lệnh huỷ tác vụ ${data.taskId}.`);
      return;
    }
    if (event === "task:dispatch" && data?.task) {
      await this._executeTask(data.task);
    }
  }

  async _executeTask(task) {
    // Idempotency guard: prevent duplicate execution across reconnects
    if (task.idempotencyKey && this.completedIdempotencyKeys.has(task.idempotencyKey)) {
      this.log("info", `Bỏ qua tác vụ trùng lặp (idempotencyKey=${task.idempotencyKey}).`);
      return;
    }
    if (this.cancelledTasks.has(task.id)) return;

    this.activeTaskId = task.id;
    this.status = "busy";
    this._emitState();
    this.sendHeartbeat().catch(() => {});
    this.log("info", `Bắt đầu thực thi Task ${task.taskType} (${task.id}).`);

    const report = (patch) => this._send("task:progress", { taskId: task.id, ...patch });

    try {
      report({ status: "running", progress: 5, currentStep: 1, stepMessage: `Desktop Agent "${this.config.deviceName}" đang kiểm tra Premiere Pro…`, logMessage: `Nhận tác vụ ${task.taskType}` });

      let result = {};
      if (task.taskType === "ANALYZE_SEQUENCE") {
        report({ progress: 20, currentStep: 2, stepMessage: "Đang đọc thông tin Sequence đang mở trong Premiere Pro (chỉ đọc)…", logMessage: "Đọc activeSequence" });
        const seqInfo = await this.bridge.readActiveSequence();
        const dur = Math.max(4, seqInfo.duration || 30);
        const sampleCount = Math.max(4, Math.min(8, Math.round(dur / 9)));
        const times = Array.from({ length: sampleCount }, (_, i) => Math.max(0.5, (dur * (i + 0.45)) / sampleCount));

        report({ progress: 55, currentStep: 3, stepMessage: `Đang chụp ${times.length} khung hình thật từ Sequence "${seqInfo.sequenceName}"…`, logMessage: `Chụp ${times.length} preview frames` });
        const previewFrames = await this.bridge.capturePreviewFrames(times, seqInfo);

        report({ progress: 85, currentStep: 4, stepMessage: "Đang gửi dữ liệu Sequence & ảnh thật lên Cloud AI chia Beat…", logMessage: `Đã chụp ${previewFrames.length} ảnh preview` });
        result = {
          sequenceMeta: {
            projectName: seqInfo.projectName,
            sequenceName: seqInfo.sequenceName,
            width: seqInfo.width,
            height: seqInfo.height,
            fps: seqInfo.fps,
            duration: seqInfo.duration,
            videoClipCount: (seqInfo.videoClips || []).length,
            audioClipCount: (seqInfo.audioClips || []).length,
            markerCount: (seqInfo.markers || []).length,
          },
          transcriptSegments: [],
          previewFrames,
        };
      } else if (task.taskType === "CAPTURE_FRAMES") {
        const seqInfo = await this.bridge.readActiveSequence();
        const reqBeats = Array.isArray(task.payload?.beats) ? task.payload.beats : [];
        const targets = task.payload?.singlePlayhead && reqBeats.length
          ? [{ beatId: reqBeats[0].beatId, atSec: seqInfo.playhead }]
          : reqBeats.map((b, i) => ({
              beatId: b.beatId,
              atSec: i === 0 ? Math.min((b.startSec || 0) + 1.2, ((b.startSec || 0) + (b.endSec || 4)) / 2) : (b.startSec || 0) + ((b.endSec || 4) - (b.startSec || 0)) * 0.4,
            }));
        report({ progress: 40, currentStep: 2, stepMessage: `Đang chụp ${targets.length} ảnh thật từ Sequence…` });
        const frames = await this.bridge.capturePreviewFrames(targets, seqInfo);
        result = { sequenceName: seqInfo.sequenceName, frames };
      } else if (task.taskType === "BUILD_TIMELINE") {
        // PHASE 2: Locked confirmed Scene Design build (protected by SessionMutexLock!)
        result = await this.bridge.executeConfirmedBuildManifest(task.id, task.payload, (p) => {
          if (this.cancelledTasks.has(task.id)) throw new Error("Tác vụ đã bị huỷ bởi người dùng.");
          report({ status: "running", ...p, logMessage: p.stepMessage });
        });
      } else if (task.taskType === "CHECK_ASSETS") {
        result = this.bridge.checkLocalAssets(task.payload || {});
      } else if (task.taskType === "PREMIERE_COMMAND") {
        const adapter = await this.bridge._activeAdapter();
        result = await this.bridge.lock.runExclusive(task.id, () => adapter.runRawCommand(task.payload || {}));
      } else {
        throw new Error(`Chưa hỗ trợ loại tác vụ: ${task.taskType}`);
      }

      if (task.idempotencyKey) this.completedIdempotencyKeys.add(task.idempotencyKey);
      this._send("task:complete", { taskId: task.id, stepMessage: "Hoàn tất thực thi trên máy cục bộ!", result });
      this.log("info", `Hoàn tất Task ${task.taskType} (${task.id}).`);
    } catch (err) {
      this._send("task:fail", { taskId: task.id, error: err?.message || String(err) });
      this.log("error", `Task ${task.id} thất bại: ${err?.message || err}`);
    } finally {
      this.activeTaskId = null;
      this.cancelledTasks.delete(task.id);
      await this.sendHeartbeat().catch(() => {});
    }
  }
}
