// Live Supabase PostgreSQL + Auth + Storage Synchronization Engine.
// Active whenever SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are configured.
import "./env.js";
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = (process.env.SUPABASE_URL || "").trim();
const SUPABASE_ANON_KEY = (process.env.SUPABASE_ANON_KEY || "").trim();
const SUPABASE_SERVICE_ROLE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();

export const SUPABASE_ENABLED = !!(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);

export const supabaseAdmin = SUPABASE_ENABLED
  ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    })
  : null;

const supabaseAuthClient = SUPABASE_ENABLED && SUPABASE_ANON_KEY
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    })
  : null;

let writeChain = Promise.resolve();

function enqueueWrite(taskFn) {
  writeChain = writeChain
    .then(() => taskFn())
    .catch((err) => {
      console.error("[SupabaseSync] Write warning:", err?.message || err);
    });
  return writeChain;
}

export async function flushSupabaseSync() {
  await writeChain;
}

// ---------- AUTH ----------
export async function supabaseRegisterUser({ email, password, displayName }) {
  if (!supabaseAdmin) return null;
  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { display_name: displayName },
  });
  if (error) {
    if (/already|registered|exists/i.test(error.message)) {
      throw new Error("Email này đã được đăng ký.");
    }
    throw new Error(`Supabase Auth lỗi: ${error.message}`);
  }
  return data.user;
}

export async function supabaseSignIn({ email, password }) {
  if (!supabaseAuthClient) return null;
  const { data, error } = await supabaseAuthClient.auth.signInWithPassword({ email, password });
  if (error || !data?.user) {
    throw new Error("Sai email hoặc mật khẩu.");
  }
  return data.user;
}

export async function supabaseDeleteAuthUser(userId) {
  if (!supabaseAdmin) return;
  await supabaseAdmin.auth.admin.deleteUser(userId);
}

