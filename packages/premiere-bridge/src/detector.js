// Automatic Adobe Premiere Pro installation, version, and running-process detector (Windows & macOS).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const SUPPORTED_MIN_MAJOR = 22; // Premiere Pro 2022+ (v22.x – v26.x+)
export const UXP_MIN_MAJOR = 25;       // Adobe official Premiere UXP support starts 25.x / 2025-2026

function parseVersionYearOrMajor(folderName) {
  const m = /Premiere Pro\s*(?:CC\s*)?(\d{4}|\d{2})/i.exec(folderName || "");
  if (!m) return null;
  const n = Number(m[1]);
  // Map Adobe marketing year (2022->22, 2026->26)
  return n >= 2000 ? n - 2000 : n;
}

export function detectInstalledPremiere() {
  const versions = [];
  const installs = [];

  if (process.platform === "win32") {
    const adobeRoot = path.join(process.env.ProgramFiles || "C:\\Program Files", "Adobe");
    if (fs.existsSync(adobeRoot)) {
      try {
        for (const entry of fs.readdirSync(adobeRoot, { withFileTypes: true })) {
          if (!entry.isDirectory() || !/Premiere Pro/i.test(entry.name)) continue;
          const exe = path.join(adobeRoot, entry.name, "Adobe Premiere Pro.exe");
          if (fs.existsSync(exe)) {
            const major = parseVersionYearOrMajor(entry.name);
            installs.push({ name: entry.name, exe, major });
            versions.push(entry.name);
          }
        }
      } catch {}
    }

    // Check if Adobe Premiere Pro.exe is currently running
    let running = false;
    try {
      const tl = spawnSync("tasklist", ["/FI", "IMAGENAME eq Adobe Premiere Pro.exe", "/NH"], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 4000,
      });
      running = /Adobe Premiere Pro\.exe/i.test(tl.stdout || "");
    } catch {}

    const maxMajor = installs.reduce((acc, x) => Math.max(acc, x.major || 0), 0);
    return {
      found: installs.length > 0,
      running,
      installedVersions: versions,
      installs,
      maxMajor,
      supported: maxMajor >= SUPPORTED_MIN_MAJOR,
      uxpCapable: maxMajor >= UXP_MIN_MAJOR,
      cepCapable: maxMajor >= 14,
    };
  }

  // macOS detection
  const appsDir = "/Applications";
  if (fs.existsSync(appsDir)) {
    try {
      for (const entry of fs.readdirSync(appsDir)) {
        if (/Adobe Premiere Pro/i.test(entry)) {
          const major = parseVersionYearOrMajor(entry);
          installs.push({ name: entry, exe: path.join(appsDir, entry), major });
          versions.push(entry);
        }
      }
    } catch {}
  }
  const maxMajor = installs.reduce((acc, x) => Math.max(acc, x.major || 0), 0);
  return {
    found: installs.length > 0,
    running: false,
    installedVersions: versions,
    installs,
    maxMajor,
    supported: maxMajor >= SUPPORTED_MIN_MAJOR,
    uxpCapable: maxMajor >= UXP_MIN_MAJOR,
    cepCapable: maxMajor >= 14,
  };
}
