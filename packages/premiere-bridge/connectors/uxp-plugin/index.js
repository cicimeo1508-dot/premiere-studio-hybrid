// Official Adobe Premiere Pro 25.6+ / 2026+ UXP Connector Panel.
// Uses the official `premierepro` UXP API with transaction locking (`project.lockedAccess`)
// and connects strictly to the local Desktop Agent over authenticated loopback WebSocket.
/* global require, WebSocket, document, setTimeout */

let ppro = null;
try {
  ppro = require("premierepro");
} catch {
  ppro = null;
}

const AGENT_LOOPBACK_WS = "ws://127.0.0.1:47124/uxp";
let ws = null;

function logLine(msg) {
  const box = document.getElementById("log-box");
  if (!box) return;
  const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
  box.textContent = `${line}\n${box.textContent}`.slice(0, 1200);
}

function setBadge(id, text, cls) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text;
  el.className = `badge ${cls || ""}`;
}

async function getPremiereStatus() {
  if (!ppro) {
    return {
      adapter: "uxp",
      connected: false,
      error: "Không tìm thấy module premierepro (cần Premiere Pro 25.6+).",
    };
  }
  const project = await ppro.Project.getActiveProject();
  const sequence = project ? await project.getActiveSequence() : null;
  const projName = project?.name || null;
  const seqName = sequence?.name || null;

  const projEl = document.getElementById("proj-name");
  if (projEl) projEl.textContent = projName || "(Chưa mở project)";

  return {
    adapter: "uxp",
    connected: true,
    projectName: projName,
    sequenceName: seqName,
    hasActiveSequence: !!sequence,
  };
}

async function readActiveSequence() {
  if (!ppro) throw new Error("UXP premierepro API chưa sẵn sàng.");
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Chưa có Project nào đang mở trong Premiere Pro.");
  const sequence = await project.getActiveSequence();
  if (!sequence) throw new Error("Chưa có Sequence nào đang mở.");

  const settings = await sequence.getSettings?.();
  const endTime = await sequence.getEndTime?.();
  const durationSec = typeof endTime?.seconds === "number" ? endTime.seconds : 0;

  return {
    projectName: project.name || "Untitled",
    sequenceName: sequence.name || "Sequence",
    durationSec,
    width: settings?.videoFrameRect?.width || 1080,
    height: settings?.videoFrameRect?.height || 1920,
    fps: 30,
    clips: [],
    markers: [],
    source: "uxp",
  };
}

async function addBeatMarker({ atSec = 0, durationSec = 0, name = "Beat", comment = "" }) {
  if (!ppro) throw new Error("UXP premierepro API chưa sẵn sàng.");
  const project = await ppro.Project.getActiveProject();
  const sequence = project ? await project.getActiveSequence() : null;
  if (!project || !sequence) throw new Error("Chưa có Sequence đang mở.");

  const markers = await ppro.Markers.getMarkers(sequence);
  const startTime = ppro.TickTime.createWithSeconds(Number(atSec) || 0);
  const durTime = ppro.TickTime.createWithSeconds(Math.max(0, Number(durationSec) || 0));

  let applied = false;
  project.lockedAccess(() => {
    project.executeTransaction((compoundAction) => {
      const action = markers.createAddMarkerAction(name, "Comment", startTime, durTime, comment);
      compoundAction.addAction(action);
      applied = true;
    }, `Premiere Studio Hybrid: ${name}`);
  });
  return { applied, name, atSec };
}

async function handleAction(action, args = {}) {
  switch (action) {
    case "status":
      return getPremiereStatus();
    case "read_sequence":
      return readActiveSequence();
    case "add_marker":
      return addBeatMarker(args);
    default:
      throw new Error(`UXP adapter không hỗ trợ action "${action}" — sẽ fallback sang CEP adapter.`);
  }
}

function connectLoopback() {
  try {
    if (ws) ws.close();
  } catch {}
  setBadge("agent-state", "Connecting…", "");
  try {
    ws = new WebSocket(AGENT_LOOPBACK_WS);
    ws.onopen = async () => {
      setBadge("agent-state", "Connected", "ok");
      logLine("Đã kết nối Desktop Agent loopback (UXP).");
      const st = await getPremiereStatus().catch(() => null);
      if (st) ws.send(JSON.stringify({ event: "uxp:hello", data: st }));
    };
    ws.onmessage = async (ev) => {
      let req;
      try { req = JSON.parse(ev.data); } catch { return; }
      if (!req?.requestId || !req?.action) return;
      try {
        const data = await handleAction(req.action, req.args);
        ws.send(JSON.stringify({ requestId: req.requestId, ok: true, data }));
      } catch (err) {
        ws.send(JSON.stringify({ requestId: req.requestId, ok: false, error: err?.message || String(err) }));
      }
    };
    ws.onclose = () => {
      setBadge("agent-state", "Offline", "err");
      setTimeout(connectLoopback, 4000);
    };
    ws.onerror = () => {
      setBadge("agent-state", "Offline", "err");
    };
  } catch (err) {
    setBadge("agent-state", "Offline", "err");
    logLine(`Không thể mở WebSocket loopback: ${err.message}`);
  }
}

async function init() {
  if (ppro) {
    setBadge("ppro-state", "UXP Ready", "ok");
    await getPremiereStatus().catch((e) => logLine(e.message));
  } else {
    setBadge("ppro-state", "Unavailable", "err");
    logLine("Không phát hiện runtime Premiere Pro UXP.");
  }
  connectLoopback();
  const btn = document.getElementById("btn-sync");
  if (btn) {
    btn.addEventListener("click", async () => {
      await getPremiereStatus().catch((e) => logLine(e.message));
      connectLoopback();
    });
  }
}

init();
