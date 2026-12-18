// Automated Multi-Device Hybrid E2E Integration Test (Phase 6 Verification)
// Simulates Computer A + Computer B connected under the same user account to the real Cloud API + WS Hub:
// 1. Auth (Register, Login, /me) + Encrypted BYOK AI Config (verifies NO plaintext secret on disk)
// 2. Multi-Device Pairing: Computer A (6-char Pairing Code) & Computer B (Email/Password), Live Premiere Detection, Rename
// 3. Cloud Sync: Projects & Client Styles
// 4. Strict 2-Phase Scene Design Workflow:
//    - Phase 1: Computer A runs ANALYZE_SEQUENCE (read-only) -> uploads real Preview JPG + AI Beat proposal (0 selected)
//    - Negative Gate: confirm-build MUST FAIL (HTTP 400) while any Beat is unselected
//    - Phase 1 Selection: select Options for every Beat -> verify session remains in "preview" (ZERO auto-build)
//    - Phase 2 Approval: confirm-build targeting Computer B (multi-device switch!) -> locks strictLock manifest -> BUILD_TIMELINE completes
// 5. SessionMutexLock concurrency guard + Task Idempotency + Cancel/Retry
// 6. Device Revocation: revoke Computer B -> WS closes immediately & token is rejected
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DesktopAgentWorker } from "../apps/desktop-agent/src/worker.js";
import { SessionMutexLock, detectInstalledPremiere } from "../packages/premiere-bridge/src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18787;
const API_URL = `http://127.0.0.1:${TEST_PORT}`;

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "psh-e2e-"));
const dataDir = path.join(tmpBase, "cloud-data");
const agentADir = path.join(tmpBase, "agent-a");
const agentBDir = path.join(tmpBase, "agent-b");

// Minimal valid 1x1 JPEG bytes for preview frame upload verification
const TINY_JPG_B64 =
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";

async function api(route, { method = "GET", token = null, body = undefined } = {}) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${API_URL}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: res.status, ok: res.ok, json };
}

