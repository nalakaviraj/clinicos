import { app, BrowserWindow, ipcMain, shell } from "electron";
import { spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { access } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setupLocalBranch, shutdownLocalBranchServer, startConfiguredBranchServer } from "./local-server.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));

function broadcastAddress(address, netmask) {
  const ip = address.split(".").map(Number);
  const mask = netmask.split(".").map(Number);
  if (ip.length !== 4 || mask.length !== 4 || [...ip, ...mask].some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return null;
  return ip.map((value, index) => value | (mask[index] ^ 255)).join(".");
}

function discoverBranchServers() {
  const socket = createSocket("udp4");
  const found = new Map();
  return new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { socket.close(); } catch {}
      resolve([...found.values()].sort((a, b) => a.branchName.localeCompare(b.branchName)));
    };
    const timer = setTimeout(finish, 1600);
    socket.on("message", (message, remote) => {
      try {
        const payload = JSON.parse(message.toString("utf8"));
        if (payload.protocol !== "clinicos-branch-v1" || typeof payload.branchId !== "string" || typeof payload.branchName !== "string" || !Number.isInteger(payload.port) || payload.port < 1 || payload.port > 65535) return;
        const address = `http://${remote.address}:${payload.port}`;
        const key = `${payload.branchId}:${remote.address}`;
        found.set(key, { branchId: payload.branchId, branchName: payload.branchName, address });
      } catch {}
    });
    socket.once("error", () => finish());
    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
        const targets = new Set(["255.255.255.255"]);
        for (const entries of Object.values(networkInterfaces())) {
          for (const entry of entries ?? []) {
            if (entry.family !== "IPv4" || entry.internal) continue;
            const target = broadcastAddress(entry.address, entry.netmask);
            if (target) targets.add(target);
          }
        }
        const discovery = Buffer.from("clinicos.discover.v1");
        for (const target of targets) socket.send(discovery, 3011, target, () => {});
      } catch {
        finish();
      }
    });
  });
}

ipcMain.handle("clinicos:discover-branches", () => discoverBranchServers());
let localServerStartupError = "";
ipcMain.handle("clinicos:local-branch-configured", async () => {
  try { await access(join(app.getPath("userData"), "branch.env")); return true; }
  catch { return false; }
});
ipcMain.handle("clinicos:local-branch-status", async () => {
  let configured = false;
  try { await access(join(app.getPath("userData"), "branch.env")); configured = true; } catch {}
  return { configured, error: localServerStartupError };
});
ipcMain.handle("clinicos:retry-local-branch", async () => {
  try {
    const started = await startConfiguredBranchServer(join(app.getPath("userData"), "branch.env"));
    if (!started) throw new Error("No local branch setup was found on this computer.");
    localServerStartupError = "";
    return { started: true };
  } catch (error) {
    localServerStartupError = error instanceof Error ? error.message : "Local branch server did not start.";
    throw new Error(localServerStartupError);
  }
});

let localSetupRunning = false;
ipcMain.handle("clinicos:setup-local-branch", async (event, input) => {
  if (localSetupRunning) throw new Error("Branch setup is already running.");
  localSetupRunning = true;
  try {
    const result = await setupLocalBranch(input, join(app.getPath("userData"), "branch.env"), (message) => {
      if (!event.sender.isDestroyed()) event.sender.send("clinicos:setup-progress", message);
    });
    localServerStartupError = "";
    return result;
  } catch (error) {
    localServerStartupError = error instanceof Error ? error.message : "Local branch setup could not be completed.";
    throw error;
  } finally {
    localSetupRunning = false;
  }
});

let databaseInstallRunning = false;
ipcMain.handle("clinicos:install-local-database", async () => {
  if (process.platform !== "win32") throw new Error("The guided database installer is available on Windows branch computers.");
  if (databaseInstallRunning) throw new Error("Database installation is already running.");
  databaseInstallRunning = true;
  const scriptPath = app.isPackaged
    ? join(process.resourcesPath, "setup-database-windows.ps1")
    : join(here, "..", "..", "scripts", "setup-database-windows.ps1");
  try {
    await access(scriptPath);
    const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath], { windowsHide: true, stdio: "ignore" });
    const exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? 1));
    });
    if (exitCode !== 0) throw new Error(`Database installation ended with exit code ${exitCode}.`);
    return { installed: true };
  } finally {
    databaseInstallRunning = false;
  }
});

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 960,
    minHeight: 640,
    title: "clinicOS · Branch workspace",
    backgroundColor: "#f6f8fb",
    show: false,
    webPreferences: {
      preload: join(here, "preload.mjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  window.once("ready-to-show", () => window.show());
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });

  const devUrl = process.env.CLINICOS_RENDERER_URL;
  if (devUrl) {
    void window.loadURL(devUrl);
  } else {
    void window.loadFile(join(here, "..", "branch-web", "dist", "index.html"));
  }
}

app.whenReady().then(async () => {
  try { await startConfiguredBranchServer(join(app.getPath("userData"), "branch.env")); }
  catch (error) {
    localServerStartupError = error instanceof Error ? error.message : "Local branch server did not start.";
    console.error("Could not start the saved local ClinicOS branch server.", error);
  }
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

let closingLocalServer = false;
app.on("before-quit", (event) => {
  if (closingLocalServer) return;
  event.preventDefault();
  closingLocalServer = true;
  void shutdownLocalBranchServer().catch((error) => {
    console.error("The local branch server did not shut down cleanly.", error);
  }).finally(() => app.quit());
});
