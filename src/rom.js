'use strict';
/**
 * ROM 导入器
 *
 * 支持的输入形态：
 *   1. .zip / .tar.gz / .7z 内含 *.img（system.img / vendor.img / boot.img ...）
 *   2. 裸 .img 文件
 *
 * 识别逻辑：
 *   - 遍历压缩包条目，按文件名匹配分区类型
 *   - 读镜像头部判断文件系统（ext4 / erofs / f2fs / sparse）
 *   - 判断这是「完整可启动镜像」还是「仅分区镜像」
 *
 * 关键限制（必须在 UI 上明确提示）：
 *   GSI 通常只含 system.img，不含 boot.img（内核+ramdisk），
 *   这类包无法直接作为模拟器启动镜像使用，只能作为分区替换材料。
 */

const fs = require('fs');
const path = require('path');

/** ext4 / erofs / f2fs 魔数探测 */
function probeFs(buf) {
  // ext2/3/4: 偏移 1080 处 0xEF53
  if (buf.length >= 1082 && buf.readUInt16LE(1080) === 0xef53) return 'ext4';
  // erofs: 偏移 1024 处 0xE0F5E1E2
  if (buf.length >= 1028 && buf.readUInt32LE(1024) === 0xe0f5e1e2) return 'erofs';
  // f2fs: 偏移 1024 处 0xF2F52010
  if (buf.length >= 1028 && buf.readUInt32LE(1024) === 0xf2f52010) return 'f2fs';
  // Android sparse image: 0x3AFF26ED
  if (buf.length >= 4 && buf.readUInt32LE(0) === 0x3aff26ed) return 'sparse';
  // Android boot image
  if (buf.length >= 8 && buf.toString('ascii', 0, 8) === 'ANDROID!') return 'bootimg';
  return 'unknown';
}

/** 从 zip 中央目录读条目列表（不依赖第三方库） */
function listZipEntries(filePath) {
  const entries = [];
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    // 从尾部找 EOCD（0x06054b50），最多回看 64KB
    const tailLen = Math.min(65557, stat.size);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, stat.size - tailLen);

    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) return entries;

    const total = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);

    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOffset);

    let p = 0;
    for (let n = 0; n < total && p + 46 <= cd.length; n++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) break;
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const uncompSize = cd.readUInt32LE(p + 24);
      const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
      entries.push({ name, uncompSize });
      p += 46 + nameLen + extraLen + commentLen;
    }
  } finally {
    fs.closeSync(fd);
  }
  return entries;
}

/** 分区名归类 */
function classifyPartition(name) {
  const b = path.basename(name).toLowerCase();
  const m = b.match(/^(system|vendor|boot|dtbo|vbmeta|super|product|odm|userdata|recovery|init_boot|vendor_boot)[._-]?/);
  if (m) return m[1] === 'init_boot' ? 'init_boot' : m[1];
  return null;
}

/**
 * 分析一个 ROM 包
 * @returns {{ok:boolean, kind:string, partitions:object[], bootable:boolean, reasons:string[]}}
 */
function analyzeRom(filePath) {
  const result = {
    ok: false,
    kind: 'unknown',
    file: filePath,
    partitions: [],
    bootable: false,
    reasons: [],
    error: null,
  };

  try {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.img') {
      const fd = fs.openSync(filePath, 'r');
      const head = Buffer.alloc(4096);
      fs.readSync(fd, head, 0, 4096, 0);
      fs.closeSync(fd);
      const fsType = probeFs(head);
      result.kind = 'raw-image';
      result.partitions.push({ name: path.basename(filePath), fs: fsType, size: fs.statSync(filePath).size });
      result.ok = true;
      result.reasons.push('裸镜像，需自行判断是哪个分区');
      return result;
    }

    if (ext === '.zip') {
      const entries = listZipEntries(filePath);
      result.kind = 'zip';
      const imgs = entries.filter((e) => /\.img$/i.test(e.name));
      if (!imgs.length) {
        result.error = '压缩包内没有 .img 文件';
        return result;
      }
      const has = {};
      for (const e of imgs) {
        const part = classifyPartition(e.name);
        result.partitions.push({
          name: e.name,
          part,
          size: e.uncompSize,
        });
        if (part) has[part] = true;
      }
      result.ok = true;

      // 可启动判定：需要 boot（内核/ramdisk）+ system
      const need = ['boot', 'system'];
      const missing = need.filter((k) => !has[k]);
      if (missing.length) {
        result.reasons.push(
          `缺少 ${missing.join(' / ')} —— 这是分区镜像，不含内核与 init，模拟器无法直接启动`
        );
        if (!has.boot) {
          result.reasons.push('GSI 类包通常只有 system.img，需要配套 boot.img 才能开机');
        }
        result.bootable = false;
      } else {
        result.bootable = true;
        result.reasons.push('包含 boot + system，理论上可启动');
      }
      return result;
    }

    result.error = `不支持的格式: ${ext}`;
    return result;
  } catch (e) {
    result.error = e.message;
    return result;
  }
}

module.exports = { analyzeRom, listZipEntries, probeFs, classifyPartition };
