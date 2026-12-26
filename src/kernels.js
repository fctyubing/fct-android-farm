'use strict';
/**
 * 内核版本 ↔ Android 系统镜像 映射表
 *
 * 说明：Windows 上没有宿主内核可用，所谓「切换内核版本」在这里的真实含义是
 * 「切换 Android 系统镜像」，因为系统镜像自带对应版本的 Linux 内核：
 *
 *   Android 10 (API 29) → 内核 4.14 / 4.19
 *   Android 11 (API 30) → 内核 5.4
 *   Android 12 (API 31) → 内核 5.4 / 5.10
 *   Android 13 (API 33) → 内核 5.10 / 5.15
 *   Android 14 (API 34) → 内核 5.15
 *   Android 15 (API 35) → 内核 6.1
 *   Android 16 (API 36) → 内核 6.6
 *
 * 每个 image 的 system image 包名来自 Google 官方 sdkmanager 索引，
 * 可以在 sdkmanager --list 里直接查到。
 */

const KERNELS = [
  {
    id: 'android-16',
    label: 'Android 16',
    api: 36,
    kernel: '6.6.x',
    kernelFamily: '6.6',
    image: 'system-images;android-36;google_apis_playstore;x86_64',
    abi: 'x86_64',
    approxSizeGB: 3.4,
    stable: false,
  },
  {
    id: 'android-15',
    label: 'Android 15',
    api: 35,
    kernel: '6.1.x',
    kernelFamily: '6.1',
    image: 'system-images;android-35;google_apis_playstore;x86_64',
    abi: 'x86_64',
    approxSizeGB: 3.3,
    stable: true,
  },
  {
    id: 'android-14',
    label: 'Android 14',
    api: 34,
    kernel: '5.15.x',
    kernelFamily: '5.15',
    image: 'system-images;android-34-ext12;google_apis_playstore;x86_64',
    abi: 'x86_64',
    approxSizeGB: 3.1,
    stable: true,
    recommended: true,
  },
  {
    id: 'android-13',
    label: 'Android 13',
    api: 33,
    kernel: '5.10.x',
    kernelFamily: '5.10',
    image: 'system-images;android-33;google_apis_playstore;x86_64',
    abi: 'x86_64',
    approxSizeGB: 2.9,
    stable: true,
  },
  {
    id: 'android-12',
    label: 'Android 12',
    api: 31,
    kernel: '5.10.x',
    kernelFamily: '5.10',
    image: 'system-images;android-31;google_apis_playstore;x86_64',
    abi: 'x86_64',
    approxSizeGB: 2.7,
    stable: true,
  },
  {
    id: 'android-11',
    label: 'Android 11',
    api: 30,
    kernel: '5.4.0',
    kernelFamily: '5.4',
    image: 'system-images;android-30;google_apis_playstore;x86_64',
    abi: 'x86_64',
    approxSizeGB: 2.5,
    stable: true,
  },
  {
    id: 'android-10',
    label: 'Android 10',
    api: 29,
    kernel: '4.19.x',
    kernelFamily: '4.19',
    image: 'system-images;android-29;google_apis_playstore;x86_64',
    abi: 'x86_64',
    approxSizeGB: 2.2,
    stable: true,
  },
  {
    id: 'android-09',
    label: 'Android 9',
    api: 28,
    kernel: '4.14.x',
    kernelFamily: '4.14',
    image: 'system-images;android-28;google_apis_playstore;x86_64',
    abi: 'x86_64',
    approxSizeGB: 2.0,
    stable: true,
  },
];

/** 按 id 取内核定义 */
function getKernel(id) {
  return KERNELS.find((k) => k.id === id) || null;
}

/** 按内核大版本号取（用户说「5.10」时用） */
function getKernelByVersion(ver) {
  const v = String(ver).trim();
  return (
    KERNELS.find((k) => k.kernelFamily === v) ||
    KERNELS.find((k) => k.kernel.startsWith(v)) ||
    null
  );
}

/** 默认内核 */
function defaultKernel() {
  return KERNELS.find((k) => k.recommended) || KERNELS[2];
}

module.exports = { KERNELS, getKernel, getKernelByVersion, defaultKernel };
