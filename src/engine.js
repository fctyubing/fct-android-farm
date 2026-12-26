'use strict';
/**
 * 模拟器引擎层
 *
 * 负责三件事：
 *   1. 探测/下载 Android SDK 组件（emulator、platform-tools、system-images）
 *   2. 为实例创建 AVD 定义（avdmanager）
 *   3. 启动/停止 emulator 进程
 *
 * 端口约定：实例 port 为偶数（5554、5556…），adb 用 port+1（5555、5557…）
 */

const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

/**
 * 执行外部命令
 *
 * 注意：Node 18.20.2 / 20.12.2 起（CVE-2024-27980），execFile/spawn 不允许
 * 直接执行 .bat / .cmd，会抛 spawn EINVAL。avdmanager.bat、sdkmanager.bat
 * 都是批处理，必须显式经由 cmd.exe 启动，并且参数做一次转义。
 */
function run(cmd, args, opts = {}) {
  const isBatch = /\.(bat|cmd)$/i.test(cmd);
  const realCmd = isBatch ? process.env.ComSpec || 'cmd.exe' : cmd;
  const realArgs = isBatch
    ? ['/d', '/s', '/c', `"${cmd}"`, ...args]
    : args;

  return new Promise((resolve) => {
    execFile(
      realCmd,
      realArgs,
      {
        timeout: opts.timeout || 120000,
        windowsHide: true,
        ...opts,
        windowsVerbatimArguments: isBatch ? true : !!opts.windowsVerbatimArguments,
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err ? err.code || 1 : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          error: err ? err.message : null,
        });
      }
    );
  });
}

class Engine {
  /**
   * @param {string} sdkRoot SDK 根目录（含 emulator/、platform-tools/、system-images/）
   */
  constructor(sdkRoot) {
    this.sdkRoot = sdkRoot;
  }

  get emulatorBin() {
    return path.join(this.sdkRoot, 'emulator', 'emulator.exe');
  }
  get adbBin() {
    return path.join(this.sdkRoot, 'platform-tools', 'adb.exe');
  }
  get avdmanagerBin() {
    return path.join(this.sdkRoot, 'cmdline-tools', 'latest', 'bin', 'avdmanager.bat');
  }
  get sdkmanagerBin() {
    return path.join(this.sdkRoot, 'cmdline-tools', 'latest', 'bin', 'sdkmanager.bat');
  }

  /** SDK 是否大致就绪 */
  check() {
    return {
      sdkRoot: this.sdkRoot,
      emulator: fs.existsSync(this.emulatorBin),
      adb: fs.existsSync(this.adbBin),
      avdmanager: fs.existsSync(this.avdmanagerBin),
      sdkmanager: fs.existsSync(this.sdkmanagerBin),
      systemImages: this.listSystemImages(),
    };
  }

  /** 列出已下载的 system image */
  listSystemImages() {
    const dir = path.join(this.sdkRoot, 'system-images');
    const out = [];
    if (!fs.existsSync(dir)) return out;
    for (const api of fs.readdirSync(dir)) {
      const apiDir = path.join(dir, api);
      if (!fs.statSync(apiDir).isDirectory()) continue;
      for (const tag of fs.readdirSync(apiDir)) {
        const tagDir = path.join(apiDir, tag);
        if (!fs.statSync(tagDir).isDirectory()) continue;
        for (const abi of fs.readdirSync(tagDir)) {
          const abiDir = path.join(tagDir, abi);
          if (!fs.statSync(abiDir).isDirectory()) continue;
          out.push({
            api,
            tag,
            abi,
            // api 目录名本身就带 android- 前缀（如 android-34-ext12），不能再补一次
            package: `system-images;${api};${tag};${abi}`,
            path: abiDir,
          });
        }
      }
    }
    return out;
  }

  /**
   * 实例的 AVD 存放目录
   * avdmanager 会把 <name>.ini 与 <name>.avd/ 都放在 ANDROID_AVD_HOME 根下，
   * emulator 也从该根目录直接找 <name>.ini，所以两边必须用同一个值。
   */
  _avdHome(inst) {
    return path.join(inst.dataDir, 'avd');
  }

  /**
   * 创建 AVD
   * avdmanager create avd -n <name> -k <package> -d pixel_6 --force
   */
  async createAvd(inst) {
    if (!fs.existsSync(this.avdmanagerBin)) {
      return { ok: false, error: 'avdmanager 不存在，请先安装 Android SDK cmdline-tools' };
    }
    const args = [
      'create', 'avd',
      '-n', inst.avdName,
      '-k', inst.systemImage,
      '-d', 'pixel_6',
      '--force',
    ];
    // 让 avdmanager 把 AVD 落在实例自己的目录
    const avdHome = this._avdHome(inst);
    fs.mkdirSync(avdHome, { recursive: true });
    const env = {
      ...process.env,
      ANDROID_SDK_ROOT: this.sdkRoot,
      ANDROID_AVD_HOME: avdHome,
      ANDROID_USER_HOME: inst.dataDir,
    };
    const r = await run(this.avdmanagerBin, args, { env });

    if (r.ok) {
      // 写入实例专属配置：内存 / 核数 / 磁盘
      this._patchAvdConfig(inst);
    } else if (/inconsistent location/i.test(r.stderr || '')) {
      // 镜像目录名与 package id 不一致（如把 android-34-ext12 解到了 android-34）
      // avdmanager 会拒绝，自动按它期望的位置纠正一次再重试
      if (this._relocateSystemImage(r.stderr)) {
        const retry = await run(this.avdmanagerBin, args, { env });
        if (retry.ok) this._patchAvdConfig(inst);
        return retry;
      }
    }
    return r;
  }

