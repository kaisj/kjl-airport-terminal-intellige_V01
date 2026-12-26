/* eslint-disable @typescript-eslint/no-require-imports */
const { contextBridge } = require('electron');

// Minimal safe IPC bridge (no raw fs or child_process exposed to renderer)
contextBridge.exposeInMainWorld('kjlDesktop', {
  platform: process.platform,
  appVersion: '2.0.0',
});
