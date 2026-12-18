// Premiere Bridge Orchestrator:
// - Detects Adobe Premiere Pro installations & versions
// - Negotiates UXP Adapter (Primary for 25.6+/2026) vs Headless CEP Adapter (Fallback + Extended Capabilities)
// - Enforces Single-Flight SessionMutexLock so two conflicting tasks never collide on Premiere
// - Captures lightweight preview frames & executes locked Phase 2 Scene Design Build Manifests
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PremiereBridgeError, SessionMutexLock } from "./adapters/base.js";
import { CepExtendScriptAdapter } from "./adapters/cep-adapter.js";
import { UxpPremiereAdapter } from "./adapters/uxp-adapter.js";
import { detectInstalledPremiere } from "./detector.js";
import { getPremierePluginPaths, installPremierePlugin, isPremierePluginInstalled } from "./installer.js";

export function findFfmpegBinary(bundledPath = null) {
  const winGet = process.platform === "win32" && process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", "ffmpeg.exe")
    : null;
  for (const cand of [bundledPath, process.env.PSH_FFMPEG, winGet, "ffmpeg"].filter(Boolean)) {
    const r = spawnSync(cand, ["-hide_banner", "-version"], { encoding: "utf8", windowsHide: true, timeout: 5000 });
    if (r.status === 0) return cand;
  }
  return null;
}

export class PremiereBridgeManager {
  constructor(opts = {}) {
    this.uxp = new UxpPremiereAdapter(opts.uxp);
    this.cep = new CepExtendScriptAdapter(opts.cep);
    this.lock = new SessionMutexLock();
    this.ffmpeg = findFfmpegBinary(opts.bundledFfmpeg);
  }

  /**
   * Probes local Premiere Pro installation, running state, and active adapter connectivity.
   */
  async probeStatus() {
    const det = detectInstalledPremiere();
    if (!det.found) {
      return {
        agentStatus: "premiere_not_found",
        premiereStatus: {
          installedVersions: [],
          supported: false,
          running: false,
          activeVersion: null,
          adapter: "none",
          connected: false,
          activeProject: null,
          activeSequence: null,
          error: "Không tìm thấy Adobe Premiere Pro trên máy tính này.",
        },
      };
    }

    // Prefer UXP if active, otherwise negotiate CEP connector
    const uxpHealth = await this.uxp.ping();
    if (uxpHealth) {
      try {
        const st = await this.uxp.getStatus();
        return {
          agentStatus: this.lock.isLocked() ? "busy" : "online",
          premiereStatus: {
            installedVersions: det.installedVersions,
            supported: det.supported,
            running: true,
            activeVersion: st.version || det.installedVersions[0],
            adapter: "uxp",
            connected: true,
            activeProject: st.project?.name || null,
            activeSequence: st.sequence?.name || null,
            error: null,
          },
        };
      } catch {}
    }

    const cepHealth = await this.cep.ping();
    if (cepHealth && !cepHealth.hostError) {
      try {
        const st = await this.cep.getStatus();
        return {
          agentStatus: this.lock.isLocked() ? "busy" : "online",
          premiereStatus: {
            installedVersions: det.installedVersions,
            supported: det.supported,
            running: true,
            activeVersion: st.version || det.installedVersions[0],
            adapter: "cep",
            connected: true,
            activeProject: st.project?.name || null,
            activeSequence: st.sequence?.name || null,
            error: null,
          },
        };
      } catch (e) {
        return {
          agentStatus: "error",
          premiereStatus: {
            installedVersions: det.installedVersions,
            supported: det.supported,
            running: det.running,
            activeVersion: det.installedVersions[0] || null,
            adapter: "cep",
            connected: false,
            activeProject: null,
            activeSequence: null,
            error: e.message,
          },
        };
      }
    }

    return {
      agentStatus: "online",
      premiereStatus: {
        installedVersions: det.installedVersions,
        supported: det.supported,
        running: det.running,
        activeVersion: det.installedVersions[0] || null,
        adapter: "none",
        connected: false,
        activeProject: null,
        activeSequence: null,
        error: det.running
          ? "Premiere đang mở nhưng chưa kích hoạt Plugin Connector (UXP/CEP)."
          : "Premiere Pro chưa được mở trên máy này.",
      },
    };
  }

