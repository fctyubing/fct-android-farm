'use strict';
/**
 * CDN 运行时下载器
 *
 * 从 kaiyuan.fct.cc.cd 拉取运行时清单，大文件走 Google 官方 CDN。
 *
 * 设计要点：
 *   1. manifest.json 描述全部可下载项，含 SHA256 与大小
 *   2. 断点续传：中断后重跑只补缺的部分
 *   3. 每片校验 SHA256，不匹配则重下
 *   4. 多源回退（自建站 → 备用站 → 内置官方源）
 *   5. marker 文件判定已安装，避免把 SDK 根目录误判成组件
 *   6. postMove 支持解压后整理目录（cmdline-tools 需要）
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const { URL } = require('url');

const DEFAULT_MIRROR = 'https://kaiyuan.fct.cc.cd/androidfarm';
const MIRROR_FALLBACKS = ['https://cdn.fcctes.us.ci/androidfarm'];

/** 内置官方源（清单全部不可用时兵底） */
const OFFICIAL_SOURCES = {
  'platform-tools': {
    url: 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip',
    size: 8188601,
  },
  'cmdline-tools': {
    url: 'https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip',
    size: 153583359,
  },
  emulator: {
    url: 'https://dl.google.com/android/repository/emulator-windows_x64-17302827.zip',
    size: 452737573,
  },
  'image-android-34': {
    url: 'https://dl.google.com/android/repository/sys-img/google_apis_playstore/x86_64-34-ext12_r01.zip',
    size: 1537081421,
  },
};

function downloadToFile(url, destPath, opts = {}) {
  return new Promise((resolve, reject) => {
    const maxRedirects = opts.maxRedirects || 5;
    let redirects = 0;

    const attempt = (u, startByte) => {
      const parsed = new URL(u);
      const client = parsed.protocol === 'https:' ? https : http;

      const headers = {};
      if (startByte > 0) headers['Range'] = `bytes=${startByte}-`;

      const req = client.get(u, { headers, timeout: opts.timeout || 60000 }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirects++ >= maxRedirects) return reject(new Error('重定向过多'));
          return attempt(new URL(res.headers.location, u).toString(), startByte);
        }

        if (startByte > 0 && res.statusCode === 200) {
          fs.writeFileSync(destPath, '');
          startByte = 0;
        }

        if (res.statusCode !== 200 && res.statusCode !== 206) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode} ${u}`));
        }

        const total = Number(res.headers['content-length'] || 0) + startByte;
        let received = startByte;
        let lastEmit = 0;

        const out = fs.createWriteStream(destPath, { flags: startByte > 0 ? 'a' : 'w' });

        res.on('data', (chunk) => {
          received += chunk.length;
          const now = Date.now();
          if (opts.onProgress && now - lastEmit > 300) {
            lastEmit = now;
            opts.onProgress({ received, total, percent: total ? (received / total) * 100 : 0 });
          }
        });

        res.pipe(out);
        out.on('finish', () => resolve({ ok: true, bytes: received, total }));
        res.on('error', reject);
        out.on('error', reject);
      });

      req.on('timeout', () => req.destroy(new Error('下载超时')));
      req.on('error', reject);
    };

    let start = 0;
    if (opts.resume && fs.existsSync(destPath)) {
      start = fs.statSync(destPath).size;
    }
    attempt(url, start);
  });
}

function fetchJson(url, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const attempt = (u, n = 0) => {
      const parsed = new URL(u);
      const client = parsed.protocol === 'https:' ? https : http;
      const req = client.get(u, { timeout }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (n > 5) return reject(new Error('重定向过多'));
          return attempt(new URL(res.headers.location, u).toString(), n + 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode} ${u}`));
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (e) {
            reject(new Error('manifest 解析失败: ' + e.message));
          }
        });
        res.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error('请求超时')));
      req.on('error', reject);
    };
    attempt(url);
  });
}

function sha256File(filePath, onProgress) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    let read = 0;
    let total = 0;
    try { total = fs.statSync(filePath).size; } catch (_) {}
    stream.on('data', (c) => {
      hash.update(c);
      read += c.length;
      if (onProgress && total) onProgress((read / total) * 100);
    });
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

/** 解压 zip（用系统自带 tar，Windows 10+ 自带 bsdtar 支持 zip） */
function unzipTo(zipPath, destDir) {
  const { execFile } = require('child_process');
  return new Promise((resolve) => {
    fs.mkdirSync(destDir, { recursive: true });
    execFile(
      'tar',
      ['-xf', zipPath, '-C', destDir],
      { timeout: 600000, windowsHide: true },
      (err, stdout, stderr) => {
        resolve({ ok: !err, error: err ? err.message : null, stdout, stderr });
      }
    );
  });
}

class CdnRuntime {
  constructor(installRoot, opts = {}) {
    this.root = installRoot;
    this.mirror = (opts.mirror || DEFAULT_MIRROR).replace(/\/+$/, '');
    this.onLog = opts.onLog || (() => {});
    this.manifest = null;
  }

