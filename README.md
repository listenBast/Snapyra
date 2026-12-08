<div align="center">

<img src="./assets/brand/snapyra-icon.svg" width="88" height="88" alt="Snapyra Logo" />

# Snapyra

**极轻、开源、100% 离线优先的跨平台截屏 · 硬件录屏 · 滚动长截屏 · 悬浮贴图 · 双通道 OCR 工具**

[简体中文](./README.md) · [English](./README_EN.md) · [隐私与权限排查](./docs/PRIVACY_AND_TROUBLESHOOTING.md) · [下载安装包](https://github.com/listenBast/Snapyra/releases)

</div>

> **品牌更名说明**：本项目原名 `SnapAura`，因与现有外部产品重名，自 `v1.2.0` 起正式更名为 **Snapyra**。旧版用户的配置与历史记录会在首次启动时自动静默迁移。

基于 **Tauri v2 + Rust + Preact + TypeScript** 构建，macOS 端采用原生 **AppKit / CoreAnimation / ScreenCaptureKit / Apple Vision** 引擎，Windows 端采用原生 **Win32 GDI / DWM / Clipboard API**（零终端黑框弹窗）。

### 操作演示

![Snapyra Workflow Demo](./docs/demo.gif)

### 界面预览（日光 / 夜览）

![Snapyra Preview](./docs/preview.png)

---

## 下载与平台支持

前往 [GitHub Releases](https://github.com/listenBast/Snapyra/releases) 下载对应架构的安装包：

| 平台 | 架构 | 安装包 | 系统要求 |
| :--- | :--- | :--- | :--- |
| **macOS** | Apple Silicon (M1 / M2 / M3 / M4) | `Snapyra-<ver>-arm64.dmg` | macOS 13.0+ |
| **macOS** | Intel (x86_64) | `Snapyra-<ver>-x64.dmg` | macOS 13.0+ |
| **Windows** | x64 (64 位) | `Snapyra_<ver>_x64-setup.exe` | Windows 10 / 11（需 WebView2，Win11 内置） |

### 安装与代码签名 / 公证说明（重要）

> [!IMPORTANT]
> **Snapyra 是免费开源项目（MIT），目前尚未购买付费 Apple Developer 公证证书及 Windows EV 代码签名证书。** 首次安装时，系统安全机制（Gatekeeper / SmartScreen）会给出常规未知开发者提示，你可以按以下步骤安全放行，或自行从源码编译验证：

- **macOS（首次打开提示“无法验证开发者”或“文件已损坏”）**
  1. 将 `Snapyra.app` 拖入「应用程序」文件夹；
  2. 在终端执行一行命令移除下载隔离属性即可正常启动：
     ```bash
     xattr -cr /Applications/Snapyra.app
     ```
  3. 若授权「屏幕录制」后截屏仍显示灰屏或仅桌面壁纸，请参阅 [权限与故障排查指南](./docs/PRIVACY_AND_TROUBLESHOOTING.md#mac-gray-screen)。
- **Windows（SmartScreen 提示“Windows 已保护你的电脑”）**
  1. 点击弹窗中的 **「更多信息」** → **「仍要运行」**；
  2. 若极少数精简版 Windows 10 提示缺少 WebView2，请安装微软官方 [Edge WebView2 Evergreen 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。

---

## 核心功能

- **截屏与智能吸附**：`F1` / `⌘⇧A`（Win：`Ctrl+Shift+A`）冻结全屏，GPU 合成零 4K 背景重绘、首帧就绪后显示无白闪，自动探测窗口边界（macOS 原生窗口树 / Windows 原生 `EnumWindows` + `DwmGetWindowAttribute` + DPI 逻辑坐标换算）、Retina 2x 导出、10x 像素放大镜与 `HEX / RGB / HSL` 取色（`C` 复制、`Shift` 切换）。
- **矢量标注**：选择二次编辑、矩形、椭圆、锥形箭头、直线、画笔、荧光笔、马赛克 / 高斯模糊、聚光灯高亮、递增序号、极简无框文字标注（滚轮调字号），自动记住上次样式偏好，完整撤销 / 重做；工具栏动态测量宽高并始终紧贴视口内不越界。
- **滚动长截屏**：框选滚动区域点击「长截屏」，向下滚动即可自动计算重叠位移并避开固定顶栏 / 底栏，无接缝拼接成长图，一键复制或贴图；macOS 全程采用原生边框与悬浮控制条（零 WebView），Windows 采用内存级 Win32 GDI 直采。
- **截屏 / 录屏一体化**：框选后按 `Tab` 直切录屏，或 `⌘⇧R`（Win：`Ctrl+Shift+R`）一键开始 / 停止。
  - **macOS**：原生 `ScreenCaptureKit + VideoToolbox` 硬件编码（`15/30/60 FPS`、静音 / 系统内录 / 麦克风、暂停 / 继续、倒计时、MP4 & GIF）+ 纯原生 AppKit/CoreAnimation 边框与控制栏（录屏全程零 WebView）。
  - **Windows**：内置零依赖原生 Win32 区域 GIF 录制；若系统 `PATH` 中已安装 `ffmpeg`，自动启用 MP4 硬件友好编码（全程静默无黑框）。
- **悬浮贴图**：`F3` / `⌘⇧P`（Win：`Ctrl+Shift+P`）置顶图片、文字便签或剪贴板色卡（macOS & Windows 均支持原生剪贴板图片/文本/文件），零 Base64 协议流式加载，支持滚轮缩放、透明度调节、双击缩略图、贴图内二次标注 (`E`)、直接识字 (`O`)、旋转翻转与鼠标穿透 (`X`)。
- **双通道离线 OCR & 二维码识别**：`⌘⇧O`（Win：`Ctrl+Shift+O`）随时识字，macOS 基于 `Apple Vision` 自适应分片 + 暗色低对比度补全识别并自动解析二维码 / 条形码；Windows 使用系统内置 `Windows.Media.Ocr`。
- **轻量常驻体验**：日光 / 夜览 / 跟随系统实时热切换，自定义关闭窗口行为（最小化到托盘 / 直接退出），开机静默启动与仅菜单栏运行模式，轻量分页历史记录与全文检索。

---

## 竞品功能对比

客观对比常见桌面截图工具，方便按需选择（数据基于公开版本特性）：

| 特性 | **Snapyra** | **Snipaste** | **Shottr** |
| :--- | :---: | :---: | :---: |
| 开源协议 | **MIT 完全开源** | 闭源（基础免费 / 专业版付费） | 闭源（免费 / 专业版付费） |
| 平台支持 | **macOS (Apple Silicon & Intel) + Windows** | macOS + Windows | 仅 macOS |
| 截屏 / 窗口吸附 / 取色 | ✅ | ✅ | ✅ |
| 矢量标注 / 二次编辑 | ✅ | ✅ | ✅ |
| 滚动长截屏 | ✅ 免费内置 | 需 Pro | ✅ |
| 区域录屏（MP4 / GIF） | ✅ 原生硬件编码 | ❌ | ❌ |
| 悬浮贴图（穿透 / 缩放 / 标注） | ✅ | ✅ | ✅ |
| 离线 OCR & 二维码识别 | ✅ 双平台离线内置 | 需 Pro | ✅ |
| 数据隐私 | **100% 本地离线，零统计上报** | 本地运行 | 本地运行 |

---

## 实测体积与性能口径

为了避免口号式宣传，以下数据均附测试环境与可复现测量方式（实际值会随屏幕分辨率 1080p/4K/5K、是否打开贴图与系统版本有所浮动）：

| 指标 | macOS (Apple Silicon) | Windows 11 (x64) | 说明 |
| :--- | :--- | :--- | :--- |
| 安装包体积 | ~3 MB (`.dmg`) | ~1.8 MB (`.exe`) | 以当前 Release 页实际文件大小为准 |
| 纯待机常驻内存 | ~31 – 38 MB（Physical Footprint） | ~12 – 22 MB（Working Set） | 关闭主面板空闲 20s 后，macOS 自动回收 WebKit GPU / 网络辅助进程 |
| 录屏 / 长截屏悬浮层 | 纯原生 `AppKit + CoreAnimation` | 轻量 WebView2 + 原生 Win32 GDI | macOS 录屏与长截屏全程不拉起 WebView |
| 前端入口 JS 体积 | ~44 KB（gzip ~15 KB） | 同左 | Preact 运行时 + 路由按需懒加载 |

<details>
<summary>点击查看本机复现测量命令</summary>

- **macOS**：关闭主面板等待约 25 秒（待 WebKit 空闲回收完成），在终端执行：
  ```bash
  # 查看 Snapyra 主进程及其 WebKit 辅助进程的物理内存占用（Activity Monitor 同口径）
  pgrep -fl "snapyra|WebKit"
  footprint -p $(pgrep -x snapyra)
  ```
- **Windows**：关闭主面板至系统托盘等待约 5 秒，在任务管理器「详细信息」中查看 `snapyra.exe` 及其子进程的工作集内存。

</details>

---

## 隐私、权限与安全说明

详细文档请参阅 **[隐私政策、权限清单与故障排查指南](./docs/PRIVACY_AND_TROUBLESHOOTING.md)**，核心承诺如下：

1. **100% 本地离线，零上传**：所有截图、录屏、贴图与 OCR 识字均在本机完成，**不收集任何遥测数据，不向任何服务器上传图片或识别文本**。
2. **更新检查机制**：仅在你手动点击「设置 → 检查更新」时，向 GitHub 官方公开 API（`https://api.github.com/repos/listenBast/Snapyra/releases/latest`）发起一次只读版本号查询，并在默认浏览器中打开官方 Releases 页面；**不会后台自动轮询，也不会静默下载或执行任何文件**。
3. **历史记录磁盘配额自动清理**：仅清理 Snapyra 私有应用数据目录下的内部历史缓存与缩略图（macOS：`~/Library/Application Support/com.snapyra.desktop/history`；Windows：`%APPDATA%\com.snapyra.desktop\history`），**绝对不会删除你手动「另存为」或「自动保存目录」里的任何文件**。

---

## 常见问题（FAQ）

<details>
<summary><b>Q1：macOS 截屏只看到桌面壁纸或灰屏怎么办？</b></summary>

这是因为覆盖安装新版后，macOS 的隐私授权缓存（TCC）仍绑定在旧签名上。前往「系统设置 → 隐私与安全性 → 屏幕录制」，先**取消勾选** Snapyra 再重新勾选并重启应用；或执行 `tccutil reset ScreenCapture com.snapyra.desktop` 后重新授权。详见 [排查文档](./docs/PRIVACY_AND_TROUBLESHOOTING.md)。

</details>

<details>
<summary><b>Q2：Windows 录屏一定要装 ffmpeg 吗？</b></summary>

不需要。Snapyra Windows 版内置零依赖原生 Win32 区域录屏（直接输出 GIF）。如果你需要高帧率 MP4 录屏或视频转 GIF，只需将 `ffmpeg.exe` 放入系统 `PATH`，Snapyra 会自动静默调用（无终端黑框）。

</details>

<details>
<summary><b>Q3：从旧版 SnapAura 升级到 Snapyra 会丢失历史记录和设置吗？</b></summary>

不会。首次启动 Snapyra 时会自动检测旧版 `com.snapaura.desktop` 数据目录，静默迁移你的设置、历史记录与缩略图（原旧目录保持不动，可自行清理）。

</details>

<details>
<summary><b>Q4：多显示器 / 异构 DPI（如笔记本 150% + 外接 4K 100%）支持情况？</b></summary>

已在代码中针对多屏逻辑/物理坐标与 Windows 异构 DPI 做了独立适配。如果你在特殊多屏排列（如竖屏副屏、负坐标副屏、4K/5K 混搭）下遇到偏移或长截屏拼接异常，欢迎附系统版本与显示器布局提交 [Issue](https://github.com/listenBast/Snapyra/issues)。

</details>

---

## 从源码构建

```bash
# 安装依赖（需 Node.js 22+ 与 Rust stable；macOS 需 Xcode Command Line Tools）
npm install

# 开发模式
npm run dev

# 类型检查与核心单元测试
npm run typecheck && npm test
cargo test --manifest-path src-tauri/Cargo.toml

# 打包发布（macOS 输出到 release-tauri/，Windows 输出到 src-tauri/target/release/bundle/nsis/）
npm run build
```

> 仓库内置 [`.github/workflows/release.yml`](./.github/workflows/release.yml)，推送 `v*` 标签后 GitHub Actions 会自动并行构建 **macOS Apple Silicon (`.dmg`)、macOS Intel (`.dmg`) 与 Windows x64 (`.exe`)** 三个安装包并发布至 Release。

## License

[MIT](./LICENSE) © [listenBast](https://github.com/listenBast)
