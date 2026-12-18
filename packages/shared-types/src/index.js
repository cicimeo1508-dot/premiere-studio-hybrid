// Shared domain contracts for Web App, Cloud Backend, Desktop Agent, and Premiere Bridge.
import { z } from "zod";

export const DEVICE_STATUSES = [
  "online",
  "offline",
  "connecting",
  "busy",
  "error",
  "premiere_not_found",
];

export const TASK_STATUSES = [
  "pending",
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
];

export const TASK_TYPES = [
  "ANALYZE_SEQUENCE",
  "CAPTURE_FRAMES",
  "BUILD_TIMELINE",
  "ANALYZE_REF",
  "SCOUT_MEDIA",
  "TRANSCRIBE",
  "RENDER_MOTION",
  "PREMIERE_COMMAND",
  "CHECK_ASSETS",
  "EXPORT_SEQUENCE",
];

export const SCENE_PHASES = ["preview", "building", "completed", "error"];

export const PREVIEW_KINDS = [
  "hook-3d", "hook-rating", "hook-badge", "social-post",
  "conversion-flow", "timeline-roadmap", "arrow-chain", "dashed-cursor",
  "serif-italic", "dual-serif", "metric-counter", "aroll-caption",
  "story-stack", "avatar-cursor", "carousel-strip", "radial-mindmap",
  "wireframe-3d", "hero-3d-nodes", "broll-letterbox", "funnel-roto",
  "progress-grid", "comparison-vs", "letter-boxes", "red-warning",
  "stacked-pills", "comment-cta", "save-cta", "glass-box",
];

export const SceneOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  title: z.string().min(1),
  category: z.string().default("Minimal Style"),
  refCode: z.string().default(""),
  recommended: z.boolean().default(false),
  previewKind: z.string().default("glass-box"),
  description: z.string().default(""),
  sceneHighlight: z.string().default(""),
  animation: z.string().default("8f Fast Out Slow In (0.16, 1, 0.3, 1) + Gaussian Blur Reveal 20→0px"),
  visualDesign: z.string().default(""),
  overlayTitle: z.string().optional(),
  overlayCaption: z.string().optional(),
  highlightWord: z.string().optional(),
});

export const SceneBeatSchema = z.object({
  id: z.string().min(1),
  beatKey: z.string().optional(),
  beatOrder: z.number().int().min(1).default(1),
  title: z.string().min(1),
  timeRange: z.string().default("0:00.0 – 0:04.0"),
  startSec: z.number().default(0),
  endSec: z.number().default(4),
  transcript: z.string().default(""),
  userPlan: z.string().default(""),
  previewFrameUrl: z.string().optional().nullable(),
  previewFrameAt: z.number().optional().nullable(),
  options: z.array(SceneOptionSchema).default([]),
  selectedOptionId: z.string().nullable().default(null),
  activeDesign: z.record(z.any()).nullable().default(null),
});

export const CreateTaskSchema = z.object({
  deviceId: z.string().min(1),
  projectId: z.string().optional().nullable(),
  manifestId: z.string().optional().nullable(),
  taskType: z.enum(TASK_TYPES),
  payload: z.record(z.any()).default({}),
  idempotencyKey: z.string().optional(),
  timeoutSec: z.number().int().min(15).max(3600).default(600),
  maxRetries: z.number().int().min(0).max(5).default(2),
});

export const HeartbeatSchema = z.object({
  status: z.enum(DEVICE_STATUSES),
  agentVersion: z.string().default("1.0.0"),
  hostname: z.string().optional(),
  osVersion: z.string().optional(),
  premiereStatus: z.object({
    installedVersions: z.array(z.string()).default([]),
    supported: z.boolean().default(false),
    running: z.boolean().default(false),
    activeVersion: z.string().nullable().default(null),
    adapter: z.enum(["uxp", "cep", "none"]).default("none"),
    connected: z.boolean().default(false),
    activeProject: z.string().nullable().default(null),
    activeSequence: z.string().nullable().default(null),
    error: z.string().nullable().default(null),
  }).default({}),
  capabilities: z.record(z.any()).default({}),
  allowedDirectories: z.array(z.string()).default([]),
});

/**
 * Validates that every Beat has an explicitly selected Design Option before Phase 2 Build.
 */
export function validateBeatsSelection(beats = []) {
  const missing = [];
  for (const b of beats) {
    const sel = b.selectedOptionId;
    const hasOpt = !!(sel && Array.isArray(b.options) && b.options.some((o) => o.id === sel));
    if (!hasOpt) {
      missing.push({ id: b.id, title: b.title || b.beatKey || b.id, timeRange: b.timeRange || "" });
    }
  }
  return {
    ok: beats.length > 0 && missing.length === 0,
    total: beats.length,
    selectedCount: beats.length - missing.length,
    missing,
  };
}

export * from "./presets.js";
export * from "./policy.js";