// ---------- BOOTSTRAP HYDRATION FROM POSTGRESQL ----------
export async function bootstrapFromSupabase() {
  if (!supabaseAdmin) return null;

  const [
    profilesRes,
    aiConfigsRes,
    pairingRes,
    devicesRes,
    stylesRes,
    projectsRes,
    sessionsRes,
    beatsRes,
    manifestsRes,
    tasksRes,
    logsRes,
  ] = await Promise.all([
    supabaseAdmin.from("profiles").select("*"),
    supabaseAdmin.from("ai_configs").select("*"),
    supabaseAdmin.from("pairing_codes").select("*"),
    supabaseAdmin.from("devices").select("*"),
    supabaseAdmin.from("client_styles").select("*"),
    supabaseAdmin.from("projects").select("*"),
    supabaseAdmin.from("scene_design_sessions").select("*"),
    supabaseAdmin.from("scene_beats").select("*"),
    supabaseAdmin.from("scene_build_manifests").select("*"),
    supabaseAdmin.from("tasks").select("*").order("created_at", { ascending: false }).limit(500),
    supabaseAdmin.from("task_logs").select("*").order("id", { ascending: false }).limit(1500),
  ]);

  const firstErr = [
    profilesRes, aiConfigsRes, pairingRes, devicesRes, stylesRes,
    projectsRes, sessionsRes, beatsRes, manifestsRes, tasksRes, logsRes,
  ].find((r) => r.error)?.error;

  if (firstErr) {
    throw new Error(`Không thể tải dữ liệu khởi tạo từ Supabase: ${firstErr.message}`);
  }

  return {
    users: (profilesRes.data || []).map((p) => ({
      id: p.id,
      email: p.email || "",
      displayName: p.display_name || "",
      passwordHash: null, // Managed by Supabase Auth
      plan: p.plan || "pro",
      preferences: p.preferences || { language: "vi", defaultAspect: "9:16", defaultFps: 30 },
      createdAt: p.created_at,
      updatedAt: p.updated_at,
    })),
    aiConfigs: (aiConfigsRes.data || []).map((c) => ({
      id: c.id,
      userId: c.user_id,
      provider: c.provider,
      modelName: c.model_name,
      encryptedApiKey: c.encrypted_api_key,
      whisperMode: c.whisper_mode,
      settings: c.settings || {},
      createdAt: c.created_at,
      updatedAt: c.updated_at,
    })),
    pairingCodes: (pairingRes.data || []).map((p) => ({
      code: p.code,
      userId: p.user_id,
      expiresAt: p.expires_at,
      createdAt: p.created_at,
    })),
    devices: (devicesRes.data || []).map((d) => ({
      id: d.id,
      userId: d.user_id,
      name: d.name,
      hostname: d.hostname || "",
      osVersion: d.os_version || "",
      agentVersion: d.agent_version || "1.0.0",
      status: "offline", // Fresh server starts offline until agent reconnects over WS
      premiereStatus: d.premiere_status || {},
      capabilities: d.capabilities || {},
      allowedDirectories: d.allowed_directories || [],
      localWorkspaceMap: d.local_workspace_map || {},
      tokenHash: d.token_hash,
      revokedAt: d.revoked_at,
      lastSeenAt: d.last_seen_at,
      createdAt: d.created_at,
      updatedAt: d.updated_at,
    })),
    clientStyles: (stylesRes.data || []).map((s) => ({
      id: s.id,
      userId: s.user_id,
      slug: s.slug,
      name: s.name,
      clientName: s.client_name || "",
      isPreset: !!s.is_preset,
      isActive: !!s.is_active,
      metrics: s.metrics || {},
      analysis: s.analysis || {},
      notes: s.notes || "",
      createdAt: s.created_at,
      updatedAt: s.updated_at,
    })),
    projects: (projectsRes.data || []).map((p) => ({
      id: p.id,
      userId: p.user_id,
      activeStyleId: p.active_style_id || null,
      name: p.name,
      description: p.description || "",
      targetAspect: p.target_aspect || "9:16",
      targetFps: Number(p.target_fps || 30),
      sequenceMeta: p.sequence_meta || {},
      requiredAssets: p.required_assets || [],
      devicePaths: p.device_paths || {},
      createdAt: p.created_at,
      updatedAt: p.updated_at,
    })),
    sceneSessions: (sessionsRes.data || []).map((s) => ({
      id: s.id,
      userId: s.user_id,
      projectId: s.project_id,
      deviceId: s.device_id || null,
      sequenceName: s.sequence_name || "",
      phase: s.phase || "preview",
      sequenceMeta: s.sequence_meta || {},
      createdAt: s.created_at,
      updatedAt: s.updated_at,
    })),
    sceneBeats: (beatsRes.data || []).map((b) => ({
      id: b.id,
      sessionId: b.session_id,
      userId: b.user_id,
      beatOrder: b.beat_order,
      beatKey: b.beat_key,
      title: b.title,
      timeRange: b.time_range,
      startSec: Number(b.start_sec || 0),
      endSec: Number(b.end_sec || 0),
      transcript: b.transcript || "",
      userPlan: b.user_plan || "",
      previewFrameUrl: b.preview_frame_storage_path ? `/api/media/previews/${b.preview_frame_storage_path}` : null,
      previewFrameAt: b.preview_frame_at,
      options: b.options || [],
      selectedOptionId: b.selected_option_id || null,
      activeDesign: b.active_design || null,
      updatedAt: b.updated_at,
    })),
    buildManifests: (manifestsRes.data || []).map((m) => ({
      id: m.id,
      sessionId: m.session_id,
      userId: m.user_id,
      deviceId: m.device_id,
      strictLock: !!m.strict_lock,
      lockedBeats: m.locked_beats || [],
      totalBeats: Array.isArray(m.locked_beats) ? m.locked_beats.length : 0,
      confirmedAt: m.confirmed_at,
    })),
    tasks: (tasksRes.data || []).map((t) => ({
      id: t.id,
      userId: t.user_id,
      deviceId: t.device_id,
      projectId: t.project_id || null,
      manifestId: t.manifest_id || null,
      idempotencyKey: t.idempotency_key || null,
      taskType: t.task_type,
      payload: t.payload || {},
      status: t.status,
      progress: t.progress || 0,
      currentStep: t.current_step || 0,
      stepMessage: t.step_message || "",
      retryCount: t.retry_count || 0,
      maxRetries: t.max_retries ?? 2,
      timeoutSec: t.timeout_sec ?? 600,
      checkpoint: t.checkpoint || {},
      errorMessage: t.error_message || null,
      result: t.result || null,
      createdAt: t.created_at,
      startedAt: t.started_at,
      completedAt: t.completed_at,
    })),
    taskLogs: (logsRes.data || []).reverse().map((l) => ({
      id: l.id,
      taskId: l.task_id,
      userId: l.user_id,
      level: l.level,
      stepLabel: l.step_label || "",
      message: l.message,
      meta: l.meta || {},
      createdAt: l.created_at,
    })),
  };
}

