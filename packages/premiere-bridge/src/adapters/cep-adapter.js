// Headless CEP + ExtendScript Adapter (reuses battle-tested host.jsx & port 47123).
// Provides 100% compatibility across Premiere Pro 2020–2026 and handles capabilities not yet exposed in UXP
// (e.g., QE exportFramePNG, deep Lumetri/MOGRT controls, legacy transitions, AME export).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { IPremiereAdapter, PremiereBridgeError } from "./base.js";

const DEFAULT_CEP_PORT = Number(process.env.PMB_PORT || 47123);

function defaultCepTokenPath() {
  const base = process.platform === "win32"
    ? (process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"))
    : path.join(os.homedir(), "Library", "Application Support");
  return path.join(base, "premiere-mcp-bridge", "token");
}

export class CepExtendScriptAdapter extends IPremiereAdapter {
  constructor({ port = DEFAULT_CEP_PORT, tokenFile = defaultCepTokenPath() } = {}) {
    super("cep");
    this.port = port;
    this.tokenFile = tokenFile;
  }

  _readToken() {
    try {
      return fs.readFileSync(this.tokenFile, "utf8").trim();
    } catch {
      throw new PremiereBridgeError(
        "Chưa tìm thấy token cầu nối Premiere CEP. Hãy mở Premiere Pro > Window > Extensions > Premiere MCP Bridge.",
        "CEP_NO_TOKEN",
      );
    }
  }

  async ping() {
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}/health`, { signal: AbortSignal.timeout(1500) });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  async runInPremiere(body, args = {}, { label = "psh-agent", timeoutMs = 45000 } = {}) {
    const script = `__mcpRun(function(){ var ARGS = ${JSON.stringify(args)};\n${body}\n})`;
    let res;
    try {
      res = await fetch(`http://127.0.0.1:${this.port}/run`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-mcp-token": this._readToken() },
        body: JSON.stringify({ script, label }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new PremiereBridgeError(
        `Premiere Pro không phản hồi qua cổng ${this.port}: ${e.message}`,
        "PREMIERE_UNREACHABLE",
      );
    }
    const text = await res.text();
    if (res.status === 401) throw new PremiereBridgeError("Token cầu nối Premiere bị từ chối.", "PREMIERE_AUTH");
    let out;
    try { out = JSON.parse(text); } catch { throw new PremiereBridgeError(`Dữ liệu không phải JSON từ Premiere: ${text.slice(0, 200)}`); }
    if (!out.ok) throw new PremiereBridgeError(out.error || "Lỗi ExtendScript không rõ", "EXTENDSCRIPT_ERR");
    return out.data;
  }

  async getStatus() {
    return this.runInPremiere(
      `
      var p = app.project, s = p ? p.activeSequence : null;
      return {
        version: String(app.version || ""),
        build: String(app.build || ""),
        project: p ? { name: String(p.name || ""), path: String(p.path || "") } : null,
        sequence: s ? {
          id: String(s.sequenceID || ""),
          name: String(s.name || ""),
          width: Number(s.frameSizeHorizontal || 0),
          height: Number(s.frameSizeVertical || 0),
          fps: __seqFps(s),
          playhead: Number(s.getPlayerPosition().seconds)
        } : null
      };
      `,
      {},
      { label: "agent:status", timeoutMs: 8000 },
    );
  }

  async readActiveSequence() {
    return this.runInPremiere(
      `
      var p = app.project;
      if (!p) __fail("Premiere chưa mở project nào.");
      var s = p.activeSequence;
      if (!s) __fail("Premiere chưa mở sequence nào.");
      var fps = __seqFps(s);
      var endSec = 0;
      try { endSec = Number(s.end) / 254016000000; } catch (e) {}
      function collect(tracks, maxT) {
        var out = [];
        var n = Math.min(tracks.numTracks, maxT);
        for (var t = 0; t < n; t++) {
          var tr = tracks[t];
          for (var c = 0; c < tr.clips.numItems; c++) {
            var cl = tr.clips[c];
            var st = Number(cl.start.seconds), en = Number(cl.end.seconds);
            if (en > endSec) endSec = en;
            var mp = "";
            try { mp = cl.projectItem ? String(cl.projectItem.getMediaPath() || "") : ""; } catch (e) {}
            out.push({
              track: t + 1, index: c + 1, name: String(cl.name || ""),
              start: Math.round(st * 1000) / 1000, end: Math.round(en * 1000) / 1000,
              duration: Math.round((en - st) * 1000) / 1000,
              sourceIn: Math.round(Number(cl.inPoint.seconds) * 1000) / 1000,
              sourceOut: Math.round(Number(cl.outPoint.seconds) * 1000) / 1000,
              mediaPath: mp
            });
          }
        }
        return out;
      }
      var markers = [];
      try {
        var mk = s.markers;
        if (mk && mk.numMarkers > 0) {
          var cur = mk.getFirstMarker();
          while (cur) {
            markers.push({
              start: Math.round(Number(cur.start.seconds) * 1000) / 1000,
              end: Math.round(Number(cur.end.seconds) * 1000) / 1000,
              name: String(cur.name || ""),
              comment: String(cur.comments || "")
            });
            cur = mk.getNextMarker(cur);
          }
        }
      } catch (e) {}
      return {
        projectName: String(p.name || ""),
        projectPath: String(p.path || ""),
        sequenceName: String(s.name || ""),
        sequenceId: String(s.sequenceID || ""),
        width: Number(s.frameSizeHorizontal || 1080),
        height: Number(s.frameSizeVertical || 1920),
        fps: fps,
        duration: Math.round(endSec * 1000) / 1000,
        playhead: Math.round(Number(s.getPlayerPosition().seconds) * 1000) / 1000,
        videoClips: collect(s.videoTracks, 3),
        audioClips: collect(s.audioTracks, 2),
        markers: markers
      };
      `,
      {},
      { label: "agent:read_sequence", timeoutMs: 20000 },
    );
  }

  async exportFramePng(atSec, outBasePath) {
    await this.runInPremiere(
      `var s = app.project.activeSequence; if (!s) __fail("Chưa mở sequence."); var tc = __tc(s, ARGS.at); __qeSeq().exportFramePNG(tc, ARGS.out); return 1;`,
      { at: atSec, out: outBasePath },
      { label: "agent:export_frame", timeoutMs: 12000 },
    );
    const png = `${outBasePath}.png`;
    for (let i = 0; i < 30 && !fs.existsSync(png); i++) {
      await new Promise((r) => setTimeout(r, 120));
    }
    return fs.existsSync(png) ? png : null;
  }

  async addBeatMarker(atSec, durationSec, name, comment, colorIndex = 1) {
    return this.runInPremiere(
      `
      var __u0 = __undoIndex();
      var s = app.project.activeSequence;
      if (!s) __fail("Chưa mở sequence.");
      var m = s.markers.createMarker(ARGS.at);
      m.name = ARGS.name;
      m.comments = ARGS.comment;
      if (ARGS.dur > 0) m.end = ARGS.at + ARGS.dur;
      try { m.setColorByIndex(ARGS.color); } catch (e) {}
      return { ok: true, at: ARGS.at, undoSteps: __u0 !== null ? (__undoIndex() - __u0) : 1 };
      `,
      { at: Number(atSec || 0), dur: Number(durationSec || 0), name: String(name || ""), comment: String(comment || ""), color: Number(colorIndex || 1) },
      { label: "agent:beat_marker", timeoutMs: 15000 },
    );
  }

  async undo(steps = 1) {
    return this.runInPremiere(
      `app.enableQE(); for (var i = 0; i < ARGS.steps; i++) { qe.project.undo(); } return { undone: ARGS.steps };`,
      { steps: Number(steps || 1) },
      { label: "agent:undo", timeoutMs: 15000 },
    );
  }

  async runRawCommand({ script, args, label }) {
    return this.runInPremiere(script, args || {}, { label: label || "agent:command", timeoutMs: 60000 });
  }
}
