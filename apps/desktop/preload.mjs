import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("clinicOS", Object.freeze({
  desktop: true,
  platform: process.platform,
  discoverBranches: () => ipcRenderer.invoke("clinicos:discover-branches"),
  localBranchConfigured: () => ipcRenderer.invoke("clinicos:local-branch-configured"),
  localBranchStatus: () => ipcRenderer.invoke("clinicos:local-branch-status"),
  retryLocalBranch: () => ipcRenderer.invoke("clinicos:retry-local-branch"),
  setupLocalBranch: (input) => ipcRenderer.invoke("clinicos:setup-local-branch", input),
  installLocalDatabase: () => ipcRenderer.invoke("clinicos:install-local-database"),
  onSetupProgress: (callback) => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on("clinicos:setup-progress", listener);
    return () => ipcRenderer.removeListener("clinicos:setup-progress", listener);
  },
}));
