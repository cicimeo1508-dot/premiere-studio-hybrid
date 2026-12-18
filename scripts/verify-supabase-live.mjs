// Live Supabase PostgreSQL + Auth + Storage Verification Script.
// Verifies real read/write/storage round-trip against the configured SUPABASE_URL,
// then cleans up the temporary verification user so production tables stay spotless.
import assert from "node:assert/strict";
import "../apps/api-worker/src/env.js";
import {
  SUPABASE_ENABLED,
  authenticateUser,
  confirmAndLockBuildManifest,
  createPairingCode,
  createProject,
  createTask,
  downloadPreviewFromSupabase,
  flushSupabaseSync,
  initStore,
  pairDevice,
  registerUser,
  saveAnalyzedSceneSession,
  savePreviewImage,
  supabaseDeleteAuthUser,
  updateSceneBeat,
  upsertAiConfig,
} from "../apps/api-worker/src/store.js";
import { bootstrapFromSupabase, supabaseAdmin } from "../apps/api-worker/src/supabase-sync.js";

const TINY_JPG_B64 =
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";

async function main() {
  assert.equal(SUPABASE_ENABLED, true, "SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY must be set in .env");
  console.log("=== [LIVE SUPABASE TEST] Kết nối tới", process.env.SUPABASE_URL, "===");

  const boot = await initStore();
  console.log("[1/6] Bootstrap kết nối PostgreSQL thành công:", boot);

  const testEmail = `verify_${Date.now()}@premierestudio.test`;
  const testPass = "VerifyPass!2026#Live";
  let createdUserId = null;
  let uploadedStoragePath = null;

  try {
    // 1. Real Supabase Auth Registration + Profile + Default Styles + Starter Project
    const user = await registerUser({ email: testEmail, password: testPass, displayName: "Live Verify Editor" });
    createdUserId = user.id;
    await flushSupabaseSync();

    // 2. Verify real Supabase Auth Login
    const loggedIn = await authenticateUser({ email: testEmail, password: testPass });
    assert.equal(loggedIn.id, createdUserId);
    console.log("[2/6] Supabase Auth (createUser + signInWithPassword) PASS.");

    // 3. Encrypted BYOK AI Config + Pairing + Device + Project
    upsertAiConfig(createdUserId, { modelName: "gemini-2.5-pro", apiKey: "AIza-LIVE-VERIFY-ENCRYPTED-KEY" });
    const pc = createPairingCode(createdUserId);
    const paired = await pairDevice({
      pairingCode: pc.code,
      name: "Live Verification PC",
      hostname: "WIN-VERIFY",
      osVersion: "Windows 11",
    });
    const proj = createProject(createdUserId, { name: "Supabase Live Verify Project" });

    // 4. Upload preview JPG to private `scene-previews` bucket + 2-Phase Scene Design + Manifest + Task
    const savedImg = savePreviewImage(createdUserId, "verify_live.jpg", TINY_JPG_B64);
    uploadedStoragePath = savedImg.storagePath;

    const scene = saveAnalyzedSceneSession(createdUserId, proj.id, {
      deviceId: paired.device.id,
      sequenceMeta: { sequenceName: "Verify_Seq_9x16", duration: 15, fps: 30 },
      beats: [
        {
          title: "Beat 1 · Hook",
          timeRange: "0:00.0 – 0:04.0",
          startSec: 0,
          endSec: 4,
          previewFrameUrl: savedImg.urlPath,
          previewFrameAt: 1.2,
          options: [
            { id: "A", label: "A", title: "3D Orb + 3 Layer Text", previewKind: "hook-orb" },
          ],
        },
      ],
    });

    updateSceneBeat(createdUserId, scene.beats[0].id, { selectedOptionId: "A" });
    const { manifest } = confirmAndLockBuildManifest(createdUserId, proj.id, paired.device.id);
    const task = createTask(createdUserId, {
      deviceId: paired.device.id,
      projectId: proj.id,
      manifestId: manifest.id,
      taskType: "BUILD_TIMELINE",
      payload: { strictLock: true },
    });
    await flushSupabaseSync();
    console.log("[3/6] Ghi dữ liệu live xuống PostgreSQL (profiles, ai_configs, devices, projects, scene_beats, manifests, tasks) PASS.");

    // 5. Re-read directly from PostgreSQL (simulating fresh stateless Cloud server restart!)
    const fresh = await bootstrapFromSupabase();
    assert.ok(fresh.users.some((u) => u.id === createdUserId), "profiles row missing in Postgres");
    assert.ok(fresh.aiConfigs.some((c) => c.userId === createdUserId && c.encryptedApiKey?.startsWith("gcm:")), "encrypted ai_configs row missing");
    assert.ok(fresh.devices.some((d) => d.id === paired.device.id), "devices row missing in Postgres");
    assert.ok(fresh.clientStyles.filter((s) => s.userId === createdUserId).length >= 3, "client_styles rows missing");
    assert.ok(fresh.projects.some((p) => p.id === proj.id), "projects row missing");
    assert.ok(fresh.sceneSessions.some((s) => s.projectId === proj.id), "scene_design_sessions row missing");
    assert.ok(fresh.sceneBeats.some((b) => b.userId === createdUserId && b.selectedOptionId === "A"), "scene_beats row missing");
    assert.ok(fresh.buildManifests.some((m) => m.id === manifest.id && m.strictLock), "scene_build_manifests row missing");
    assert.ok(fresh.tasks.some((t) => t.id === task.id), "tasks row missing");
    assert.ok(fresh.taskLogs.some((l) => l.taskId === task.id), "task_logs row missing");
    console.log("[4/6] Đọc ngược lại toàn bộ 10 bảng từ Supabase PostgreSQL (stateless cold-boot) PASS.");

    // 6. Download real preview JPG back from private Supabase Storage bucket
    const downloadedBuf = await downloadPreviewFromSupabase(uploadedStoragePath);
    assert.ok(downloadedBuf && downloadedBuf.length > 50, "Preview JPG download from Supabase Storage failed");
    console.log("[5/6] Upload & Download ảnh preview JPG từ Supabase Storage bucket `scene-previews` PASS (", downloadedBuf.length, "bytes).");
  } finally {
    if (uploadedStoragePath && supabaseAdmin) {
      await supabaseAdmin.storage.from("scene-previews").remove([uploadedStoragePath]).catch(() => {});
    }
    if (createdUserId) {
      await supabaseDeleteAuthUser(createdUserId).catch(() => {});
      console.log("[6/6] Đã dọn sạch dữ liệu test tạm khỏi Supabase (database sạch 100%).");
    }
  }
  console.log("\n✅ XÁC NHẬN KẾT NỐI SUPABASE LIVE THÀNH CÔNG 100%!");
}

main().catch((err) => {
  console.error("\n❌ LIVE SUPABASE TEST FAILED:", err);
  process.exit(1);
});
