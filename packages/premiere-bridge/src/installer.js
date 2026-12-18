// 1-Click Adobe Premiere Pro Plugin Installer (Windows + macOS).
// Copies the bundled CEP Connector into Adobe's CEP extensions directory,
// generates the local bridge token, and enables Adobe PlayerDebugMode so any PC connects out-of-the-box.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RAW_CEP_SRC = path.resolve(HERE, "..", "connectors", "cep-plugin");
const UNPACKED_CEP_SRC = RAW_CEP_SRC.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
const CEP_SRC = fs.existsSync(UNPACKED_CEP_SRC) ? UNPACKED_CEP_SRC : RAW_CEP_SRC;
const CEP_BUNDLE_ID = "com.premierestudiohybrid.cep";

function appDataBase() {
  if (process.platform === "win32") {
    return process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  }
  return path.join(os.homedir(), "Library", "Application Support");
}

export function getPremierePluginPaths() {
  const base = appDataBase();
  const cepExtensionsDir = path.join(base, "Adobe", "CEP", "extensions");
  return {
    cepSrc: CEP_SRC,
    cepDest: path.join(cepExtensionsDir, CEP_BUNDLE_ID),
    legacyBridgeDest: path.join(cepExtensionsDir, "com.premieremcpbridge"),
    tokenFile: path.join(base, "premiere-mcp-bridge", "token"),
  };
}

export function isPremierePluginInstalled() {
  const p = getPremierePluginPaths();
  return fs.existsSync(path.join(p.cepDest, "CSXS", "manifest.xml")) ||
    fs.existsSync(path.join(p.legacyBridgeDest, "CSXS", "manifest.xml"));
}

export function installPremierePlugin() {
  const p = getPremierePluginPaths();
  if (!fs.existsSync(p.cepSrc)) {
    throw new Error(`Không tìm thấy thư mục nguồn CEP plugin: ${p.cepSrc}`);
  }

  // 1. Copy bundled CEP connector into Adobe CEP extensions folder
  fs.mkdirSync(path.dirname(p.cepDest), { recursive: true });
  fs.rmSync(p.cepDest, { recursive: true, force: true });
  fs.cpSync(p.cepSrc, p.cepDest, { recursive: true });

  // 2. Ensure loopback token exists
  fs.mkdirSync(path.dirname(p.tokenFile), { recursive: true });
  if (!fs.existsSync(p.tokenFile)) {
    fs.writeFileSync(p.tokenFile, crypto.randomBytes(24).toString("hex") + "\n", "utf8");
  }

  // 3. Enable Adobe CSXS PlayerDebugMode (Windows HKCU registry / macOS defaults)
  const debugKeys = [];
  if (process.platform === "win32") {
    for (const ver of [9, 10, 11, 12, 13, 14, 15, 16]) {
      const key = `HKCU\\Software\\Adobe\\CSXS.${ver}`;
      const r = spawnSync("reg", ["add", key, "/v", "PlayerDebugMode", "/t", "REG_SZ", "/d", "1", "/f"], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 4000,
      });
      if (r.status === 0) debugKeys.push(`CSXS.${ver}`);
    }
  } else if (process.platform === "darwin") {
    for (const ver of [9, 10, 11, 12, 13, 14, 15]) {
      spawnSync("defaults", ["write", `com.adobe.CSXS.${ver}`, "PlayerDebugMode", "1"], { timeout: 4000 });
      debugKeys.push(`CSXS.${ver}`);
    }
  }

  return {
    installed: true,
    cepDest: p.cepDest,
    tokenFile: p.tokenFile,
    debugKeys,
    nextStep: "Mở lại Adobe Premiere Pro → Window → Extensions → Premiere Studio Hybrid Connector.",
  };
}
