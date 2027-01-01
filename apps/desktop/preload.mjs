import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("clinicOS", Object.freeze({
  desktop: true,
  platform: process.platform,
  discoverBranches: () => ipcRenderer.invoke("clinicos:discover-branches"),
}));