// ---------- WRITE-THROUGH MAPPERS ----------
function upsert(table, payload, onConflict = undefined) {
  if (!supabaseAdmin) return;
  return enqueueWrite(async () => {
    const query = onConflict
      ? supabaseAdmin.from(table).upsert(payload, { onConflict })
      : supabaseAdmin.from(table).upsert(payload);
    const { error } = await query;
    if (error) throw new Error(`${table} upsert: ${error.message}`);
  });
}

export function syncProfile(u) {
  return upsert("profiles", {
    id: u.id,
    email: u.email,
    display_name: u.displayName || "",
    plan: u.plan || "pro",
    preferences: u.preferences || {},
    updated_at: u.updatedAt || new Date().toISOString(),
  });
}

export function syncAiConfig(c) {
  return upsert("ai_configs", {
    id: c.id,
    user_id: c.userId,
    provider: c.provider || "gemini",
    model_name: c.modelName || "gemini-2.5-pro",
    encrypted_api_key: c.encryptedApiKey || null,
    whisper_mode: c.whisperMode || "auto",
    settings: c.settings || {},
    updated_at: c.updatedAt || new Date().toISOString(),
  }, "user_id,provider");
}

export function syncPairingCode(p) {
  return upsert("pairing_codes", {
    code: p.code,
    user_id: p.userId,
    expires_at: p.expiresAt,
  });
}

export function syncDeletePairingCode(code) {
  if (!supabaseAdmin) return;
  return enqueueWrite(async () => {
    const { error } = await supabaseAdmin.from("pairing_codes").delete().eq("code", code);
    if (error) throw new Error(`pairing_codes delete: ${error.message}`);
  });
}

export function syncDevice(d) {
  return upsert("devices", {
    id: d.id,
    user_id: d.userId,
    name: d.name,
    hostname: d.hostname || "",
    os_version: d.osVersion || "",
    agent_version: d.agentVersion || "1.0.0",
    status: d.status || "offline",
    premiere_status: d.premiereStatus || {},
    capabilities: d.capabilities || {},
    allowed_directories: d.allowedDirectories || [],
    local_workspace_map: d.localWorkspaceMap || {},
    token_hash: d.tokenHash,
    revoked_at: d.revokedAt || null,
    last_seen_at: d.lastSeenAt || null,
    updated_at: d.updatedAt || new Date().toISOString(),
  });
}

export function syncClientStyle(s) {
  return upsert("client_styles", {
    id: s.id,
    user_id: s.userId,
    slug: s.slug,
    name: s.name,
    client_name: s.clientName || "",
    is_preset: !!s.isPreset,
    is_active: !!s.isActive,
    metrics: s.metrics || {},
    analysis: s.analysis || {},
    notes: s.notes || "",
    updated_at: s.updatedAt || new Date().toISOString(),
  });
}

export function syncDeleteClientStyle(styleId) {
  if (!supabaseAdmin) return;
  return enqueueWrite(async () => {
    const { error } = await supabaseAdmin.from("client_styles").delete().eq("id", styleId);
    if (error) throw new Error(`client_styles delete: ${error.message}`);
  });
}

export function syncProject(p) {
  return upsert("projects", {
    id: p.id,
    user_id: p.userId,
    active_style_id: p.activeStyleId || null,
    name: p.name,
    description: p.description || "",
    target_aspect: p.targetAspect || "9:16",
    target_fps: Number(p.targetFps || 30),
    sequence_meta: p.sequenceMeta || {},
    required_assets: p.requiredAssets || [],
    device_paths: p.devicePaths || {},
    updated_at: p.updatedAt || new Date().toISOString(),
  });
}

export function syncDeleteProject(projectId) {
  if (!supabaseAdmin) return;
  return enqueueWrite(async () => {
    const { error } = await supabaseAdmin.from("projects").delete().eq("id", projectId);
    if (error) throw new Error(`projects delete: ${error.message}`);
  });
}

