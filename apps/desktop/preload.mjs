import { contextBridge } from "electron";

contextBridge.exposeInMainWorld("clinicOS", Object.freeze({
  desktop: true,
  platform: process.platform,
}));
