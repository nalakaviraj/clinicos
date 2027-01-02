import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const vite = spawn(npm, ["run", "dev", "--workspace", "branch-web", "--", "--host", "127.0.0.1"], {
  stdio: "inherit",
  shell: process.platform === "win32",
});

let electron;
let branchServer;
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  electron?.kill();
  vite.kill();
  branchServer?.kill();
}
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());

async function localBranchServerReady() {
  try {
    const response = await fetch("http://127.0.0.1:3001/api/health");
    if (!response.ok) return false;
    const health = await response.json();
    return health.ok === true && typeof health.branchId === "string";
  } catch { return false; }
}

let hasBranchConfig = true;
try { await access(".env.branch.local"); } catch { hasBranchConfig = false; }
if (hasBranchConfig) {
  let serverReady = await localBranchServerReady();
  if (!serverReady) {
    branchServer = spawn(process.execPath, ["--env-file-if-exists=.env.branch.local", "apps/branch-server/server.mjs"], { stdio: "inherit" });
    for (let attempt = 0; attempt < 90; attempt += 1) {
      if (vite.exitCode !== null) { await stop(); throw new Error("Vite exited before the desktop window started."); }
      if (branchServer.exitCode !== null) { await stop(); throw new Error("Branch server exited before becoming ready. Review its messages above."); }
      if (await localBranchServerReady()) { serverReady = true; break; }
      if (attempt === 89) { await stop(); throw new Error("Timed out waiting for the local branch server."); }
      await delay(500);
    }
  }
}

for (let attempt = 0; attempt < 90; attempt += 1) {
  if (vite.exitCode !== null) { await stop(); throw new Error("Vite exited before the desktop window started."); }
  try {
    const response = await fetch("http://127.0.0.1:5173/");
    if (response.ok) break;
  } catch {}
  if (attempt === 89) { await stop(); throw new Error("Timed out waiting for the Clinic interface."); }
  await delay(500);
}

const electronBin = process.platform === "win32"
  ? "node_modules/.bin/electron.cmd"
  : "node_modules/.bin/electron";
electron = spawn(electronBin, ["apps/desktop/main.mjs"], {
  stdio: "inherit",
  env: { ...process.env, CLINICOS_RENDERER_URL: "http://127.0.0.1:5173/" },
  shell: process.platform === "win32",
});
electron.on("exit", async (code) => {
  await stop();
  process.exitCode = code ?? 0;
});