  async _activeAdapter(capability = null) {
    if (await this.uxp.ping()) {
      if (!capability || this.uxp.supports(capability)) return this.uxp;
    }
    if (await this.cep.ping()) return this.cep;
    throw new PremiereBridgeError(
      "Chưa kết nối được với Adobe Premiere Pro. Hãy mở Premiere và bật Plugin Connector.",
      "PREMIERE_DISCONNECTED",
    );
  }

  async readActiveSequence() {
    const adapter = await this._activeAdapter("read_sequence");
    return adapter.readActiveSequence();
  }

  _pngToSmallJpgBase64(pngPath) {
    const tmpJpg = path.join(os.tmpdir(), `psh-thumb-${crypto.randomBytes(4).toString("hex")}.jpg`);
    try {
      if (this.ffmpeg) {
        const r = spawnSync(
          this.ffmpeg,
          ["-y", "-hide_banner", "-loglevel", "error", "-i", pngPath, "-vf", "scale=480:-2", "-q:v", "4", tmpJpg],
          { encoding: "utf8", windowsHide: true, timeout: 12000 },
        );
        if (r.status === 0 && fs.existsSync(tmpJpg)) {
          return fs.readFileSync(tmpJpg).toString("base64");
        }
      }
      return fs.readFileSync(pngPath).toString("base64");
    } finally {
      try { if (fs.existsSync(tmpJpg)) fs.unlinkSync(tmpJpg); } catch {}
    }
  }