export function syncSceneSession(s) {
  return upsert("scene_design_sessions", {
    id: s.id,
    user_id: s.userId,
    project_id: s.projectId,
    device_id: s.deviceId || null,
    sequence_name: s.sequenceName || "",
    phase: s.phase || "preview",
    sequence_meta: s.sequenceMeta || {},
    updated_at: s.updatedAt || new Date().toISOString(),
  });
}

function beatToRow(b) {
  const storagePath = b.previewFrameUrl?.startsWith("/api/media/previews/")
    ? b.previewFrameUrl.replace("/api/media/previews/", "")
    : b.previewFrameUrl || null;
  return {
    id: b.id,
    session_id: b.sessionId,
    user_id: b.userId,
    beat_order: b.beatOrder,
    beat_key: b.beatKey,
    title: b.title,
    time_range: b.timeRange,
    start_sec: Number(b.startSec || 0),
    end_sec: Number(b.endSec || 0),
    transcript: b.transcript || "",
    user_plan: b.userPlan || "",
    preview_frame_storage_path: storagePath,
    preview_frame_at: b.previewFrameAt ?? null,
    options: b.options || [],
    selected_option_id: b.selectedOptionId || null,
    active_design: b.activeDesign || null,
    updated_at: b.updatedAt || new Date().toISOString(),
  };
}

export function syncReplaceSceneBeats(sessionId, beats) {
  if (!supabaseAdmin) return;
  return enqueueWrite(async () => {
    const { error: delErr } = await supabaseAdmin.from("scene_beats").delete().eq("session_id", sessionId);
    if (delErr) throw new Error(`scene_beats delete: ${delErr.message}`);
    if (beats.length) {
      const { error: insErr } = await supabaseAdmin.from("scene_beats").insert(beats.map(beatToRow));
      if (insErr) throw new Error(`scene_beats insert: ${insErr.message}`);
    }
  });
}

export function syncSceneBeat(b) {
  return upsert("scene_beats", beatToRow(b));
}

export function syncBuildManifest(m) {
  return upsert("scene_build_manifests", {
    id: m.id,
    session_id: m.sessionId,
    user_id: m.userId,
    device_id: m.deviceId,
    strict_lock: !!m.strictLock,
    locked_beats: m.lockedBeats || [],
    confirmed_at: m.confirmedAt || new Date().toISOString(),
  });
}

export function syncTask(t) {
  return upsert("tasks", {
    id: t.id,
    user_id: t.userId,
    device_id: t.deviceId,
    project_id: t.projectId || null,
    manifest_id: t.manifestId || null,
    idempotency_key: t.idempotencyKey || null,
    task_type: t.taskType,
    payload: t.payload || {},
    status: t.status,
    progress: t.progress || 0,
    current_step: t.currentStep || 0,
    step_message: t.stepMessage || "",
    retry_count: t.retryCount || 0,
    max_retries: t.maxRetries ?? 2,
    timeout_sec: t.timeoutSec ?? 600,
    checkpoint: t.checkpoint || {},
    error_message: t.errorMessage || null,
    result: t.result || null,
    started_at: t.startedAt || null,
    completed_at: t.completedAt || null,
  });
}

export function syncTaskLog(l) {
  if (!supabaseAdmin) return;
  return enqueueWrite(async () => {
    const { error } = await supabaseAdmin.from("task_logs").insert({
      task_id: l.taskId,
      user_id: l.userId,
      level: l.level || "info",
      step_label: l.stepLabel || "",
      message: l.message,
      meta: l.meta || {},
    });
    if (error) throw new Error(`task_logs insert: ${error.message}`);
  });
}

// ---------- STORAGE BUCKET (scene-previews) ----------
export function syncUploadPreview(storagePath, buffer) {
  if (!supabaseAdmin) return;
  return enqueueWrite(async () => {
    const { error } = await supabaseAdmin.storage
      .from("scene-previews")
      .upload(storagePath, buffer, { contentType: "image/jpeg", upsert: true });
    if (error) throw new Error(`storage upload: ${error.message}`);
  });
}

export async function downloadPreviewFromSupabase(storagePath) {
  if (!supabaseAdmin) return null;
  const { data, error } = await supabaseAdmin.storage.from("scene-previews").download(storagePath);
  if (error || !data) return null;
  const arrBuf = await data.arrayBuffer();
  return Buffer.from(arrBuf);
}
