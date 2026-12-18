// Stages ALL runtime dependencies (recursively walking dependency trees, dereferencing symlinks)
// AND the exported static Next.js Web UI (apps/web/out -> apps/desktop-agent/web-ui)
// so Premiere Studio Desktop Agent Setup.exe is 100% self-contained on ANY Windows PC!
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AGENT_DIR = path.resolve(HERE, "..");
const ROOT_DIR = path.resolve(AGENT_DIR, "..", "..");
const ROOT_NM = path.join(ROOT_DIR, "node_modules");
const LOCAL_NM = path.join(AGENT_DIR, "node_modules");

// 1. Copy workspace packages (dereferencing symlinks)
const WORKSPACE_PKGS = [
  { name: "@psh/premiere-bridge", src: path.join(ROOT_DIR, "packages", "premiere-bridge") },
  { name: "@psh/shared-types", src: path.join(ROOT_DIR, "packages", "shared-types") },
  { name: "@psh/api-worker", src: path.join(ROOT_DIR, "apps", "api-worker") },
];

fs.rmSync(LOCAL_NM, { recursive: true, force: true });
fs.mkdirSync(LOCAL_NM, { recursive: true });

const queue = [];
const visited = new Set();

for (const wp of WORKSPACE_PKGS) {
  const dst = path.join(LOCAL_NM, ...wp.name.split("/"));
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(wp.src, dst, {
    recursive: true,
    dereference: true,
    filter: (p) => !p.includes(`${path.sep}node_modules`) && !p.includes(`${path.sep}.data`),
  });
  visited.add(wp.name);
  const pkgJson = JSON.parse(fs.readFileSync(path.join(wp.src, "package.json"), "utf8"));
  for (const dep of Object.keys(pkgJson.dependencies || {})) {
    if (!visited.has(dep)) queue.push(dep);
  }
}

// Seed agent's own runtime deps
const agentPkg = JSON.parse(fs.readFileSync(path.join(AGENT_DIR, "package.json"), "utf8"));
for (const dep of Object.keys(agentPkg.dependencies || {})) {
  if (!visited.has(dep)) queue.push(dep);
}

// 2. Recursively copy every transitive npm runtime dependency from root node_modules
let copiedCount = 0;
while (queue.length) {
  const pkgName = queue.shift();
  if (visited.has(pkgName)) continue;
  visited.add(pkgName);

  const src = path.join(ROOT_NM, ...pkgName.split("/"));
  if (!fs.existsSync(src)) continue;
  const dst = path.join(LOCAL_NM, ...pkgName.split("/"));
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true, dereference: true });
  copiedCount++;

  try {
    const meta = JSON.parse(fs.readFileSync(path.join(src, "package.json"), "utf8"));
    for (const dep of Object.keys(meta.dependencies || {})) {
      if (!visited.has(dep)) queue.push(dep);
    }
  } catch {}
}

// 3. Copy exported static Next.js Web UI into apps/desktop-agent/web-ui
const WEB_OUT = path.join(ROOT_DIR, "apps", "web", "out");
const WEB_DEST = path.join(AGENT_DIR, "web-ui");
fs.rmSync(WEB_DEST, { recursive: true, force: true });
if (fs.existsSync(path.join(WEB_OUT, "index.html"))) {
  fs.cpSync(WEB_OUT, WEB_DEST, { recursive: true });
  console.log(`[stage-deps] Staged ${WORKSPACE_PKGS.length} workspace packages + ${copiedCount} npm deps + embedded Web UI.`);
} else {
  throw new Error("Missing apps/web/out/index.html — run `npm run build:web` before packaging Desktop Agent!");
}
