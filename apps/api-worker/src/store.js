// Hybrid Data Store:
// - Uses Supabase PostgreSQL + Storage automatically when SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY are provided.
// - Falls back seamlessly to an atomic local persistent store (apps/api-worker/.data/) for zero-config local/E2E runs.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CLIENT_STYLES, validateBeatsSelection } from "@psh/shared-types";
import { encryptSecret, hashPassword, randomToken, sha256, verifyPassword } from "./security.js";
import {
  SUPABASE_ENABLED as SB_ENABLED,
  bootstrapFromSupabase,
  downloadPreviewFromSupabase,
  flushSupabaseSync,
  supabaseDeleteAuthUser,
  supabaseRegisterUser,
  supabaseSignIn,
  syncAiConfig,
  syncBuildManifest,
  syncClientStyle,
  syncDeleteClientStyle,
  syncDeletePairingCode,
  syncDeleteProject,
  syncDevice,
  syncPairingCode,
  syncProfile,
  syncProject,
  syncReplaceSceneBeats,
  syncSceneBeat,
  syncSceneSession,
  syncTask,
  syncTaskLog,
  syncUploadPreview,
} from "./supabase-sync.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.PSH_DATA_DIR || path.join(HERE, "..", ".data");
export const PREVIEWS_DIR = path.join(DATA_DIR, "previews");
const DB_FILE = path.join(DATA_DIR, "db.json");

export const SUPABASE_ENABLED = SB_ENABLED;
export { downloadPreviewFromSupabase, flushSupabaseSync, supabaseDeleteAuthUser };

function emptyDb() {
  return {
    users: [],
    aiConfigs: [],
    pairingCodes: [],
    devices: [],
    clientStyles: [],
    projects: [],
    sceneSessions: [],
    sceneBeats: [],
    buildManifests: [],
    tasks: [],
    taskLogs: [],
  };
}

let db = emptyDb();

function loadDb() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
      db = { ...emptyDb(), ...parsed };
      return;
    }
  } catch {}
  db = emptyDb();
}

function saveDb() {
  if (SUPABASE_ENABLED) return; // Primary persistence is live Supabase PostgreSQL
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, DB_FILE);
}

loadDb();

export async function initStore() {
  if (!SUPABASE_ENABLED) return { mode: "local" };
  const hydrated = await bootstrapFromSupabase();
  if (hydrated) {
    db = { ...emptyDb(), ...hydrated };
  }
  return {
    mode: "supabase",
    users: db.users.length,
    devices: db.devices.length,
    projects: db.projects.length,
    tasks: db.tasks.length,
  };
}

function nowIso() {
  return new Date().toISOString();
}

function uuid() {
  return crypto.randomUUID();
}

// ---------- ZERO-LOGIN OPEN WORKSPACE ----------
const DEFAULT_WORKSPACE_EMAIL = "studio@premiere-studio.local";