  /**
   * Captures lightweight preview frames (480px JPG base64) at requested timestamps.
   * Uses Premiere QE WYSIWYG export first, falling back to FFmpeg source clip extraction.
   */
  async capturePreviewFrames(timesSec = [], seqInfo = null) {
    const out = [];
    const cepOk = !!(await this.cep.ping());
    const v1Clips = (seqInfo?.videoClips || []).filter((c) => c.track === 1 && c.mediaPath && fs.existsSync(c.mediaPath));

    for (const item of timesSec) {
      const atSec = Math.max(0.1, Number(typeof item === "number" ? item : item.atSec || 0));
      const beatId = typeof item === "object" ? item.beatId : null;
      let base64 = null;

      if (cepOk) {
        const tmpBase = path.join(os.tmpdir(), `psh-qe-${crypto.randomBytes(4).toString("hex")}`);
        try {
          const png = await this.cep.exportFramePng(atSec, tmpBase);
          if (png) {
            base64 = this._pngToSmallJpgBase64(png);
            try { fs.unlinkSync(png); } catch {}
          }
        } catch {}
      }

      if (!base64 && this.ffmpeg && v1Clips.length) {
        const clip = v1Clips.find((c) => atSec >= c.start - 0.05 && atSec <= c.end + 0.05) || v1Clips[0];
        const srcTime = Math.max(0, (clip.sourceIn || 0) + Math.max(0, atSec - (clip.start || 0)));
        const tmpJpg = path.join(os.tmpdir(), `psh-ff-${crypto.randomBytes(4).toString("hex")}.jpg`);
        const r = spawnSync(
          this.ffmpeg,
          ["-y", "-hide_banner", "-loglevel", "error", "-ss", String(srcTime.toFixed(3)), "-i", clip.mediaPath, "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "4", tmpJpg],
          { encoding: "utf8", windowsHide: true, timeout: 12000 },
        );
        if (r.status === 0 && fs.existsSync(tmpJpg)) {
          base64 = fs.readFileSync(tmpJpg).toString("base64");
          try { fs.unlinkSync(tmpJpg); } catch {}
        }
      }

      if (base64) out.push({ beatId, atSec, base64 });
    }
    return out;
  }

  /**
   * PHASE 2 EXECUTION (Protected by Single-Flight SessionMutexLock):
   * Applies ONLY the user-approved locked Build Manifest to the active Premiere Sequence.
   */
  async executeConfirmedBuildManifest(taskId, payload, onProgress = () => {}) {
    if (!payload?.strictLock || !Array.isArray(payload?.lockedBeats) || !payload.lockedBeats.length) {
      throw new PremiereBridgeError("Build Manifest không hợp lệ hoặc chưa được người dùng xác nhận.", "INVALID_MANIFEST");
    }

    return this.lock.runExclusive(taskId, async () => {
      const adapter = await this._activeAdapter("add_marker");
      onProgress({ progress: 15, currentStep: 4, stepMessage: `Đã kết nối Premiere (${adapter.name.toUpperCase()}) — kiểm tra Sequence đang mở…` });
      const seq = await this.readActiveSequence();
      const total = payload.lockedBeats.length;
      const applied = [];

      for (let i = 0; i < total; i++) {
        const b = payload.lockedBeats[i];
        const dur = Math.max(0.5, Number(b.endSec || 0) - Number(b.startSec || 0));
        const comment = [
          `[Option ${b.selectedOptionId}: ${b.optionTitle}] (${b.refCode || b.previewKind})`,
          `Highlight: ${b.sceneHighlight}`,
          `Animation: ${b.animation}`,
          `Visual: ${b.visualDesign}`,
          b.userPlan ? `Plan: ${b.userPlan}` : "",
        ].filter(Boolean).join(" | ");

        const res = await adapter.addBeatMarker(
          Number(b.startSec || 0),
          dur,
          `${b.title} · Opt ${b.selectedOptionId}`,
          comment,
          b.previewKind === "red-warning" ? 2 : 1,
        );
        applied.push({ beatKey: b.beatKey, optionId: b.selectedOptionId, undoSteps: res?.undoSteps || 1 });
        const pct = Math.min(95, 20 + Math.round(((i + 1) / total) * 75));
        onProgress({
          progress: pct,
          currentStep: 5,
          stepMessage: `Đã áp dụng Beat ${i + 1}/${total}: ${b.title} (Option ${b.selectedOptionId} — ${b.optionTitle})`,
          checkpoint: { completedBeatKeys: applied.map((a) => a.beatKey) },
        });
      }

      return {
        sequenceName: seq.sequenceName,
        adapterUsed: adapter.name,
        beatsApplied: applied.length,
        totalBeats: total,
        strictLockPreserved: true,
        applied,
      };
    });
  }

  /**
   * Pre-Flight Local Asset Sync Checker: verifies footage paths, fonts, and plugins on this PC.
   */
  checkLocalAssets({ requiredMedia = [], requiredFonts = [] } = {}) {
    const missingMedia = requiredMedia.filter((p) => p && !fs.existsSync(p));
    const winFontsDir = process.platform === "win32" ? path.join(process.env.WINDIR || "C:\\Windows", "Fonts") : "/Library/Fonts";
    const localFontFiles = fs.existsSync(winFontsDir) ? fs.readdirSync(winFontsDir).map((f) => f.toLowerCase()) : [];
    const missingFonts = requiredFonts.filter((fn) => {
      const needle = String(fn || "").toLowerCase().replace(/\s+/g, "");
      return !localFontFiles.some((f) => f.replace(/[^a-z0-9]/g, "").includes(needle));
    });
    return {
      ok: missingMedia.length === 0 && missingFonts.length === 0,
      missingMedia,
      missingFonts,
    };
  }
}

export {
  detectInstalledPremiere,
  getPremierePluginPaths,
  installPremierePlugin,
  isPremierePluginInstalled,
  PremiereBridgeError,
  SessionMutexLock,
};
