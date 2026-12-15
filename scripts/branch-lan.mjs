import { spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { setTimeout as delay } from "node:timers/promises";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const children = [];
let stopping = false;

async function primaryLanAddress() {
  const socket = createSocket("udp4");
  try {
    await new Promise((resolve, reject) => {
      socket.once("error", reject);
      socket.connect(53, "1.1.1.1", resolve);
    });
    const address = socket.address().address;
    if (address && address !== "0.0.0.0" && !address.startsWith("127.")) return address;
  } catch {
    // Fall back to a private address if no default route is configured.
  } finally {
    socket.close();
  }

  const candidates = Object.values((await import("node:os")).networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .filter((entry) => entry.family === "IPv4" && !entry.internal)
    .map((entry) => entry.address)
    .filter((address) => address.startsWith("192.168.") || address.startsWith("10.") || /^172\.(1[6-9]|2\d|3[01])\./.test(address));
  const address = candidates[0];
  if (!address) throw new Error("No LAN IPv4 address found. Connect this computer to the branch network and try again.");
  return address;
}

function start(name, command, args, env) {
  const child = spawn(command, args, {
    stdio: "inherit",
    env: { ...process.env, ...env },
    shell: process.platform === "win32",
    detached: process.platform !== "win32",
  });
  children.push({ name, child });
  child.once("error", (error) => {
    console.error(`${name} could not start: ${error.message}`);
    void stop(1);
  });
  child.once("exit", (code) => {
    if (!stopping) {
      console.error(`${name} exited${code === null ? "" : ` with code ${code}`}. Stopping the LAN preview.`);
      void stop(code ?? 1);
    }
  });
  return child;
}

async function stop(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  for (const { child } of children) {
    try {
      if (process.platform === "win32") child.kill("SIGTERM");
      else process.kill(-child.pid, "SIGTERM");
    } catch {}
  }
  await delay(300);
  for (const { child } of children) {
    try {
      if (process.platform === "win32" && child.exitCode === null) child.kill("SIGKILL");
      else if (process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
    } catch {}
  }
  if (exitCode !== 0) process.exitCode = exitCode;
}

async function waitFor(url, label, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (children.some(({ child }) => child.exitCode !== null)) throw new Error(`${label} stopped during startup.`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return;
    } catch {
      await delay(500);
    }
  }
  throw new Error(`Timed out waiting for ${label} at ${url}. Check its startup logs and branch configuration.`);
}

async function buildWeb() {
  console.log("Building the branch interface...");
  const build = spawn(npm, ["run", "build", "--workspace", "branch-web"], {
    stdio: "inherit",
    env: process.env,
    shell: process.platform === "win32",
  });
  const code = await new Promise((resolve, reject) => {
    build.once("error", reject);
    build.once("exit", (status) => resolve(status ?? 1));
  });
  if (code !== 0) throw new Error("Branch interface build failed; the LAN preview was not started.");
}

process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());

try {
  await buildWeb();
  const lanAddress = await primaryLanAddress();
  start("Branch server", npm, ["run", "branch:dev"], {
    CLINICOS_SERVER_HOST: "0.0.0.0",
    CLINICOS_SERVE_WEB: "true",
  });

  console.log("\nStarting the ClinicOS branch server and waiting for the database and interface...");
  await Promise.all([
    waitFor("http://127.0.0.1:3001/api/health", "branch API"),
    waitFor("http://127.0.0.1:3001/", "branch interface"),
  ]);
  console.log("\nClinicOS LAN preview is ready");
  console.log(`Open from the branch computer or a LAN client: http://${lanAddress}:3001`);
  console.log("API and interface share this address. Use synthetic development data only. Press Ctrl+C to stop.\n");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Branch server failed to start.");
  await stop(1);
}