export async function ensureOpenWorkspaceUser() {
  let existing = db.users.find((u) => u.email === DEFAULT_WORKSPACE_EMAIL) || db.users[0];
  if (existing) return sanitizeUser(existing);

  const user = {
    id: uuid(),
    email: DEFAULT_WORKSPACE_EMAIL,
    displayName: "Premiere Studio",
    passwordHash: null,
    plan: "pro",
    preferences: { language: "vi", defaultAspect: "9:16", defaultFps: 30 },
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };

  if (SUPABASE_ENABLED) {
    try {
      const sbUser = await supabaseRegisterUser({
        email: DEFAULT_WORKSPACE_EMAIL,
        password: `Auto_${crypto.randomBytes(16).toString("hex")}!`,
        displayName: "Premiere Studio",
      });
      user.id = sbUser.id;
    } catch {
      // If already exists in Supabase Auth, reuse local profile UUID
    }
  }

  db.users.push(user);
  syncProfile(user);

  for (const seed of DEFAULT_CLIENT_STYLES) {
    const style = {
      id: uuid(),
      userId: user.id,
      slug: seed.slug,
      name: seed.name,
      clientName: seed.client_name,
      isPreset: seed.is_preset,
      isActive: seed.is_active,
      metrics: seed.metrics,
      analysis: seed.analysis,
      notes: seed.notes,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    db.clientStyles.push(style);
    syncClientStyle(style);
  }

  const activeStyle = db.clientStyles.find((s) => s.userId === user.id && s.isActive);
  const starterProj = {
    id: uuid(),
    userId: user.id,
    activeStyleId: activeStyle?.id || null,
    name: "Dự án Video 9:16 đầu tiên",
    description: "Mở Adobe Premiere Pro, nhấn Đọc & Phân tích Sequence để bắt đầu Scene Design 2 giai đoạn.",
    targetAspect: "9:16",
    targetFps: 30,
    sequenceMeta: {},
    requiredAssets: [],
    devicePaths: {},
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  db.projects.push(starterProj);
  syncProject(starterProj);
  saveDb();
  return sanitizeUser(user);
}

export async function autoPairDevice({ deviceId, name, hostname, osVersion, agentVersion }) {
  const user = await ensureOpenWorkspaceUser();
  const rawDeviceToken = `psh_dev_${randomToken(32)}`;
  const tokenHash = sha256(rawDeviceToken);
  const existing = deviceId ? db.devices.find((d) => d.id === deviceId && d.userId === user.id && !d.revokedAt) : null;

  if (existing) {
    existing.name = name || existing.name;
    existing.hostname = hostname || existing.hostname;
    existing.osVersion = osVersion || existing.osVersion;
    existing.agentVersion = agentVersion || existing.agentVersion;
    existing.tokenHash = tokenHash;
    existing.status = "online";
    existing.lastSeenAt = nowIso();
    existing.updatedAt = nowIso();
    syncDevice(existing);
    saveDb();
    return { device: sanitizeDevice(existing), deviceToken: rawDeviceToken, user };
  }

  const device = {
    id: deviceId || uuid(),
    userId: user.id,
    name: String(name || hostname || `Windows PC #${db.devices.filter((d) => d.userId === user.id).length + 1}`).trim(),
    hostname: String(hostname || ""),
    osVersion: String(osVersion || "Windows"),
    agentVersion: String(agentVersion || "1.0.0"),
    status: "online",
    premiereStatus: {
      installedVersions: [],
      supported: false,
      running: false,
      activeVersion: null,
      adapter: "none",
      connected: false,
      activeProject: null,
      activeSequence: null,
      error: null,
    },
    capabilities: {},
    allowedDirectories: [],
    localWorkspaceMap: {},
    tokenHash,
    revokedAt: null,
    lastSeenAt: nowIso(),
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  db.devices.push(device);
  syncDevice(device);
  saveDb();
  return { device: sanitizeDevice(device), deviceToken: rawDeviceToken, user };
}

// ---------- USERS & AUTH ----------
export async function registerUser({ email, password, displayName }) {
  const normEmail = String(email || "").trim().toLowerCase();
  if (!normEmail || !normEmail.includes("@")) throw new Error("Email không hợp lệ.");
  if (!password || String(password).length < 6) throw new Error("Mật khẩu phải từ 6 ký tự trở lên.");
  if (db.users.some((u) => u.email === normEmail)) throw new Error("Email này đã được đăng ký.");

  const cleanName = String(displayName || normEmail.split("@")[0]).trim();
  let userId = uuid();
  let passwordHash = null;

  if (SUPABASE_ENABLED) {
    const sbUser = await supabaseRegisterUser({ email: normEmail, password: String(password), displayName: cleanName });
    userId = sbUser.id;
  } else {
    passwordHash = hashPassword(password);
  }

  const user = {
    id: userId,
    email: normEmail,
    displayName: cleanName,
    passwordHash,
    plan: "pro",
    preferences: { language: "vi", defaultAspect: "9:16", defaultFps: 30 },
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  db.users.push(user);
  syncProfile(user);

  // Seed default Client Styles for new account (Minimal Style V3.2, BS Vi Anh, Skill-typho-#1)
  for (const seed of DEFAULT_CLIENT_STYLES) {
    const style = {
      id: uuid(),
      userId: user.id,
      slug: seed.slug,
      name: seed.name,
      clientName: seed.client_name,
      isPreset: seed.is_preset,
      isActive: seed.is_active,
      metrics: seed.metrics,
      analysis: seed.analysis,
      notes: seed.notes,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    db.clientStyles.push(style);
    syncClientStyle(style);
  }

  // Seed one clean starter Project so user sees the workspace immediately
  const activeStyle = db.clientStyles.find((s) => s.userId === user.id && s.isActive);
  const starterProj = {
    id: uuid(),
    userId: user.id,
    activeStyleId: activeStyle?.id || null,
    name: "Dự án Video 9:16 đầu tiên",
    description: "Kết nối Desktop Agent và mở Sequence trong Premiere Pro để bắt đầu phân tích & Scene Design.",
    targetAspect: "9:16",
    targetFps: 30,
    sequenceMeta: {},
    requiredAssets: [],
    devicePaths: {},
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  db.projects.push(starterProj);
  syncProject(starterProj);

  saveDb();
  return sanitizeUser(user);
}

export async function authenticateUser({ email, password }) {
  const normEmail = String(email || "").trim().toLowerCase();
  if (SUPABASE_ENABLED) {
    const sbUser = await supabaseSignIn({ email: normEmail, password: String(password || "") });
    let user = db.users.find((u) => u.id === sbUser.id);
    if (!user) {
      user = {
        id: sbUser.id,
        email: sbUser.email || normEmail,
        displayName: sbUser.user_metadata?.display_name || normEmail.split("@")[0],
        passwordHash: null,
        plan: "pro",
        preferences: { language: "vi", defaultAspect: "9:16", defaultFps: 30 },
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      db.users.push(user);
      syncProfile(user);
    }
    return sanitizeUser(user);
  }
  const user = db.users.find((u) => u.email === normEmail);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    throw new Error("Sai email hoặc mật khẩu.");
  }
  return sanitizeUser(user);
}

export function getUserById(userId) {
  const u = db.users.find((x) => x.id === userId);
  return u ? sanitizeUser(u) : null;
}

export function sanitizeUser(u) {
  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    plan: u.plan,
    preferences: u.preferences,
    createdAt: u.createdAt,
  };
}

// ---------- AI CONFIGS (Encrypted BYOK) ----------
export function getAiConfig(userId) {
  const row = db.aiConfigs.find((c) => c.userId === userId && c.provider === "gemini");
  return {
    provider: "gemini",
    modelName: row?.modelName || process.env.GEMINI_MODEL || "gemini-2.5-pro",
    whisperMode: row?.whisperMode || "auto",
    hasCustomApiKey: !!row?.encryptedApiKey,
    serverHasApiKey: !!process.env.GEMINI_API_KEY,
    settings: row?.settings || {},
    updatedAt: row?.updatedAt || null,
  };
}

export function getEncryptedAiKey(userId) {
  const row = db.aiConfigs.find((c) => c.userId === userId && c.provider === "gemini");
  return row?.encryptedApiKey || null;
}

export function upsertAiConfig(userId, { modelName, whisperMode, apiKey, clearApiKey, settings } = {}) {
  let row = db.aiConfigs.find((c) => c.userId === userId && c.provider === "gemini");
  if (!row) {
    row = {
      id: uuid(),
      userId,
      provider: "gemini",
      modelName: "gemini-2.5-pro",
      encryptedApiKey: null,
      whisperMode: "auto",
      settings: {},
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    db.aiConfigs.push(row);
  }
  if (modelName) row.modelName = String(modelName);
  if (whisperMode) row.whisperMode = String(whisperMode);
  if (clearApiKey) row.encryptedApiKey = null;
  else if (apiKey && String(apiKey).trim()) row.encryptedApiKey = encryptSecret(String(apiKey).trim());
  if (settings && typeof settings === "object") row.settings = { ...row.settings, ...settings };
  row.updatedAt = nowIso();
  syncAiConfig(row);
  saveDb();
  return getAiConfig(userId);
}

// ---------- MULTI-DEVICE PAIRING & MANAGEMENT ----------
export function createPairingCode(userId) {
  const code = crypto.randomBytes(3).toString("hex").toUpperCase(); // 6 hex chars, e.g. A3F92C
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  db.pairingCodes = db.pairingCodes.filter((p) => p.expiresAt > nowIso() && p.userId !== userId);
  const entry = { code, userId, expiresAt, createdAt: nowIso() };
  db.pairingCodes.push(entry);
  syncPairingCode(entry);
  saveDb();
  return { code, expiresAt };
}

export async function pairDevice({ pairingCode, email, password, deviceId, name, hostname, osVersion, agentVersion }) {
  let user = null;
  if (pairingCode) {
    const clean = String(pairingCode).trim().toUpperCase();
    const hit = db.pairingCodes.find((p) => p.code === clean && p.expiresAt > nowIso());
    if (!hit) throw new Error("Mã ghép nối không hợp lệ hoặc đã hết hạn.");
    user = db.users.find((u) => u.id === hit.userId);
    db.pairingCodes = db.pairingCodes.filter((p) => p.code !== clean);
    syncDeletePairingCode(clean);
  } else if (email && password) {
    const auth = await authenticateUser({ email, password });
    user = db.users.find((u) => u.id === auth.id);
  } else {
    throw new Error("Cần nhập mã ghép nối hoặc tài khoản email & mật khẩu.");
  }
  if (!user) throw new Error("Không tìm thấy tài khoản người dùng.");

  const rawDeviceToken = `psh_dev_${randomToken(32)}`;
  const tokenHash = sha256(rawDeviceToken);
  const existing = deviceId ? db.devices.find((d) => d.id === deviceId && d.userId === user.id && !d.revokedAt) : null;

  if (existing) {
    existing.name = name || existing.name;
    existing.hostname = hostname || existing.hostname;
    existing.osVersion = osVersion || existing.osVersion;
    existing.agentVersion = agentVersion || existing.agentVersion;
    existing.tokenHash = tokenHash;
    existing.status = "online";
    existing.lastSeenAt = nowIso();
    existing.updatedAt = nowIso();
    syncDevice(existing);
    saveDb();
    return { device: sanitizeDevice(existing), deviceToken: rawDeviceToken, user: sanitizeUser(user) };
  }

  const device = {
    id: deviceId || uuid(),
    userId: user.id,
    name: String(name || hostname || `Windows PC #${db.devices.filter((d) => d.userId === user.id).length + 1}`).trim(),
    hostname: String(hostname || ""),
    osVersion: String(osVersion || "Windows"),
    agentVersion: String(agentVersion || "1.0.0"),
    status: "online",
    premiereStatus: {
      installedVersions: [],
      supported: false,
      running: false,
      activeVersion: null,
      adapter: "none",
      connected: false,
      activeProject: null,
      activeSequence: null,
      error: null,
    },
    capabilities: {},
    allowedDirectories: [],
    localWorkspaceMap: {},
    tokenHash,
    revokedAt: null,
    lastSeenAt: nowIso(),
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  db.devices.push(device);
  syncDevice(device);
  saveDb();
  return { device: sanitizeDevice(device), deviceToken: rawDeviceToken, user: sanitizeUser(user) };
}

export function verifyDeviceToken(rawToken) {
  if (!rawToken) return null;
  const h = sha256(rawToken);
  const d = db.devices.find((x) => x.tokenHash === h && !x.revokedAt);
  return d || null;
}

export function sanitizeDevice(d) {
  return {
    id: d.id,
    userId: d.userId,
    name: d.name,
    hostname: d.hostname,
    osVersion: d.osVersion,
    agentVersion: d.agentVersion,
    status: d.status,
    premiereStatus: d.premiereStatus || {},
    capabilities: d.capabilities || {},
    allowedDirectories: d.allowedDirectories || [],
    localWorkspaceMap: d.localWorkspaceMap || {},
    revokedAt: d.revokedAt,
    lastSeenAt: d.lastSeenAt,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  };
}

export function listUserDevices(userId) {
  return db.devices
    .filter((d) => d.userId === userId && !d.revokedAt)
    .sort((a, b) => (b.lastSeenAt || "").localeCompare(a.lastSeenAt || ""))
    .map(sanitizeDevice);
}

export function getUserDevice(userId, deviceId) {
  const d = db.devices.find((x) => x.id === deviceId && x.userId === userId && !x.revokedAt);
  return d ? sanitizeDevice(d) : null;
}

export function updateDeviceHeartbeat(deviceId, hb) {
  const d = db.devices.find((x) => x.id === deviceId && !x.revokedAt);
  if (!d) return null;
  if (hb.status) d.status = hb.status;
  if (hb.agentVersion) d.agentVersion = hb.agentVersion;
  if (hb.hostname) d.hostname = hb.hostname;
  if (hb.osVersion) d.osVersion = hb.osVersion;
  if (hb.premiereStatus) d.premiereStatus = { ...d.premiereStatus, ...hb.premiereStatus };
  if (hb.capabilities) d.capabilities = { ...d.capabilities, ...hb.capabilities };
  if (Array.isArray(hb.allowedDirectories)) d.allowedDirectories = hb.allowedDirectories;
  d.lastSeenAt = nowIso();
  d.updatedAt = nowIso();
  syncDevice(d);
  saveDb();
  return sanitizeDevice(d);
}

export function setDeviceStatus(deviceId, status) {
  const d = db.devices.find((x) => x.id === deviceId && !x.revokedAt);
  if (!d) return null;
  d.status = status;
  if (status !== "offline") d.lastSeenAt = nowIso();
  d.updatedAt = nowIso();
  syncDevice(d);
  saveDb();
  return sanitizeDevice(d);
}

export function renameOrUpdateDevice(userId, deviceId, { name, localWorkspaceMap }) {
  const d = db.devices.find((x) => x.id === deviceId && x.userId === userId && !x.revokedAt);
  if (!d) throw new Error("Không tìm thấy thiết bị.");
  if (name && String(name).trim()) d.name = String(name).trim();
  if (localWorkspaceMap && typeof localWorkspaceMap === "object") {
    d.localWorkspaceMap = { ...d.localWorkspaceMap, ...localWorkspaceMap };
  }
  d.updatedAt = nowIso();
  syncDevice(d);
  saveDb();
  return sanitizeDevice(d);
}

export function revokeDevice(userId, deviceId) {
  const d = db.devices.find((x) => x.id === deviceId && x.userId === userId && !x.revokedAt);
  if (!d) throw new Error("Không tìm thấy thiết bị để thu hồi.");
  d.revokedAt = nowIso();
  d.status = "offline";
  d.updatedAt = nowIso();
  syncDevice(d);
  saveDb();
  return sanitizeDevice(d);
}

// ---------- CLIENT STYLES ----------
export function listClientStyles(userId) {
  return db.clientStyles
    .filter((s) => s.userId === userId)
    .sort((a, b) => Number(b.isActive) - Number(a.isActive) || (b.updatedAt || "").localeCompare(a.updatedAt || ""));
}

export function upsertClientStyle(userId, input) {
  const now = nowIso();
  let row = input.id ? db.clientStyles.find((s) => s.id === input.id && s.userId === userId) : null;
  if (input.isActive) {
    for (const s of db.clientStyles) {
      if (s.userId === userId) s.isActive = false;
    }
  }
  if (row) {
    Object.assign(row, {
      name: input.name ?? row.name,
      clientName: input.clientName ?? row.clientName,
      metrics: input.metrics ?? row.metrics,
      analysis: input.analysis ?? row.analysis,
      notes: input.notes ?? row.notes,
      isActive: input.isActive !== undefined ? !!input.isActive : row.isActive,
      updatedAt: now,
    });
  } else {
    row = {
      id: uuid(),
      userId,
      slug: String(input.name || "style").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48),
      name: String(input.name || "Style mới").trim(),
      clientName: String(input.clientName || "").trim(),
      isPreset: false,
      isActive: !!input.isActive,
      metrics: input.metrics || {},
      analysis: input.analysis || {},
      notes: String(input.notes || ""),
      createdAt: now,
      updatedAt: now,
    };
    db.clientStyles.push(row);
  }
  for (const s of db.clientStyles) {
    if (s.userId === userId && (s.id === row.id || input.isActive)) syncClientStyle(s);
  }
  saveDb();
  return row;
}

export function activateClientStyle(userId, styleId) {
  let target = null;
  for (const s of db.clientStyles) {
    if (s.userId === userId) {
      s.isActive = s.id === styleId;
      if (s.isActive) target = s;
      syncClientStyle(s);
    }
  }
  saveDb();
  return target;
}

export function deleteClientStyle(userId, styleId) {
  const before = db.clientStyles.length;
  db.clientStyles = db.clientStyles.filter((s) => !(s.userId === userId && s.id === styleId));
  if (db.clientStyles.length === before) throw new Error("Không tìm thấy Style.");
  syncDeleteClientStyle(styleId);
  saveDb();
  return true;
}

// ---------- PROJECTS ----------
export function listProjects(userId) {
  return db.projects
    .filter((p) => p.userId === userId)
    .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
}

export function getProject(userId, projectId) {
  return db.projects.find((p) => p.id === projectId && p.userId === userId) || null;
}

export function createProject(userId, { name, description, targetAspect, targetFps, activeStyleId }) {
  const project = {
    id: uuid(),
    userId,
    activeStyleId: activeStyleId || db.clientStyles.find((s) => s.userId === userId && s.isActive)?.id || null,
    name: String(name || "Dự án mới").trim(),
    description: String(description || ""),
    targetAspect: targetAspect || "9:16",
    targetFps: Number(targetFps || 30),
    sequenceMeta: {},
    requiredAssets: [],
    devicePaths: {},
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  db.projects.push(project);
  syncProject(project);
  saveDb();
  return project;
}

export function updateProject(userId, projectId, patch) {
  const p = db.projects.find((x) => x.id === projectId && x.userId === userId);
  if (!p) throw new Error("Không tìm thấy dự án.");
  if (patch.name) p.name = String(patch.name).trim();
  if (patch.description !== undefined) p.description = String(patch.description);
  if (patch.activeStyleId !== undefined) p.activeStyleId = patch.activeStyleId;
  if (patch.sequenceMeta) p.sequenceMeta = { ...p.sequenceMeta, ...patch.sequenceMeta };
  if (Array.isArray(patch.requiredAssets)) p.requiredAssets = patch.requiredAssets;
  if (patch.devicePaths) p.devicePaths = { ...p.devicePaths, ...patch.devicePaths };
  p.updatedAt = nowIso();
  syncProject(p);
  saveDb();
  return p;
}

export function deleteProject(userId, projectId) {
  db.projects = db.projects.filter((p) => !(p.id === projectId && p.userId === userId));
  const sessIds = new Set(db.sceneSessions.filter((s) => s.projectId === projectId && s.userId === userId).map((s) => s.id));
  db.sceneSessions = db.sceneSessions.filter((s) => !sessIds.has(s.id));
  db.sceneBeats = db.sceneBeats.filter((b) => !sessIds.has(b.sessionId));
  syncDeleteProject(projectId);
  saveDb();
  return true;
}

// ---------- 2-PHASE SCENE DESIGN SESSIONS, BEATS & STRICT MANIFESTS ----------
export function getOrCreateSceneSession(userId, projectId) {
  let sess = db.sceneSessions.find((s) => s.projectId === projectId && s.userId === userId);
  if (!sess) {
    sess = {
      id: uuid(),
      userId,
      projectId,
      deviceId: null,
      sequenceName: "",
      phase: "preview",
      sequenceMeta: {},
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    db.sceneSessions.push(sess);
    syncSceneSession(sess);
    saveDb();
  }
  const beats = db.sceneBeats
    .filter((b) => b.sessionId === sess.id)
    .sort((a, b) => a.beatOrder - b.beatOrder);
  const latestManifest = db.buildManifests
    .filter((m) => m.sessionId === sess.id)
    .sort((a, b) => (b.confirmedAt || "").localeCompare(a.confirmedAt || ""))[0] || null;

  return {
    session: sess,
    beats,
    validation: validateBeatsSelection(beats),
    latestManifest,
  };
}

export function saveAnalyzedSceneSession(userId, projectId, { deviceId, sequenceMeta, beats }) {
  const { session } = getOrCreateSceneSession(userId, projectId);
  session.deviceId = deviceId || session.deviceId;
  session.sequenceName = sequenceMeta?.sequenceName || session.sequenceName;
  session.sequenceMeta = sequenceMeta || {};
  session.phase = "preview"; // Strictly resets to Phase 1 Preview & Approval!
  session.updatedAt = nowIso();

  // Replace beats cleanly (every beat starts unselected until user reviews & approves!)
  db.sceneBeats = db.sceneBeats.filter((b) => b.sessionId !== session.id);
  const created = (beats || []).map((b, idx) => ({
    id: uuid(),
    sessionId: session.id,
    userId,
    beatOrder: idx + 1,
    beatKey: b.beatKey || b.id || `beat-${idx + 1}`,
    title: b.title || `Beat ${idx + 1}`,
    timeRange: b.timeRange || b.range || "0:00.0 – 0:04.0",
    startSec: Number(b.startSec ?? 0),
    endSec: Number(b.endSec ?? 4),
    transcript: String(b.transcript || ""),
    userPlan: String(b.userPlan || b.plan || ""),
    previewFrameUrl: b.previewFrameUrl || null,
    previewFrameAt: b.previewFrameAt ?? null,
    options: Array.isArray(b.options) ? b.options : [],
    selectedOptionId: null, // Phase 1 strict: user must explicitly review & pick!
    activeDesign: null,
    updatedAt: nowIso(),
  }));
  db.sceneBeats.push(...created);

  const proj = db.projects.find((p) => p.id === projectId && p.userId === userId);
  if (proj && sequenceMeta) {
    proj.sequenceMeta = sequenceMeta;
    proj.updatedAt = nowIso();
    syncProject(proj);
  }

  syncSceneSession(session);
  syncReplaceSceneBeats(session.id, created);
  saveDb();
  return getOrCreateSceneSession(userId, projectId);
}

/**
 * PHASE 1 ONLY: Draft-save a beat's option selection, plan, custom added option, or preview frame.
 * NEVER mutates Premiere Pro Timeline!
 */
export function updateSceneBeat(userId, beatId, patch) {
  const beat = db.sceneBeats.find((b) => b.id === beatId && b.userId === userId);
  if (!beat) throw new Error("Không tìm thấy Beat.");

  if (patch.addOption) {
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const id = letters[beat.options.length] || `O${beat.options.length + 1}`;
    beat.options.push({ ...patch.addOption, id, label: id, recommended: false });
  }
  if (patch.userPlan !== undefined) beat.userPlan = String(patch.userPlan);
  if (patch.previewFrameUrl !== undefined) beat.previewFrameUrl = patch.previewFrameUrl;
  if (patch.previewFrameAt !== undefined) beat.previewFrameAt = patch.previewFrameAt;

  if (patch.selectedOptionId !== undefined) {
    if (patch.selectedOptionId === null || patch.selectedOptionId === "") {
      beat.selectedOptionId = null;
      beat.activeDesign = null;
    } else {
      const opt = (beat.options || []).find((o) => o.id === patch.selectedOptionId);
      if (!opt) throw new Error(`Không tìm thấy Option "${patch.selectedOptionId}" trong ${beat.title}.`);
      beat.selectedOptionId = opt.id;
      beat.activeDesign = {
        optionId: opt.id,
        optionTitle: opt.title,
        refCode: opt.refCode || "",
        sceneHighlight: opt.sceneHighlight || opt.title,
        animation: opt.animation || "8f Fast Out Slow In (0.16, 1, 0.3, 1) + Gaussian Blur 20→0px",
        visualDesign: opt.visualDesign || opt.category || opt.description || "",
      };
    }
  }

  beat.updatedAt = nowIso();
  const sess = db.sceneSessions.find((s) => s.id === beat.sessionId);
  if (sess && sess.phase !== "building") {
    sess.phase = "preview";
    sess.updatedAt = nowIso();
    syncSceneSession(sess);
  }
  syncSceneBeat(beat);
  saveDb();
  return getOrCreateSceneSession(userId, sess.projectId);
}

/**
 * PHASE 2 APPROVAL GATE:
 * Validates 100% Beats have a selected option, locks an immutable Build Manifest,
 * transitions session to `building`, and returns the locked manifest for Task dispatch.
 */
export function confirmAndLockBuildManifest(userId, projectId, deviceId) {
  const { session, beats, validation } = getOrCreateSceneSession(userId, projectId);
  if (!validation.ok) {
    const names = validation.missing.map((m) => m.title).join(", ");
    throw new Error(
      validation.total === 0
        ? "Chưa có Beat nào. Hãy đọc và phân tích Sequence trước."
        : `Còn ${validation.missing.length}/${validation.total} Beat chưa chọn Scene Design: ${names}.`,
    );
  }
  const device = getUserDevice(userId, deviceId);
  if (!device) throw new Error("Vui lòng chọn một Desktop Agent hợp lệ trước khi dựng.");

  const lockedBeats = beats.map((b) => {
    const opt = b.options.find((o) => o.id === b.selectedOptionId);
    return {
      order: b.beatOrder,
      beatId: b.id,
      beatKey: b.beatKey,
      title: b.title,
      timeRange: b.timeRange,
      startSec: b.startSec,
      endSec: b.endSec,
      transcript: b.transcript,
      userPlan: b.userPlan,
      selectedOptionId: opt.id,
      optionTitle: opt.title,
      refCode: opt.refCode || "",
      previewKind: opt.previewKind || "glass-box",
      sceneHighlight: opt.sceneHighlight || opt.title,
      animation: opt.animation || "8f Fast Out Slow In (0.16, 1, 0.3, 1) + Gaussian Blur 20→0px",
      visualDesign: opt.visualDesign || opt.description || "",
      overlayTitle: opt.overlayTitle || "",
      overlayCaption: opt.overlayCaption || "",
      highlightWord: opt.highlightWord || "",
    };
  });

  const manifest = {
    id: uuid(),
    sessionId: session.id,
    userId,
    projectId,
    deviceId,
    strictLock: true,
    totalBeats: lockedBeats.length,
    lockedBeats,
    confirmedAt: nowIso(),
  };
  db.buildManifests.push(manifest);
  session.phase = "building";
  session.deviceId = deviceId;
  session.updatedAt = nowIso();
  syncBuildManifest(manifest);
  syncSceneSession(session);
  saveDb();
  return { session, manifest };
}

export function setSceneSessionPhase(sessionId, phase) {
  const s = db.sceneSessions.find((x) => x.id === sessionId);
  if (!s) return null;
  s.phase = phase;
  s.updatedAt = nowIso();
  syncSceneSession(s);
  saveDb();
  return s;
}

// ---------- TASK EXECUTION QUEUE ----------
export function createTask(userId, { deviceId, projectId, manifestId, taskType, payload, idempotencyKey, timeoutSec = 600, maxRetries = 2 }) {
  if (idempotencyKey) {
    const dup = db.tasks.find((t) => t.idempotencyKey === idempotencyKey && t.userId === userId);
    if (dup) return dup;
  }
  const dev = db.devices.find((d) => d.id === deviceId && xSame(d.userId, userId) && !d.revokedAt);
  if (!dev) throw new Error("Thiết bị được chọn không tồn tại hoặc đã bị thu hồi.");

  const task = {
    id: uuid(),
    userId,
    deviceId,
    projectId: projectId || null,
    manifestId: manifestId || null,
    idempotencyKey: idempotencyKey || `${taskType}-${deviceId}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
    taskType,
    payload: payload || {},
    status: dev.status === "online" || dev.status === "busy" ? "queued" : "pending",
    progress: 0,
    currentStep: 0,
    stepMessage: dev.status === "online" ? "Đang gửi tác vụ xuống Desktop Agent…" : "Đang chờ Desktop Agent kết nối…",
    retryCount: 0,
    maxRetries,
    timeoutSec,
    checkpoint: {},
    errorMessage: null,
    result: null,
    createdAt: nowIso(),
    startedAt: null,
    completedAt: null,
  };
  db.tasks.push(task);
  syncTask(task);
  appendTaskLog(task.id, userId, "info", "QUEUE", `Tạo tác vụ ${taskType} cho thiết bị "${dev.name}".`);
  saveDb();
  return task;
}

function xSame(a, b) {
  return String(a) === String(b);
}

export function listUserTasks(userId, limit = 50) {
  return db.tasks
    .filter((t) => t.userId === userId)
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
    .slice(0, limit);
}

export function getTask(userId, taskId) {
  const t = db.tasks.find((x) => x.id === taskId && (!userId || x.userId === userId));
  if (!t) return null;
  const logs = db.taskLogs.filter((l) => l.taskId === t.id).slice(-80);
  return { ...t, logs };
}

export function getPendingTasksForDevice(deviceId) {
  return db.tasks
    .filter((t) => t.deviceId === deviceId && (t.status === "pending" || t.status === "queued"))
    .sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
}

export function updateTaskState(taskId, patch) {
  const t = db.tasks.find((x) => x.id === taskId);
  if (!t) return null;
  if (patch.status) t.status = patch.status;
  if (typeof patch.progress === "number") t.progress = Math.max(0, Math.min(100, Math.round(patch.progress)));
  if (typeof patch.currentStep === "number") t.currentStep = patch.currentStep;
  if (typeof patch.stepMessage === "string") t.stepMessage = patch.stepMessage;
  if (patch.checkpoint && typeof patch.checkpoint === "object") t.checkpoint = { ...t.checkpoint, ...patch.checkpoint };
  if (patch.errorMessage !== undefined) t.errorMessage = patch.errorMessage;
  if (patch.result !== undefined) t.result = patch.result;
  if (patch.status === "running" && !t.startedAt) t.startedAt = nowIso();
  if (["completed", "failed", "cancelled"].includes(patch.status)) t.completedAt = nowIso();
  syncTask(t);
  saveDb();
  return t;
}

export function cancelTask(userId, taskId) {
  const t = db.tasks.find((x) => x.id === taskId && x.userId === userId);
  if (!t) throw new Error("Không tìm thấy tác vụ.");
  if (["completed", "cancelled"].includes(t.status)) return t;
  t.status = "cancelled";
  t.stepMessage = "Đã huỷ theo yêu cầu người dùng.";
  t.completedAt = nowIso();
  syncTask(t);
  appendTaskLog(t.id, userId, "warn", "CANCEL", "Người dùng đã bấm huỷ tác vụ.");
  saveDb();
  return t;
}

export function retryTask(userId, taskId) {
  const t = db.tasks.find((x) => x.id === taskId && x.userId === userId);
  if (!t) throw new Error("Không tìm thấy tác vụ.");
  t.status = "queued";
  t.retryCount += 1;
  t.errorMessage = null;
  t.completedAt = null;
  t.progress = 0;
  t.stepMessage = `Thử chạy lại lần ${t.retryCount}…`;
  syncTask(t);
  appendTaskLog(t.id, userId, "info", "RETRY", `Đưa tác vụ vào hàng đợi chạy lại (lần ${t.retryCount}).`);
  saveDb();
  return t;
}

export function appendTaskLog(taskId, userId, level, stepLabel, message, meta = {}) {
  const entry = {
    id: db.taskLogs.length + 1,
    taskId,
    userId,
    level: level || "info",
    stepLabel: stepLabel || "",
    message: String(message || ""),
    meta,
    createdAt: nowIso(),
  };
  db.taskLogs.push(entry);
  if (db.taskLogs.length > 5000) db.taskLogs = db.taskLogs.slice(-3000);
  syncTaskLog(entry);
  saveDb();
  return entry;
}

export function savePreviewImage(userId, filename, base64Data) {
  const cleanUser = String(userId).replace(/[^a-zA-Z0-9-]/g, "");
  const cleanName = path.basename(String(filename || `frame-${Date.now()}.jpg`)).replace(/[^a-zA-Z0-9._-]/g, "_");
  const dir = path.join(PREVIEWS_DIR, cleanUser);
  fs.mkdirSync(dir, { recursive: true });
  const buf = Buffer.from(String(base64Data).replace(/^data:image\/[a-z+]+;base64,/i, ""), "base64");
  const full = path.join(dir, cleanName);
  fs.writeFileSync(full, buf);
  const storagePath = `${cleanUser}/${cleanName}`;
  syncUploadPreview(storagePath, buf);
  return {
    storagePath,
    urlPath: `/api/media/previews/${storagePath}`,
    sizeBytes: buf.length,
  };
}
