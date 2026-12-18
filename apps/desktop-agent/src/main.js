// Standalone All-in-One Electron Main Process for Premiere Studio Desktop Agent:
// - Zero-Login: starts embedded local API + WebSocket + Static Studio Web UI on 127.0.0.1:8787
// - Auto-pairs this PC immediately on startup (no email/password or pairing code needed!)
// - 1-Click Adobe Premiere Pro CEP Connector installer (copies extension + sets CSXS PlayerDebugMode)
// - System Tray + Optional Start with Windows + Windows DPAPI safeStorage + Allowed Directories
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, safeStorage, shell, Tray } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DesktopAgentWorker } from "./worker.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RAW_WEB_DIR = path.resolve(HERE, "..", "web-ui");
const UNPACKED_WEB_DIR = RAW_WEB_DIR.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
const EMBEDDED_WEB_DIR = fs.existsSync(path.join(UNPACKED_WEB_DIR, "index.html")) ? UNPACKED_WEB_DIR : RAW_WEB_DIR;
const STUDIO_PORT = Number(process.env.PSH_PORT || 8787);

let mainWin = null;
let tray = null;
let worker = null;
let isQuitting = false;
let embeddedServerReady = false;

const dpapiCodec = {
  encrypt(text) {
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.encryptString(String(text)).toString("base64");
    }
    return Buffer.from(String(text), "utf8").toString("base64");
  },
  decrypt(b64) {
    try {
      const buf = Buffer.from(String(b64), "base64");
      if (safeStorage.isEncryptionAvailable()) return safeStorage.decryptString(buf);
      return buf.toString("utf8");
    } catch {
      return null;
    }
  },
};

function createTrayIconSvg(color = "#4ade80") {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect rx="8" width="32" height="32" fill="#0d1520"/><circle cx="16" cy="16" r="8" fill="${color}"/></svg>`;
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`);
}

async function ensureEmbeddedStudioServer() {
  const localUrl = `http://127.0.0.1:${STUDIO_PORT}`;
  try {
    const r = await fetch(`${localUrl}/health`, { signal: AbortSignal.timeout(1200) });
    if (r.ok) {
      embeddedServerReady = true;
      return localUrl;
    }
  } catch {}

  try {
    process.env.PSH_DATA_DIR = process.env.PSH_DATA_DIR || path.join(app.getPath("userData"), "studio-data");
    const webStaticDir = fs.existsSync(path.join(EMBEDDED_WEB_DIR, "index.html")) ? EMBEDDED_WEB_DIR : null;
    const { startApiServer } = await import("@psh/api-worker");
    await startApiServer({ port: STUDIO_PORT, host: "127.0.0.1", webStaticDir });
    embeddedServerReady = true;
    return localUrl;
  } catch (err) {
    worker?.log("warn", `Không thể khởi chạy server nhúng cổng ${STUDIO_PORT}: ${err.message}`);
    return localUrl;
  }
}

function openStudioInBrowser() {
  const target = worker?.config?.apiUrl || `http://127.0.0.1:${STUDIO_PORT}`;
  shell.openExternal(target);
}