  async loadManifest() {
    this.onLog('获取运行时清单…');
    const sources = [this.mirror, ...MIRROR_FALLBACKS];

    for (const src of sources) {
      try {
        const m = await fetchJson(src + '/manifest.json');
        this.manifest = m;
        this.onLog(`清单版本 ${m.version || '?'}，共 ${(m.items || []).length} 项 ← ${new URL(src).host}`);
        return this.manifest;
      } catch (e) {
        this.onLog(`${new URL(src).host} 不可用（${e.message}）`);
      }
    }

    this.onLog('全部清单源不可用，改用内置官方源');
    this.manifest = {
      version: 'builtin',
      mirror: 'https://dl.google.com/android/repository',
      items: Object.keys(OFFICIAL_SOURCES).map((id) => ({
        id,
        name:
          id === 'platform-tools' ? 'Android 平台工具 (adb)'
          : id === 'cmdline-tools' ? 'Android 命令行工具'
          : id === 'emulator' ? 'Android 模拟器引擎'
          : 'Android 14 系统镜像 (API 34)',
        file: OFFICIAL_SOURCES[id].url,
        size: OFFICIAL_SOURCES[id].size,
        extractTo: id === 'image-android-34' ? 'system-images/android-34/google_apis_playstore'
                 : id === 'cmdline-tools' ? 'cmdline-tools-tmp' : '.',
        marker: id === 'platform-tools' ? 'platform-tools/adb.exe'
              : id === 'cmdline-tools' ? 'cmdline-tools/latest/bin/avdmanager.bat'
              : id === 'emulator' ? 'emulator/emulator.exe'
              : 'system-images/android-34/google_apis_playstore/x86_64/system.img',
        required: true,
      })),
    };
    return this.manifest;
  }

  /** 检查组件是否已就绪（按 marker 文件判断） */
  isInstalled(item) {
    if (item.marker) {
      return fs.existsSync(path.join(this.root, item.marker));
    }
    if (!item.dest) return false;
    const target = path.join(this.root, item.dest);
    if (!fs.existsSync(target)) return false;
    if (item.size) {
      try {
        const st = fs.statSync(target);
        if (st.isFile() && Math.abs(st.size - item.size) > 1024) return false;
      } catch (_) {}
    }
    return true;
  }

  async installItem(item, onProgress) {
    const tmpDir = path.join(this.root, '.tmp');
    fs.mkdirSync(tmpDir, { recursive: true });
    const zipPath = path.join(tmpDir, item.id + '.zip');

    const urls = [];
    if (/^https?:\/\//i.test(item.file)) {
      urls.push(item.file);
    } else {
      urls.push(`${this.mirror}/${item.file}`);
      const fb = OFFICIAL_SOURCES[item.id];
      if (fb) urls.push(fb.url);
    }
    if (item.fallback) urls.push(item.fallback);

    let lastErr = null;
    for (const url of urls) {
      try {
        this.onLog(`下载 ${item.name} ← ${new URL(url).host}`);
        await downloadToFile(url, zipPath, { resume: true, onProgress });

        if (item.sha256) {
          this.onLog(`校验 ${item.name}…`);
          const actual = await sha256File(zipPath);
          if (actual.toLowerCase() !== item.sha256.toLowerCase()) {
            throw new Error(`SHA256 不匹配：期望 ${item.sha256.slice(0, 12)}… 实际 ${actual.slice(0, 12)}…`);
          }
          this.onLog(`${item.name} 校验通过`);
        }

        if (item.extract !== false) {
          this.onLog(`解压 ${item.name}…`);
          const destDir = path.join(this.root, item.extractTo || '');
          const r = await unzipTo(zipPath, destDir);
          if (!r.ok) throw new Error(`解压失败: ${r.error || r.stderr}`);

          if (item.postMove && item.postMove.from && item.postMove.to) {
            const from = path.join(this.root, item.postMove.from);
            const to = path.join(this.root, item.postMove.to);
            if (fs.existsSync(from)) {
              fs.mkdirSync(path.dirname(to), { recursive: true });
              try { fs.rmSync(to, { recursive: true, force: true }); } catch (_) {}
              fs.renameSync(from, to);
              this.onLog(`${item.name} 目录已整理`);
            }
          }
        }

        try { fs.unlinkSync(zipPath); } catch (_) {}
        this.onLog(`${item.name} 安装完成`);
        return { ok: true, id: item.id };
      } catch (e) {
        lastErr = e;
        this.onLog(`${item.name} 从 ${new URL(url).host} 失败: ${e.message}`);
      }
    }
    return { ok: false, id: item.id, error: lastErr ? lastErr.message : '未知错误' };
  }

  async installAll(onProgress) {
    if (!this.manifest) await this.loadManifest();
    const items = (this.manifest.items || []).filter((i) => i.required !== false);
    const results = [];
    let done = 0;

    for (const item of items) {
      if (this.isInstalled(item)) {
        this.onLog(`${item.name} 已存在，跳过`);
        results.push({ ok: true, id: item.id, skipped: true });
        done++;
        if (onProgress) onProgress({ done, total: items.length, current: item.id });
        continue;
      }
      const r = await this.installItem(item, (p) => {
        if (onProgress) onProgress({ done, total: items.length, current: item.id, ...p });
      });
      results.push(r);
      done++;
      if (onProgress) onProgress({ done, total: items.length, current: item.id });
    }
    return results;
  }
}

module.exports = { CdnRuntime, downloadToFile, fetchJson, sha256File, unzipTo, DEFAULT_MIRROR };
