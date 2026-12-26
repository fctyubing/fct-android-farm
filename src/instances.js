'use strict';
/**
 * 实例管理 —— 多 AVD 并行的核心
 *
 * 与 apkstart 的根本区别：
 *   apkstart：单 AVD + 多窗口（所有应用塞同一个 Android）
 *   本项目：  多 AVD + 每实例一窗（每个实例是一台独立设备）
 *
 * 实例隔离维度：
 *   - port       5554 / 5556 / 5558 / 5560 ...   （每实例占两个连号端口）
 *   - avdName    按实例 id 唯一命名
 *   - avdHome    每个实例独立的 AVD 目录
 *   - userdata   每个实例独立的 /data 分区
 *   - kernel     每个实例可绑定不同 Android 版本
 */

const fs = require('fs');
const path = require('path');
const { getKernel, defaultKernel } = require('./kernels');

const BASE_PORT = 5554; // 偶数端口，adb 用 port+1

class InstanceStore {
  /**
   * @param {string} rootDir 数据根目录，例如 %APPDATA%\\fct-android-farm
   */
  constructor(rootDir) {
    this.rootDir = rootDir;
    this.instancesDir = path.join(rootDir, 'instances');
    this.indexFile = path.join(rootDir, 'instances.json');
    fs.mkdirSync(this.instancesDir, { recursive: true });
    this._cache = null;
  }

  /** 读取实例索引 */
  load() {
    if (this._cache) return this._cache;
    try {
      const raw = fs.readFileSync(this.indexFile, 'utf8');
      const parsed = JSON.parse(raw);
      this._cache = Array.isArray(parsed.instances) ? parsed.instances : [];
    } catch (_) {
      this._cache = [];
    }
    return this._cache;
  }

  /** 写回索引 */
  save(instances) {
    this._cache = instances;
    const tmp = this.indexFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ instances }, null, 2), 'utf8');
    fs.renameSync(tmp, this.indexFile);
  }

  /** 按 id 查 */
  get(id) {
    return this.load().find((i) => i.id === id) || null;
  }

  /** 下一个可用端口（避开已占用） */
  nextPort() {
    const used = new Set(this.load().map((i) => i.port));
    let port = BASE_PORT;
    while (used.has(port) || used.has(port + 1)) port += 2;
    return port;
  }

  /** 生成实例 id（稳定且可读） */
  nextId() {
    const used = new Set(this.load().map((i) => i.id));
    let n = 1;
    while (used.has('vm' + n)) n++;
    return 'vm' + n;
  }

  /**
   * 创建实例
   * @param {object} opts
   * @param {string} [opts.name]    显示名
   * @param {string} [opts.kernel]  内核版本 id（如 android-14）
   * @param {number} [opts.ramMB]   内存
   * @param {number} [opts.diskGB]  data 分区大小
   * @param {number} [opts.cores]   CPU 核数
   */
  create(opts = {}) {
    const instances = this.load();
    const id = this.nextId();
    const port = this.nextPort();
    const kernel = getKernel(opts.kernel) || defaultKernel();

    const inst = {
      id,
      name: opts.name || `实例 ${id.toUpperCase()}`,
      port,
      adbSerial: `emulator-${port}`,
      kernelId: kernel.id,
      api: kernel.api,
      kernelVersion: kernel.kernel,
      systemImage: kernel.image,
      ramMB: Number(opts.ramMB) || 2048,
      cores: Number(opts.cores) || 2,
      diskGB: Number(opts.diskGB) || 4,
      avdName: `fctfarm_${id}`,
      dataDir: path.join(this.instancesDir, id),
      createdAt: Date.now(),
      status: 'stopped',
      // ROM 导入形态：'system-image' 走 Google 官方，'rom' 走用户导入
      source: 'system-image',
      romPath: null,
    };

    fs.mkdirSync(inst.dataDir, { recursive: true });
    instances.push(inst);
    this.save(instances);
    return inst;
  }

  /** 更新字段 */
  update(id, patch) {
    const instances = this.load();
    const idx = instances.findIndex((i) => i.id === id);
    if (idx < 0) throw new Error(`实例不存在: ${id}`);
    instances[idx] = { ...instances[idx], ...patch, id };
    this.save(instances);
    return instances[idx];
  }

  /** 删除实例（含磁盘数据） */
  remove(id, opts = {}) {
    const instances = this.load();
    const idx = instances.findIndex((i) => i.id === id);
    if (idx < 0) throw new Error(`实例不存在: ${id}`);
    const inst = instances[idx];
    if (opts.keepDisk !== true) {
      try {
        fs.rmSync(inst.dataDir, { recursive: true, force: true });
      } catch (_) {}
    }
    instances.splice(idx, 1);
    this.save(instances);
    return inst;
  }

  /** 全部实例 */
  list() {
    return this.load().slice();
  }

  /** 换内核 = 换镜像。会保留 /data 但需要重建 AVD 定义 */
  switchKernel(id, kernelId) {
    const kernel = getKernel(kernelId);
    if (!kernel) throw new Error(`未知内核版本: ${kernelId}`);
    return this.update(id, {
      kernelId: kernel.id,
      api: kernel.api,
      kernelVersion: kernel.kernel,
      systemImage: kernel.image,
      needsRebuild: true,
    });
  }
}

module.exports = { InstanceStore };
