// Headless CLI entry point for Desktop Agent Worker (useful for automated multi-device testing & background service mode).
import { DesktopAgentWorker } from "./worker.js";

const apiUrl = process.env.PSH_API_URL || "http://127.0.0.1:8787";
const deviceName = process.env.PSH_DEVICE_NAME || undefined;
const configDir = process.env.PSH_AGENT_CONFIG_DIR || undefined;
const worker = new DesktopAgentWorker({ apiUrl, deviceName, configDir });

worker.on("log", (l) => console.log(`[Agent:${worker.config.deviceName}] [${l.level}] ${l.msg}`));

async function main() {
  if (!worker.isPaired() && process.env.PSH_PAIRING_CODE) {
    await worker.pair({ apiUrl, pairingCode: process.env.PSH_PAIRING_CODE, deviceName });
  } else if (!worker.isPaired() && process.env.PSH_EMAIL && process.env.PSH_PASSWORD) {
    await worker.pair({ apiUrl, email: process.env.PSH_EMAIL, password: process.env.PSH_PASSWORD, deviceName });
  } else if (worker.isPaired()) {
    worker.connect();
  } else {
    console.log("Agent chưa ghép nối. Đặt PSH_PAIRING_CODE hoặc mở ứng dụng Electron Desktop Agent để đăng nhập.");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
