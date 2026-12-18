// Official Adobe UXP Adapter for Premiere Pro 25.6+ / 2026+.
// Communicates over authenticated loopback HTTP/WS with our bundled Adobe UXP Plugin (port 47124).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { IPremiereAdapter, PremiereBridgeError } from "./base.js";

const DEFAULT_UXP_PORT = Number(process.env.PSH_UXP_PORT || 47124);

function defaultTokenPath() {
  const base = process.platform === "win32"
    ? (process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"))
    : path.join(os.homedir(), "Library", "Application Support");
  return path.join(base, "premiere-studio-hybrid", "uxp-token");
}

export class UxpPremiereAdapter extends IPremiereAdapter {
  constructor({ port = DEFAULT_UXP_PORT, tokenFile = defaultTokenPath() } = {}) {
    super("uxp");
    this.port = port;
    this.tokenFile = tokenFile;
    // Official UXP Premiere API capabilities supported directly without ExtendScript fallback
    this.capabilities = new Set([
      "status",
      "read_sequence",
      "add_marker",
      "create_sequence",
      "transaction_undo",
    ]);
  }

  supports(capability) {
    return this.capabilities.has(capability);
  }

  _token() {
    try { return fs.readFileSync(this.tokenFile, "utf8").trim(); } catch { return ""; }
  }

  async ping() {
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}/health`, { signal: AbortSignal.timeout(1200) });
      if (!res.ok) return null;
      const json = await res.json();
      return json?.adapter === "uxp" ? json : null;
    } catch {
      return null;
    }
  }

  async _invoke(action, args = {}, timeoutMs = 30000) {
    const res = await fetch(`http://127.0.0.1:${this.port}/command`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-psh-token": this._token() },
      body: JSON.stringify({ action, args }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const out = await res.json();
    if (!res.ok || !out.ok) {
      throw new PremiereBridgeError(out.error || `UXP lỗi HTTP ${res.status}`, "UXP_EXEC_ERROR");
    }
    return out.data;
  }

  async getStatus() { return this._invoke("status", {}, 8000); }
  async readActiveSequence() { return this._invoke("read_sequence", {}, 15000); }
  async addBeatMarker(atSec, durationSec, name, comment, colorIndex = 1) {
    return this._invoke("add_marker", { atSec, durationSec, name, comment, colorIndex }, 15000);
  }
  async undo(steps = 1) { return this._invoke("undo", { steps }, 15000); }
  async runRawCommand(payload) { return this._invoke(payload.action, payload.args || {}, 60000); }
}