async function waitFor(fn, { timeoutMs = 15000, intervalMs = 150, label = "condition" } = {}) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timeout chờ ${label}${lastErr ? `: ${lastErr.message}` : ""}`);
}

function attachDeterministicBridgeStub(worker, label) {
  // Keeps real detectInstalledPremiere() while stubbing active Premiere execution so headless tests pass even when Premiere UI is closed
  const realDetected = detectInstalledPremiere();
  const ver = realDetected.installedVersions[0] || "Adobe Premiere Pro 2026";
  worker.bridge.probeStatus = async () => ({
    agentStatus: worker.bridge.lock.isLocked() ? "busy" : "online",
    premiereStatus: {
      installedVersions: realDetected.installedVersions.length ? realDetected.installedVersions : [ver],
      supported: true,
      running: true,
      activeVersion: ver,
      adapter: "uxp",
      connected: true,
      activeProject: `${label}_Retinol_Demo.prproj`,
      activeSequence: "Retinol_ThaiKy_Minimal_V3",
      error: null,
    },
  });
  worker.bridge.readActiveSequence = async () => ({
    projectName: `${label}_Retinol_Demo.prproj`,
    sequenceName: "Retinol_ThaiKy_Minimal_V3",
    duration: 24.0,
    playhead: 2.0,
    width: 1080,
    height: 1920,
    fps: 30,
    videoClips: [
      { name: "A_Roll_Hook.mp4", startSec: 0, endSec: 6.0 },
      { name: "A_Roll_Body1.mp4", startSec: 6.0, endSec: 15.0 },
      { name: "A_Roll_CTA.mp4", startSec: 15.0, endSec: 24.0 },
    ],
    audioClips: [],
    markers: [],
  });
  worker.bridge.capturePreviewFrames = async (targets) =>
    targets.map((t, i) => ({
      beatId: typeof t === "object" ? t.beatId : `beat-${i + 1}`,
      atSec: typeof t === "object" ? t.atSec : t,
      filename: `e2e_${i + 1}.jpg`,
      base64: TINY_JPG_B64,
    }));
  worker.bridge.executeConfirmedBuildManifest = async (taskId, manifest, onProgress) => {
    assert.equal(manifest.strictLock, true, "Manifest must enforce strictLock=true");
    assert.ok(Array.isArray(manifest.lockedBeats) && manifest.lockedBeats.length > 0, "Manifest must have lockedBeats");
    return worker.bridge.lock.runExclusive(taskId, async () => {
      onProgress?.({ progress: 55, currentStep: 2, stepMessage: `Đang dựng ${manifest.lockedBeats.length} beat đã khóa trên ${label}…` });
      await new Promise((r) => setTimeout(r, 80));
      onProgress?.({ progress: 95, currentStep: 3, stepMessage: `Hoàn tất áp dụng Scene Design trên ${label}.` });
      return {
        appliedBeats: manifest.lockedBeats.length,
        deviceLabel: label,
        adapter: "uxp",
        strictLock: true,
      };
    });
  };
}

async function run() {
  console.log("=== [E2E] Bắt đầu kiểm thử hệ thống Premiere Studio Hybrid (Multi-Device) ===");
  const detectedLocal = detectInstalledPremiere();
  console.log(`[1/7] Phát hiện Premiere cục bộ trên máy Windows này:`, {
    found: detectedLocal.found,
    installedVersions: detectedLocal.installedVersions,
    supported: detectedLocal.supported,
    uxpCapable: detectedLocal.uxpCapable,
    running: detectedLocal.running,
  });

  // Spawn isolated Cloud API Worker
  const serverProc = spawn(process.execPath, [path.join(ROOT, "apps/api-worker/src/server.js")], {
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      HOST: "127.0.0.1",
      PSH_DATA_DIR: dataDir,
      SUPABASE_URL: "",
      SUPABASE_ANON_KEY: "",
      SUPABASE_SERVICE_ROLE_KEY: "",
      APP_ENCRYPTION_SECRET: "e2e-test-jwt-secret-key-at-least-32-chars",
      GEMINI_API_KEY: "", // deterministic offline AI path for CI repeatability
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let serverStderr = "";
  serverProc.stderr.on("data", (d) => { serverStderr += d.toString(); });

  let agentA = null;
  let agentB = null;

  try {
    await waitFor(async () => {
      const r = await api("/health").catch(() => null);
      return r?.ok && r.json?.ok;
    }, { label: "API server /health" });
    console.log("[2/7] Cloud API Worker + WS Hub khởi chạy OK tại", API_URL);

    // 0. Zero-Login Open Workspace & Auto-Pair verification
    const openSess = await api("/api/workspace/session");
    assert.equal(openSess.status, 200, "Zero-login /api/workspace/session must succeed without credentials");
    assert.equal(openSess.json.openMode, true);
    assert.ok(openSess.json.token, "Zero-login session must issue working token");
    const autoPairRes = await api("/api/devices/auto-pair", {
      method: "POST",
      body: { name: "Zero-Login PC", hostname: "FRIEND-PC", osVersion: "Windows 11", agentVersion: "1.0.0" },
    });
    assert.equal(autoPairRes.status, 200, "Zero-login /api/devices/auto-pair must succeed without pairing code");
    assert.ok(autoPairRes.json.deviceToken);
    console.log("[2b/7] Zero-Login Open Workspace (/api/workspace/session + /api/devices/auto-pair) PASS.");

    // 1. Register + Login + Encrypted BYOK AI Config
    const email = "creator@premierestudio.test";
    const password = "StrongPassword!2026";
    const reg = await api("/api/auth/register", {
      method: "POST",
      body: { email, password, displayName: "Senior Editor" },
    });
    assert.equal(reg.status, 201, `Register failed: ${JSON.stringify(reg.json)}`);
    const token = reg.json.token;

    const me = await api("/api/auth/me", { token });
    assert.equal(me.status, 200);
    assert.equal(me.json.user.email, email);

    const fakeByokKey = "AIzaSy-TEST-SECRET-DO-NOT-STORE-PLAINTEXT-998877";
    const aiSave = await api("/api/ai-config", {
      method: "PUT",
      token,
      body: { modelName: "gemini-2.5-pro", apiKey: fakeByokKey },
    });
    assert.equal(aiSave.status, 200);
    assert.equal(aiSave.json.config.hasCustomApiKey, true);

    const rawDbText = fs.readFileSync(path.join(dataDir, "db.json"), "utf8");
    assert.equal(rawDbText.includes(fakeByokKey), false, "CRITICAL: BYOK API key must be encrypted, never plaintext in db.json!");
    assert.equal(rawDbText.includes(password), false, "CRITICAL: Password must be scrypt hashed, never plaintext in db.json!");
    console.log("[3/7] Auth JWT + Mã hóa AES-256-GCM BYOK & Scrypt Password PASS.");

    // 2. Pair Computer A (6-char Pairing Code) & Computer B (Email/Password)
    const codeRes = await api("/api/devices/pairing-code", { method: "POST", token });
    assert.equal(codeRes.status, 200);
    assert.equal(codeRes.json.code.length, 6);

    agentA = new DesktopAgentWorker({ configDir: agentADir, apiUrl: API_URL, deviceName: "Computer A (Home)" });
    agentB = new DesktopAgentWorker({ configDir: agentBDir, apiUrl: API_URL, deviceName: "Computer B (Office)" });
    attachDeterministicBridgeStub(agentA, "ComputerA");
    attachDeterministicBridgeStub(agentB, "ComputerB");

    await agentA.pair({ apiUrl: API_URL, pairingCode: codeRes.json.code, deviceName: "Computer A (Home)" });
    await agentB.pair({ apiUrl: API_URL, email, password, deviceName: "Computer B (Office)" });

    const devAId = agentA.config.deviceId;
    const devBId = agentB.config.deviceId;
    assert.notEqual(devAId, devBId, "Computer A and B must have distinct Device IDs");

    await waitFor(async () => {
      const list = await api("/api/devices", { token });
      const a = list.json.devices?.find((d) => d.id === devAId);
      const b = list.json.devices?.find((d) => d.id === devBId);
      return a?.status === "online" && b?.status === "online";
    }, { label: "Computer A & B online" });

    // Rename Computer A
    const renameRes = await api(`/api/devices/${devAId}`, {
      method: "PATCH",
      token,
      body: { name: "Windows Studio A (Renamed)" },
    });
    assert.equal(renameRes.status, 200);
    assert.equal(renameRes.json.device.name, "Windows Studio A (Renamed)");
    console.log("[4/7] Multi-Device Pairing (Code + Password), Online Presence & Rename PASS.");

    // 3. Cloud Sync: Project & Styles
    const stylesRes = await api("/api/styles", { token });
    assert.ok(stylesRes.json.styles.length >= 3, "Default client styles should be seeded");
    const projRes = await api("/api/projects", {
      method: "POST",
      token,
      body: { name: "Retinol Thai Ky — Campaign 2026", clientName: "BS Vi Anh", aspectRatio: "9:16" },
    });
    assert.equal(projRes.status, 201);
    const projectId = projRes.json.project.id;

    // 4. Strict 2-Phase Scene Design Workflow
    // Phase 1A: Dispatch Read-Only Sequence Analysis to Computer A
    const analyzeRes = await api(`/api/projects/${projectId}/scene-design/analyze-sequence`, {
      method: "POST",
      token,
      body: { deviceId: devAId, useWhisper: false },
    });
    assert.equal(analyzeRes.status, 202);
    const analyzeTaskId = analyzeRes.json.task.id;

    await waitFor(async () => {
      const t = await api(`/api/tasks/${analyzeTaskId}`, { token });
      return t.json.task?.status === "completed";
    }, { label: "ANALYZE_SEQUENCE completion on Computer A" });

    const sceneAfterAnalyze = await api(`/api/projects/${projectId}/scene-design`, { token });
    assert.equal(sceneAfterAnalyze.status, 200);
    const { session, beats } = sceneAfterAnalyze.json;
    assert.equal(session.phase, "preview", "Session MUST stay in Phase 1 'preview' after analysis");
    assert.ok(beats.length >= 3, "AI must generate beats from Sequence");
    assert.ok(beats.every((b) => !b.selectedOptionId), "All beats must start unselected awaiting user review");
    assert.ok(beats.some((b) => b.previewFrameUrl && b.previewFrameUrl.startsWith("/api/media/previews/")), "Real preview JPG URL must be stored");

    // Verify Preview JPG is actually served over HTTP
    const imgRes = await fetch(`${API_URL}${beats[0].previewFrameUrl}`);
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers.get("content-type"), "image/jpeg");

    // Phase 1B: NEGATIVE GATE — confirm-build MUST FAIL when beats are unselected!
    const blockedBuild = await api(`/api/projects/${projectId}/scene-design/confirm-build`, {
      method: "POST",
      token,
      body: { deviceId: devBId },
    });
    assert.equal(blockedBuild.status, 400, "confirm-build MUST be blocked while beats remain unselected!");

    // Phase 1C: User explicitly selects an Option for EVERY Beat (still ZERO Premiere mutation!)
    for (const b of beats) {
      const chosen = b.options[0];
      assert.ok(chosen?.id, "Each beat must have design options");
      const patch = await api(`/api/scene-beats/${b.id}`, {
        method: "PATCH",
        token,
        body: { selectedOptionId: chosen.id },
      });
      assert.equal(patch.status, 200);
      assert.equal(patch.json.session.phase, "preview", "Selecting options must NOT auto-start build!");
    }

    // Phase 2: Explicit User Approval -> SAVE & START BUILD TIMELINE targeting Computer B!
    const confirmRes = await api(`/api/projects/${projectId}/scene-design/confirm-build`, {
      method: "POST",
      token,
      body: { deviceId: devBId },
    });
    assert.equal(confirmRes.status, 202, `Confirm build failed: ${JSON.stringify(confirmRes.json)}`);
    assert.equal(confirmRes.json.confirmed, true);
    assert.equal(confirmRes.json.manifest.strictLock, true);
    assert.equal(confirmRes.json.task.deviceId, devBId);
    const buildTaskId = confirmRes.json.task.id;

    await waitFor(async () => {
      const t = await api(`/api/tasks/${buildTaskId}`, { token });
      return t.json.task?.status === "completed";
    }, { label: "BUILD_TIMELINE completion on Computer B" });

    const sceneDone = await api(`/api/projects/${projectId}/scene-design`, { token });
    assert.equal(sceneDone.json.session.phase, "completed");
    console.log("[5/7] 2-Phase Scene Design (Read-only Preview on PC A -> Block Unselected -> Approved Build on PC B) PASS.");

    // 5. SessionMutexLock + Idempotency + Cancel/Retry
    const mutex = new SessionMutexLock();
    const order = [];
    await Promise.all([
      mutex.runExclusive("job-1", async () => {
        order.push("start-1");
        await new Promise((r) => setTimeout(r, 60));
        order.push("end-1");
      }),
      mutex.runExclusive("job-2", async () => {
        order.push("start-2");
        order.push("end-2");
      }),
    ]);
    assert.deepEqual(order, ["start-1", "end-1", "start-2", "end-2"], "SessionMutexLock must strictly serialize Premiere operations");

    const idemKey = "e2e-idem-key-001";
    const t1 = await api("/api/tasks", {
      method: "POST",
      token,
      body: { deviceId: devAId, projectId, taskType: "CHECK_ASSETS", idempotencyKey: idemKey, payload: { mediaPaths: [] } },
    });
    const t2 = await api("/api/tasks", {
      method: "POST",
      token,
      body: { deviceId: devAId, projectId, taskType: "CHECK_ASSETS", idempotencyKey: idemKey, payload: { mediaPaths: [] } },
    });
    assert.equal(t1.json.task.id, t2.json.task.id, "Duplicate idempotencyKey must return the exact same task");

    // Cancel & Retry test on an offline/paused flow
    agentA.disconnect();
    const queuedTask = await api("/api/tasks", {
      method: "POST",
      token,
      body: { deviceId: devAId, projectId, taskType: "CHECK_ASSETS", payload: { mediaPaths: [] } },
    });
    assert.equal(queuedTask.status, 202);
    const cancelled = await api(`/api/tasks/${queuedTask.json.task.id}/cancel`, { method: "POST", token });
    assert.equal(cancelled.json.task.status, "cancelled");
    const retried = await api(`/api/tasks/${queuedTask.json.task.id}/retry`, { method: "POST", token });
    assert.equal(retried.json.task.status, "queued");
    console.log("[6/7] SessionMutexLock, Task Idempotency, Cancel & Retry PASS.");

    // 6. Device Revocation on Computer B
    const bTokenBefore = agentB._getDeviceToken();
    const revokeRes = await api(`/api/devices/${devBId}/revoke`, { method: "POST", token });
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.json.revoked, true);

    await waitFor(() => !agentB.isPaired() && agentB.status === "offline", {
      label: "Computer B immediate disconnect & token wipe after revoke",
    });

    // Ensure revoked token is rejected by upload endpoint
    const rejectedUpload = await fetch(`${API_URL}/api/media/upload-preview`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-device-token": bTokenBefore },
      body: JSON.stringify({ filename: "x.jpg", base64: TINY_JPG_B64 }),
    });
    assert.equal(rejectedUpload.status, 401, "Revoked device token MUST be rejected with HTTP 401");
    console.log("[7/7] Device Revocation (Immediate WS kick + HTTP 401 rejection) PASS.");

    console.log("\n✅ TẤT CẢ 7 NHÓM KIỂM THỬ HYBRID MULTI-DEVICE E2E ĐỀU ĐẠT 100%!");
  } finally {
    try { agentA?.disconnect(); } catch {}
    try { agentB?.disconnect(); } catch {}
    try { serverProc.kill(); } catch {}
    try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch {}
    if (serverStderr.trim()) {
      console.error("[API Worker stderr]:", serverStderr);
    }
  }
}

run().catch((err) => {
  console.error("\n❌ E2E TEST FAILED:", err);
  process.exit(1);
});