function updateTrayMenu(snap) {
  if (!tray) return;
  const color = snap.status === "online" ? "#4ade80" : snap.status === "busy" ? "#38bdf8" : snap.status === "premiere_not_found" || snap.status === "error" ? "#ff484e" : "#94a3b8";
  tray.setImage(createTrayIconSvg(color));
  tray.setToolTip(`Premiere Studio · ${snap.deviceName} (${snap.status})`);
  const menu = Menu.buildFromTemplate([
    { label: `${snap.deviceName} — ${snap.status.toUpperCase()}`, enabled: false },
    { label: `Premiere: ${snap.premiereStatus?.connected ? snap.premiereStatus.activeVersion : (snap.premiereStatus?.error || "Chưa mở")}`, enabled: false },
    { type: "separator" },
    { label: "🚀 Mở Giao diện Premiere Studio", click: () => openStudioInBrowser() },
    { label: "Mở bảng điều khiển Desktop Agent", click: () => { if (mainWin) { mainWin.show(); mainWin.focus(); } } },
    { label: "🧩 Cài Plugin vào Premiere Pro", click: () => { try { worker?.installPlugin(); } catch {} } },
    { label: "Quét lại Premiere Pro", click: () => worker?.sendHeartbeat() },
    {
      label: "Khởi động cùng Windows",
      type: "checkbox",
      checked: !!snap.autoLaunch,
      click: (item) => {
        worker.config.autoLaunch = item.checked;
        worker._saveConfig();
        try { app.setLoginItemSettings({ openAtLogin: item.checked }); } catch {}
        updateTrayMenu(worker.getSnapshot());
      },
    },
    { type: "separator" },
    { label: "Mở file Log chẩn đoán", click: () => shell.showItemInFolder(snap.logFile) },
    { label: "Thoát hẳn ứng dụng", click: () => { isQuitting = true; worker?.disconnect(); app.quit(); } },
  ]);
  tray.setContextMenu(menu);
}

function createWindow() {
  mainWin = new BrowserWindow({
    width: 560,
    height: 700,
    minWidth: 480,
    minHeight: 580,
    title: "Premiere Studio — Standalone Desktop App",
    backgroundColor: "#0a0f17",
    webPreferences: {
      preload: path.join(HERE, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWin.loadFile(path.join(HERE, "renderer.html"));
  mainWin.on("close", (ev) => {
    if (!isQuitting) {
      ev.preventDefault();
      mainWin.hide();
    }
  });
}

app.whenReady().then(async () => {
  worker = new DesktopAgentWorker({ secretCodec: dpapiCodec });
  createWindow();
  tray = new Tray(createTrayIconSvg("#94a3b8"));
  tray.on("double-click", () => { if (mainWin) { mainWin.show(); mainWin.focus(); } });

  worker.on("state", (snap) => {
    updateTrayMenu(snap);
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("agent:state", { ...snap, embeddedServerReady });
  });

  // Start embedded local API + Static Studio Web UI automatically (zero external server required!)
  await ensureEmbeddedStudioServer();
  updateTrayMenu(worker.getSnapshot());

  // Zero-login auto-connect on startup!
  if (worker.isPaired()) {
    worker.connect();
  } else {
    worker.autoPair({ apiUrl: worker.config.apiUrl }).catch((err) => {
      worker.log("warn", `Tự kết nối sẽ thử lại: ${err.message}`);
    });
  }
});

ipcMain.handle("agent:get-state", () => ({ ...worker.getSnapshot(), embeddedServerReady }));
ipcMain.handle("agent:auto-pair", (_ev, payload) => worker.autoPair(payload || {}));
ipcMain.handle("agent:pair", (_ev, payload) => worker.pair(payload));
ipcMain.handle("agent:unpair", () => { worker.unpair(); return { ...worker.getSnapshot(), embeddedServerReady }; });
ipcMain.handle("agent:refresh", async () => { await worker.sendHeartbeat(); return { ...worker.getSnapshot(), embeddedServerReady }; });
ipcMain.handle("agent:open-studio", () => { openStudioInBrowser(); return { ok: true }; });
ipcMain.handle("agent:install-plugin", () => {
  const res = worker.installPlugin();
  return { ...res, state: { ...worker.getSnapshot(), embeddedServerReady } };
});
ipcMain.handle("agent:add-folder", async () => {
  const r = await dialog.showOpenDialog(mainWin, { properties: ["openDirectory"] });
  if (!r.canceled && r.filePaths.length) {
    worker.setAllowedDirectories([...worker.config.allowedDirectories, ...r.filePaths]);
  }
  return { ...worker.getSnapshot(), embeddedServerReady };
});
ipcMain.handle("agent:open-logs", () => {
  shell.showItemInFolder(worker.getSnapshot().logFile);
});
