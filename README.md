# FCT AndroidFarm

**Windows 上的安卓虚拟机农场** —— 多实例并行 · 内核版本切换 · ROM 导入。

GPL-3.0-or-later 开源（工具与内核模块双许可 MIT / GPL-2.0-or-later，
图标 CC BY 4.0，详见 [NOTICE](NOTICE)）· 由 [FCT 开源镜像站](https://kaiyuan.fct.cc.cd) 提供运行时清单分发。

---

## 为什么做这个

apkstart 的思路是「所有应用塞进一个 Android，每个应用一个窗口」，AndVM 只能跑在手机上。

本项目要做的是另一件事：**每个实例是一台独立的 Android 设备**，各有自己的 adb serial、端口、数据分区，可以像管理真机一样管理它们。

| | AndVM | apkstart | **FCT AndroidFarm** |
|---|---|---|---|
| 平台 | Android | Windows | **Windows** |
| 架构 | 容器（借宿主内核） | 模拟器（单 AVD） | **模拟器（多 AVD）** |
| 多开 | 不支持 | 单 AVD 多窗口 | **每实例独立设备** |
| 切内核 | 切兼容层 | 不支持 | **切 system image** |
| ROM 导入 | 专有格式 | 不支持 | **zip/img 解析** |
| 运行时来源 | 应用内 | Google 直连 | **自建站清单 + 官方 CDN** |

---

## 内核版本对照

Windows 上没有宿主内核可借，「切换内核版本」的真实含义是**切换 Android 系统镜像** —— 系统镜像自带对应版本的 Linux 内核。

| 内核版本 | Android | API | system-image |
|---|---|---|---|
| 6.6.x | Android 16 | 36 | `android-36;google_apis_playstore;x86_64` |
| 6.1.x | Android 15 | 35 | `android-35;google_apis_playstore;x86_64` |
| **5.15.x** | **Android 14** | **34** | `android-34-ext12;google_apis_playstore;x86_64` ★ |
| 5.10.x | Android 13 | 33 | `android-33;google_apis_playstore;x86_64` |
| 5.10.x | Android 12 | 31 | `android-31;google_apis_playstore;x86_64` |
| 5.4.0 | Android 11 | 30 | `android-30;google_apis_playstore;x86_64` |
| 4.19.x | Android 10 | 29 | `android-29;google_apis_playstore;x86_64` |
| 4.14.x | Android 9 | 28 | `android-28;google_apis_playstore;x86_64` |

> 推荐版本 Android 14 的官方包 ID 是 `android-34-ext12`，不是 `android-34`。
> 目录名必须与包 ID 完全一致，否则 avdmanager 会报 `inconsistent location`。

> `5.11` 没有独立的 Google 模拟器镜像，与 `5.10` 共用。

---

## 快速开始

从 [Releases](../../releases) 或 [FCT 开源镜像站](https://kaiyuan.fct.cc.cd/androidfarm/) 下载安装包。

**不需要预先装 Node.js、Android SDK。** 应用会引导你部署运行时。

### 部署运行时

首次打开时，顶部会出现「运行时部署」面板，点 **一键部署**。

它从 [kaiyuan.fct.cc.cd](https://kaiyuan.fct.cc.cd/androidfarm/manifest.json) 拉取清单，依次下载：

| 组件 | 大小 | 说明 |
|---|---|---|
| Android 平台工具 | ~7.8 MB | adb |
| Android 模拟器引擎 | ~432 MB | emulator.exe |
| Android 14 系统镜像 | ~1.47 GB | API 34 Play Store 版 |

下载支持断点续传；每个文件下完自动校验 SHA256。自建站不可达时自动回退 Google 官方源。

### 建实例

点右上角「新建实例」，选内核版本（= Android 版本）、内存、核数、磁盘。

```
内存    2048 MB
CPU     2 核
数据盘  4 GB
端口    自动分配（5554、5556、5558…）
```

---

## 实例隔离

| 维度 | 隔离方式 |
|---|---|
| 端口 | 5554 / 5556 / 5558 … 每实例占两个连号 |
| adb serial | `emulator-5554`、`emulator-5556` … |
| AVD 名 | `fctfarm_vm1`、`fctfarm_vm2` … |
| AVD 目录 | `%APPDATA%\fct-android-farm\instances\vm1\` |
| /data | 每实例独立 userdata 镜像 |
| 内核 | 每实例可绑不同 Android 版本 |

---

## 关于 ROM 导入

支持 `.zip`（内含 `*.img`）与裸 `.img`。

导入时解析包结构并判断**是否可启动**：

```
✓ 可启动   ：同时含 boot.img（内核+ramdisk）与 system.img
✗ 不可启动 ：只有 system.img —— GSI 的典型形态，
             它不含内核与 init，模拟器无法直接引导
```

这是 GSI 的设计使然：它面向真机刷写，依赖真机自带的 boot 分区。

---

## 硬件加速

模拟器没有硬件加速会非常慢。两种方案二选一：

**AEHD**（推荐）—— Android Studio 自带，或 SDK 安装 `extras;google;Android_Emulator_Hypervisor_Driver`。

**WHPX** —— Windows 自带，家庭版可用。管理员 PowerShell 执行：

```powershell
Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All
```

重启后生效。

---

## 从源码构建

需要 Node.js 18+。

```bash
npm install
npm start          # 开发
npm run pack       # 便携版
npm run pack:msi   # MSI（需在 Windows 上构建）
```

> 跨平台说明：MSI 与 NSIS 安装包依赖 Windows 侧工具链（wine 或原生），
> 建议在 Windows 上打安装包；便携版可在 Linux 上构建。

### 环境变量

| 变量 | 用途 |
|---|---|
| `FCT_ANDROID_SDK` | 指定已有 SDK 目录，跳过部署 |
| `FCT_RUNTIME_MIRROR` | 覆盖运行时镜像源 |

---

## 目录结构

```
fct-android-farm/
├── src/
│   ├── main.js       主进程：IPC、窗口、生命周期
│   ├── preload.js    contextBridge 暴露 API
│   ├── kernels.js    内核版本 ↔ system-image 映射
│   ├── instances.js  实例池：端口分配、AVD 命名、目录隔离
│   ├── engine.js     引擎：avdmanager / emulator / adb
│   ├── rom.js        ROM 解析：zip 中央目录、文件系统魔数
│   ├── cdn.js        运行时下载：续传、SHA256 校验、多源回退
│   └── ui/
│       ├── index.html
│       └── app.js
└── manifest.example.json   运行时清单示例
```

---

## 状态

`0.0.1-d` — 早期版本，核心链路已通：

- [x] 多实例池与端口隔离
- [x] 内核版本 ↔ system-image 映射
- [x] 自建 CDN 运行时部署（续传 + 校验 + 回退）
- [x] ROM 包结构解析与可启动性判断
- [x] 实例启动 / 停止 / 删除
- [x] 修复 Windows 下 `.bat` 执行报 `spawn EINVAL`（CVE-2024-27980）
- [x] 系统镜像目录名自动纠正（`inconsistent location`）
- [ ] 实例窗口独立化
- [ ] ROM 分区写入 AVD
- [ ] 快照管理
- [ ] APK 拖拽安装
- [ ] 批量启动 / 全停

---

## 链接

- 镜像站：https://kaiyuan.fct.cc.cd/androidfarm/
- 清单：https://kaiyuan.fct.cc.cd/androidfarm/manifest.json

---

## 许可

本项目采用分层许可：

- **主体程序**：GPL-3.0-or-later —— 见 [LICENSE-GPL-3.0](LICENSE-GPL-3.0)
- **工具与内核模块**（`src/engine.js`、`src/kernels.js`）：MIT OR GPL-2.0-or-later 双许可 —— 见 [LICENSE-MIT](LICENSE-MIT) 与 [LICENSE-GPL-2.0](LICENSE-GPL-2.0)
- **图标与美术资源**（`build/`、`assets/`）：CC BY 4.0 —— 见 [LICENSE-CC-BY-4.0](LICENSE-CC-BY-4.0)

完整划分依据见 [NOTICE](NOTICE)。
