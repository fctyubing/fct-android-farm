'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('farm', {
  // 环境
  checkEnv: () => ipcRenderer.invoke('env:check'),
  kernels: () => ipcRenderer.invoke('kernels:list'),

  // 实例
  list: () => ipcRenderer.invoke('instances:list'),
  create: (opts) => ipcRenderer.invoke('instances:create', opts),
  update: (id, patch) => ipcRenderer.invoke('instances:update', id, patch),
  remove: (id, keepDisk) => ipcRenderer.invoke('instances:remove', id, keepDisk),
  switchKernel: (id, kernelId) => ipcRenderer.invoke('instances:switchKernel', id, kernelId),
  start: (id) => ipcRenderer.invoke('instances:start', id),
  stop: (id) => ipcRenderer.invoke('instances:stop', id),
  installApk: (id, apkPath) => ipcRenderer.invoke('instances:installApk', id, apkPath),

  // ROM
  pickRom: () => ipcRenderer.invoke('rom:pick'),
  analyzeRom: (p) => ipcRenderer.invoke('rom:analyze', p),

  // 其他
  devices: () => ipcRenderer.invoke('adb:devices'),
  openDataDir: () => ipcRenderer.invoke('app:openDataDir'),

  // 运行时部署
  runtimeManifest: () => ipcRenderer.invoke('runtime:manifest'),
  runtimeInstall: (onlyIds) => ipcRenderer.invoke('runtime:install', onlyIds),
  runtimeMirror: () => ipcRenderer.invoke('runtime:mirror'),

  // 事件
  onReady: (cb) => ipcRenderer.on('instance:ready', (_e, d) => cb(d)),
  onExited: (cb) => ipcRenderer.on('instance:exited', (_e, d) => cb(d)),
  onRuntimeLog: (cb) => ipcRenderer.on('runtime:log', (_e, d) => cb(d)),
  onRuntimeProgress: (cb) => ipcRenderer.on('runtime:progress', (_e, d) => cb(d)),
});