  /**
   * 依据 avdmanager 的报错把镜像目录挪到正确位置
   * Expected '...\system-images\android-34-ext12\google_apis_playstore\x86_64'
   */
  _relocateSystemImage(stderr) {
    const m = String(stderr).match(/Expected '([^']+)'/i);
    if (!m) return false;
    const expected = m[1];
    const actual = String(stderr).match(/inconsistent location '([^']+)'/i);
    if (!actual) return false;
    const from = actual[1];
    if (!fs.existsSync(from) || fs.existsSync(expected)) return false;
    try {
      fs.mkdirSync(path.dirname(expected), { recursive: true });
      fs.renameSync(from, expected);
      // 清掉迁移后留下的空目录
      try { fs.rmdirSync(path.dirname(from)); } catch (_) {}
      return true;
    } catch (_) {
      return false;
    }
  }

  /** 改 AVD 的 config.ini，塞进实例资源参数 */
  _patchAvdConfig(inst) {
    const cfg = path.join(this._avdHome(inst), inst.avdName + '.avd', 'config.ini');
    if (!fs.existsSync(cfg)) return;
    let txt = fs.readFileSync(cfg, 'utf8');
    const set = (k, v) => {
      const re = new RegExp(`^${k}=.*$`, 'm');
      txt = re.test(txt) ? txt.replace(re, `${k}=${v}`) : txt + `\n${k}=${v}`;
    };
    set('hw.ramSize', inst.ramMB);
    set('hw.cpu.ncore', inst.cores);
    set('disk.dataPartition.size', inst.diskGB + 'G');
    set('hw.keyboard', 'yes');
    set('vm.heapSize', '256');
    fs.writeFileSync(cfg, txt, 'utf8');
  }

  /**
   * 启动一个实例
   * 关键参数：
   *   -port <port>        独立端口，多开必需
   *   -avd <name>         实例专属 AVD
   *   -no-snapshot-save   避免多实例抢快照
   *   -gpu swiftshader_indirect  与 apkstart 同款软件渲染，最稳
   */
  launch(inst, opts = {}) {
    if (!fs.existsSync(this.emulatorBin)) {
      throw new Error('emulator.exe 不存在，请先部署运行时');
    }
    const args = [
      '-avd', inst.avdName,
      '-port', String(inst.port),
      '-no-boot-anim',
      '-gpu', opts.gpu || 'swiftshader_indirect',
      '-no-audio',
      '-netdelay', 'none',
      '-netspeed', 'full',
    ];
    if (opts.headless) args.push('-no-window');

    const env = {
      ...process.env,
      ANDROID_SDK_ROOT: this.sdkRoot,
      ANDROID_AVD_HOME: this._avdHome(inst),
      ANDROID_USER_HOME: inst.dataDir,
    };

    const child = spawn(this.emulatorBin, args, {
      env,
      windowsHide: false,
      detached: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    return child;
  }

  /** 等 adb 认到设备 */
  async waitForDevice(serial, timeoutMs = 120000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const r = await run(this.adbBin, ['-s', serial, 'get-state'], { timeout: 8000 });
      if (r.ok && r.stdout.trim() === 'device') return true;
      await new Promise((r2) => setTimeout(r2, 1500));
    }
    return false;
  }

  /** 等系统启动完成（boot_completed=1） */
  async waitForBoot(serial, timeoutMs = 180000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const r = await run(
        this.adbBin,
        ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'],
        { timeout: 8000 }
      );
      if (r.ok && r.stdout.trim() === '1') return true;
      await new Promise((r2) => setTimeout(r2, 2000));
    }
    return false;
  }

  /** 停止实例 */
  async stop(inst) {
    const r = await run(this.adbBin, ['-s', inst.adbSerial, 'emu', 'kill'], { timeout: 15000 });
    return r.ok;
  }

  /** 全设备列表 */
  async devices() {
    const r = await run(this.adbBin, ['devices', '-l'], { timeout: 10000 });
    return r.stdout
      .split(/\r?\n/)
      .slice(1)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [serial, state] = l.split(/\s+/);
        return { serial, state, raw: l };
      });
  }
}

module.exports = { Engine, run };
