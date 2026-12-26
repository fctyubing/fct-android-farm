'use strict';
/**
 * FCT AndroidFarm —— 主进程
 *
 * 设计目标：
 *   1. 多实例并行，每实例一台独立 Android 设备
 *   2. 内核版本可切换（底层 = 换 system image）
 *   3. ROM 导入（zip 内含 img）
 *   4. 每实例独立 adb serial，可被外部工具识别
 */

const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const { InstanceStore } = require('./instances');
const { Engine } = require('./engine');
const { KERNELS, getKernel } = require('./kernels');
const { analyzeRom } = require('./rom');
const { CdnRuntime, DEFAULT_MIRROR } = require('./cdn');

let store = null;
let engine = null;
const running = new Map();

function dataRoot() {
  return path.join(app.getPath('appData'), 'fct-android-farm');
}

function sdkRoot() {
  const custom = process.env.FCT_ANDROID_SDK;
  if (custom && fs.existsSync(custom)) return custom;
  return path.join(dataRoot(), 'sdk');
}

let mainWin = null;

function createWindow() {
  mainWin = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 600,
    title: 'FCT AndroidFarm',
    backgroundColor: '#0f1420',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWin.loadFile(path.join(__dirname, 'ui', 'index.html'));
  if (process.argv.includes('--dev')) mainWin.webContents.openDevTools();
}

