<div align="center">

# DiskPure

**安全、轻量、100% 透明的 Windows 磁盘清理与存储治理工具**

基于 **Rust + Tauri v2 + React + Tailwind CSS** 构建 · 单文件绿色便携（约 4.3 MB）· 零内核驱动 · 全程可撤销可审计

[![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0F766E?style=flat-square)](https://github.com/zwb2944621193-gif/DiskPure/releases)
[![Release](https://img.shields.io/badge/Version-v1.2.0-0369A1?style=flat-square)](https://github.com/zwb2944621193-gif/DiskPure/releases)
[![Tech](https://img.shields.io/badge/Built%20With-Rust%20%2B%20Tauri%20v2-1E293B?style=flat-square)](#从源码构建)
[![License](https://img.shields.io/badge/License-MIT-15803D?style=flat-square)](./LICENSE)

</div>

---

## 为什么做 DiskPure？

市面上不少商业磁盘清理工具存在后台驻留、弹窗广告、私自释放未签名内核驱动、规则黑盒不透明等问题。**DiskPure** 专为重度 Windows 用户、AI 开发者和游戏玩家打造：

- **零内核驱动、零捆绑 EXE**：全部基于 Windows 官方 API（`FindFirstFileExW`、Restart Manager、NTFS Junction、NTFS WOF `compact.exe`、原生 DISM、`MoveFileExW`）。
- **硬编码安全红线**：强制拦截 `System32`、`WinSxS`、`OneDrive` 同步盘、WSL rootfs、`pagefile.sys` 与系统关键进程，且绝不穿透符号链接防止跨盘误删。
- **可反悔机制**：支持 **Windows 回收站**、**DiskPure 安全隔离区（Quarantine）一键原位还原**、**目录搬家与散落收纳一键回滚**，以及**删除注册表前自动导出 `.reg` 备份**。
- **单文件绿色分享**：编译产物为单个约 4.3 MB 的独立 `.exe`，无需安装、不写开机自启，直接发给朋友双击即可使用。

---

## 核心功能模块

| 模块 | 核心能力 |
| :--- | :--- |
| **1. 全量垃圾清理 + 历史应用残留检查** | 内置 37 条透明 JSON 规则，覆盖 Windows 系统缓存/日志/WER/原生 DISM WinSxS、主流浏览器缓存（严禁触碰 Cookie/密码/书签）、微信/QQ/飞书/钉钉/WPS 缓存（不动聊天记录）、开发者缓存及显卡影音缓存；支持导入自定义 JSON 规则；内置**历史已卸载应用残留检查**（交叉比对已安装清单、快捷方式与活跃度，揪出 AppData / Program Files 孤儿目录）。 |
| **2. AI 项目智能归类与清理** | 专为 C 盘塞满 AI 项目与工作区的开发者打造：自动将同一项目的源码、备份、worktree、前端/后端目录归类成项目组，展示**创建时间**并解析**主要内容**；支持只读比对 T3 Code / Antigravity / Claude Code 会话索引，自动揪出**「对应会话已删除的项目/Worktree/脑图缓存」**及**「中途被淘汰的旧版与临时文件」**并主动询问用户确认清理；支持「仅清依赖缓存（保源码）」、安全隔离、无损搬家与无损压缩。 |
| **3. 散落软件归整治理** | 解决软件未单独建文件夹、散落在 `D:\` / `E:\` 等盘符根目录的顽疾：通过 Win32 PE 版本签名、安装时间聚簇、注册表与桌面/开始菜单 `.lnk` 快捷方式反查，把散落文件与运行库碎片自动按软件聚类，支持**一键收纳至独立文件夹 + 自动修复快捷方式 + 随时一键还原原位**，也可直接调用官方卸载。 |
| **4. 游戏空间标注与精彩时刻专清** | 自动解析跨盘 **Steam**（`libraryfolders.vdf` / `appmanifest_*.acf`）与 **WeGame**（`WeGameApps\rail_apps` / `rail_game_identify.json`），中英文实名标注具体游戏名、多盘重复安装提醒、创意工坊/着色器/`_CommonRedist` 冗余运行库清理；重点扫描**无畏契约（无畏时刻 / ACLOS 高光缓存 / val_helper 截图）**、三角洲行动录制、NVIDIA ShadowPlay、AMD ReLive、Xbox Game Bar、Razer Cortex、Steam 录制，支持预览与勾选批量删除。 |
| **5. 高级瘦身工具箱** | ① **NTFS 无损透明压缩**（`XPRESS4K/8K/16K/LZX`）：不删文件、游戏与软件照常运行直接省出 20%–55% 空间，支持一键还原解压；<br>② **精确重复大文件去重**：按体积 → 首尾 8KB → 全文件 SHA-256 三阶段 100% 字节级精确校验，强制每组保留至少 1 份原件；<br>③ **WSL2 / Docker 虚拟磁盘（`ext4.vhdx`）无损压实瘦身**。 |
| **6. 极速空间分析** | Win32 `FindFirstFileExW (LARGE_FETCH)` + Rust 多核并行引擎，自动跳过 NTFS 重解析点防重复计数，提供交互式 Treemap 矩形树图、Top 100 大文件、扩展名占比及 Steam/WeGame 游戏名徽章标注。 |
| **7. 无损目录搬家** | 6 步事务化搬家（安全预检 → 完整复制 → 文件数与字节校验 → 原目录原子备份 → 创建 NTFS Junction → 可读性校验），失败自动回滚，支持随时清理备份或一键反向迁回。 |
| **8. 安全占用解除** | 零驱动调用 Windows 官方 Restart Manager API 精准定位锁文件进程，屏蔽系统关键进程防误杀，并支持 `MoveFileExW (MOVEFILE_DELAY_UNTIL_REBOOT)` 下次重启安全移除。 |
| **9. 软件卸载与残留清理** | 覆盖 Win32 (x64/x86)、用户级安装及可卸载 Microsoft Store (UWP) 应用，支持批量依次卸载、僵尸卸载项清理与关联残留扫描（删除注册表前自动导出 `.reg` 备份）。 |
| **10. 安全隔离区与审计日志** | 隔离区暂存项支持一键还原原位或彻底销毁；每次清理、压缩、迁移、收纳、解占操作均持久化写入本地 `audit_log.jsonl`，100% 透明可审计。 |

---

## 快速使用（绿色便携版）

1. 前往 [Releases](https://github.com/zwb2944621193-gif/DiskPure/releases) 下载最新 **`DiskPure-v1.2.0-Portable.exe`**。
2. 无需安装，双击即可运行（需 Windows 10 / 11 64 位，系统已内置 WebView2 运行时）。
3. **权限提示**：
   - 日常垃圾清理、AI 项目清理、空间分析、散落归整、游戏录制清理、无损压缩均可在**普通用户权限**下直接使用；
   - 如需执行原生 DISM WinSxS 清理、登记下次重启删除、清理 HKLM 僵尸卸载项或压实 WSL2/Docker `.vhdx`，右键 EXE 选择**「以管理员身份运行」**即可。

> **关于 Windows SmartScreen 提示**：由于开源个人软件未购买商业 EV 代码签名证书，首次运行便携版 EXE 时 Windows Defender SmartScreen 可能会提示“未知发布者”。点击「更多信息」→「仍要运行」即可，也可直接拉取本仓库源码自行编译验证。

---

## 本地数据存放位置

DiskPure 不会向系统随意写入隐蔽文件，所有本地运行数据仅存放在当前用户目录：

- `%LOCALAPPDATA%\DiskPure\audit_log.jsonl` — 审计日志
- `%LOCALAPPDATA%\DiskPure\Quarantine\` — 可还原安全隔离区
- `%LOCALAPPDATA%\DiskPure\reg_backups\` — 注册表清理前的自动 `.reg` 备份
- `%LOCALAPPDATA%\DiskPure\migrations.json` / `scatter_records.json` — 无损搬家与散落收纳回滚清单
- `%LOCALAPPDATA%\DiskPure\rules_custom.json` — 用户导入的自定义 JSON 清理规则

---

## 从源码构建

### 环境要求
- Windows 10 / 11 (x64)
- [Node.js](https://nodejs.org/) >= 18
- [Rust Toolchain](https://rustup.rs/) (MSVC target)

### 开发、测试与构建命令

```powershell
# 安装前端依赖
npm install

# 开发模式启动
npm run tauri dev

# 运行 Rust 单元测试
cd src-tauri && cargo test

# 构建单文件便携版 Release EXE（输出至 src-tauri/target/release/diskpure.exe）
npm run tauri build -- --no-bundle
```

---

## 开源致谢与设计灵感

DiskPure 的部分安全机制与存储优化理念参考了多个优秀开源项目的工程实践（如 NTFS WOF 无损压缩、三阶段精确哈希去重、孤儿应用交叉比对、注册表清理前备份与隔离区机制、前置路径检测规则扩展等），并全部以 Rust + Windows 原生 API 重新安全实现。

## License

本项目基于 [MIT License](./LICENSE) 开源。
