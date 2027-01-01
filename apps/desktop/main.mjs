import { app, BrowserWindow, ipcMain, shell } from "electron";
import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