app.whenReady().then(() => {
  fs.mkdirSync(dataRoot(), { recursive: true });
  store = new InstanceStore(dataRoot());
  engine = new Engine(sdkRoot());
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---------- IPC ----------

ipcMain.handle('kernels:list', () => KERNELS);

ipcMain.handle('env:check', () => {
  const e = engine.check();
  return {
    ...e,
    dataRoot: dataRoot(),
    sdkRoot: sdkRoot(),
    node: process.versions.node,
    electron: process.versions.electron,
    platform: process.platform,
    arch: process.arch,
    totalMemGB: Math.round(os.totalmem() / 1073741824 * 10) / 10,
    freeMemGB: Math.round(os.freemem() / 1073741824 * 10) / 10,
  };
});

ipcMain.handle('instances:list', () => {
  return store.list().map((i) => ({
    ...i,
    running: running.has(i.id),
    kernel: getKernel(i.kernelId),
  }));
});

ipcMain.handle('instances:create', (_e, opts) => {
  try {
    return { ok: true, instance: store.create(opts || {}) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('instances:update', (_e, id, patch) => {
  try {
    return { ok: true, instance: store.update(id, patch) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('instances:remove', async (_e, id, keepDisk) => {
  try {
    const child = running.get(id);
    if (child) { try { child.kill(); } catch (_) {} running.delete(id); }
    const inst = store.get(id);
    if (inst) { try { await engine.stop(inst); } catch (_) {} }
    return { ok: true, removed: store.remove(id, { keepDisk: !!keepDisk }) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('instances:switchKernel', (_e, id, kernelId) => {
  try {
    return { ok: true, instance: store.switchKernel(id, kernelId), kernel: getKernel(kernelId) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('instances:start', async (_e, id) => {
  const inst = store.get(id);
  if (!inst) return { ok: false, error: '实例不存在' };
  if (running.has(id)) return { ok: false, error: '实例已在运行' };

  try {
    const avdCfg = path.join(inst.dataDir, inst.avdName + '.avd', 'config.ini');
    if (!fs.existsSync(avdCfg)) {
      const r = await engine.createAvd(inst);
      if (!r.ok) {
        return { ok: false, error: '创建 AVD 失败: ' + (r.stderr || r.error || '') };
      }
    }
    const child = engine.launch(inst);
    running.set(id, child);
    store.update(id, { status: 'starting' });

    child.on('exit', (code) => {
      running.delete(id);
      store.update(id, { status: 'stopped' });
      if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('instance:exited', { id, code });
    });

    (async () => {
      const okDevice = await engine.waitForDevice(inst.adbSerial, 90000);
      const okBoot = okDevice ? await engine.waitForBoot(inst.adbSerial, 180000) : false;
      store.update(id, { status: okBoot ? 'running' : okDevice ? 'booting' : 'error' });
      if (mainWin && !mainWin.isDestroyed()) {
        mainWin.webContents.send('instance:ready', {
          id, device: okDevice, boot: okBoot, serial: inst.adbSerial,
        });
      }
    })();

    return { ok: true, serial: inst.adbSerial, port: inst.port };
  } catch (e) {
    running.delete(id);
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('instances:stop', async (_e, id) => {
  const inst = store.get(id);
  if (!inst) return { ok: false, error: '实例不存在' };
  try { await engine.stop(inst); } catch (_) {}
  const child = running.get(id);
  if (child) { try { child.kill(); } catch (_) {} running.delete(id); }
  store.update(id, { status: 'stopped' });
  return { ok: true };
});

ipcMain.handle('instances:installApk', async (_e, id, apkPath) => {
  const inst = store.get(id);
  if (!inst) return { ok: false, error: '实例不存在' };
  const { run } = require('./engine');
  const r = await run(engine.adbBin, ['-s', inst.adbSerial, 'install', '-r', apkPath], { timeout: 300000 });
  return { ok: r.ok, stdout: r.stdout, stderr: r.stderr };
});

ipcMain.handle('rom:pick', async () => {
  const res = await dialog.showOpenDialog(mainWin, {
    title: '选择 ROM 包',
    filters: [
      { name: 'ROM 包', extensions: ['zip', 'img', 'tar', 'gz', '7z'] },
      { name: '全部文件', extensions: ['*'] },
    ],
    properties: ['openFile'],
  });
  if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true };
  return { ok: true, info: analyzeRom(res.filePaths[0]) };
});

ipcMain.handle('rom:analyze', (_e, p) => analyzeRom(p));

ipcMain.handle('adb:devices', async () => await engine.devices());

ipcMain.handle('app:openDataDir', () => {
  require('electron').shell.openPath(dataRoot());
});

// ---------- 运行时部署（走自建 CDN）----------

let runtimeInstalling = false;

ipcMain.handle('runtime:manifest', async () => {
  const cdn = new CdnRuntime(sdkRoot(), { mirror: process.env.FCT_RUNTIME_MIRROR || DEFAULT_MIRROR });
  try {
    const m = await cdn.loadManifest();
    const items = (m.items || []).map((i) => ({
      id: i.id, name: i.name, size: i.size,
      required: i.required !== false,
      installed: cdn.isInstalled(i),
    }));
    return { ok: true, manifest: { ...m, items } };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('runtime:install', async (_e, onlyIds) => {
  if (runtimeInstalling) return { ok: false, error: '部署已在进行中' };
  runtimeInstalling = true;

  const log = (msg) => {
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('runtime:log', { msg, time: Date.now() });
  };

  try {
    const cdn = new CdnRuntime(sdkRoot(), {
      mirror: process.env.FCT_RUNTIME_MIRROR || DEFAULT_MIRROR,
      onLog: log,
    });
    log('开始部署运行时');
    await cdn.loadManifest();

    const manifest = cdn.manifest;
    let items = (manifest.items || []).filter((i) => i.required !== false);
    if (Array.isArray(onlyIds) && onlyIds.length) {
      items = items.filter((i) => onlyIds.includes(i.id));
      cdn.manifest = { ...manifest, items };
    }

    const results = await cdn.installAll((p) => {
      if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('runtime:progress', p);
    });

    const failed = results.filter((r) => !r.ok);
    runtimeInstalling = false;
    log(failed.length ? `部署完成，${failed.length} 项失败` : '部署全部完成');
    return { ok: failed.length === 0, results, failed };
  } catch (e) {
    runtimeInstalling = false;
    log('部署失败: ' + e.message);
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('runtime:mirror', () => process.env.FCT_RUNTIME_MIRROR || DEFAULT_MIRROR);
