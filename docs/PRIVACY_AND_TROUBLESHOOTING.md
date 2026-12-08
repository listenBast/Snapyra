# Snapyra 隐私说明、权限清单与故障排查指南

[简体中文](./PRIVACY_AND_TROUBLESHOOTING.md) · [English](./PRIVACY_AND_TROUBLESHOOTING_EN.md) · [返回 README](../README.md)

---

## 1. 隐私承诺（100% 本地离线）

- **零数据上传**：截屏图像、滚动长图、录屏视频、悬浮贴图与 OCR 识别结果全部在本地设备完成计算并仅存于本机磁盘，**绝不上传任何第三方或开发者服务器**。
- **零遥测与追踪**：不集成任何统计 SDK、崩溃上报后台或设备指纹采集。
- **唯一联网行为**：仅在你**主动点击「设置 → 关于 → 检查更新」**时，应用才会向 GitHub 官方只读接口（`https://api.github.com/repos/listenBast/Snapyra/releases/latest`）发起一次 HTTPS 请求以比对最新版本号，并在你的系统默认浏览器中打开官方 Releases 页面；不会后台静默轮询，也不会自动下载或静默执行安装包。

---

## 2. 系统权限用途清单

| 权限项 | 适用平台 | 为什么需要 | 是否必须 |
| :--- | :--- | :--- | :--- |
| **屏幕录制** (`NSScreenCaptureUsageDescription`) | macOS | 读取屏幕画面以实现截屏、滚动长截屏、区域录屏、系统内录音频以及智能窗口边界探测 | 核心功能必需 |
| **麦克风** (`NSMicrophoneUsageDescription`) | macOS | 仅在你录屏时手动选择「麦克风」收音模式时录制人声旁白 | 可选（不选麦克风不请求） |
| **全局快捷键** | macOS / Windows | 响应 `F1` / `F3` / `⌘⇧A` / `⌘⇧R` / `⌘⇧O` 等系统级热键 | 核心功能必需 |
| **剪贴板读写** | macOS / Windows | 复制截图/视频文件/OCR 文本到剪贴板，以及按 `F3` 将剪贴板图片/文字/色值一键贴图 | 核心功能必需 |

---

## 3. 历史记录与磁盘配额清理说明

- **内部历史目录**：Snapyra 会将近期截图/录屏的副本与压缩缩略图存放在应用私有数据目录内，方便在主面板回看、搜索 OCR 文本或二次贴图：
  - macOS：`~/Library/Application Support/com.snapyra.desktop/history`
  - Windows：`%APPDATA%\com.snapyra.desktop\history`
- **配额自动清理范围**：当你开启历史容量上限时，超出配额后仅按时间从旧到新清理**上述私有 `history` 目录内的缓存副本与缩略图**。
- **绝对不碰用户文件**：你通过「保存（⌘S / Ctrl+S）」另存为的文件，以及开启「自动保存目录」后写入的图片/视频，**永远不会被配额清理删除**。

---

## 4. 常见故障排查

### <a id="mac-gatekeeper"></a>4.1 macOS 提示“无法验证开发者”或“Snapyra 已损坏，无法打开”

由于开源免费版本尚未购买付费 Apple Developer 公证证书，浏览器下载的 `.dmg` 会被 macOS 标记隔离属性（`com.apple.quarantine`）。解决方法：

1. 将 `Snapyra.app` 拖入「应用程序」文件夹；
2. 打开「终端」，执行：
   ```bash
   xattr -cr /Applications/Snapyra.app
   ```
3. 重新双击打开即可。你也可以通过 `git clone` 后自行执行 `npm install && npm run build` 本地编译验证。

### <a id="mac-gray-screen"></a>4.2 macOS 已授权屏幕录制，但截屏变灰 / 只看到桌面壁纸

这是 macOS 隐私数据库（TCC）常见现象：当应用更新覆盖了旧版二进制、而代码签名发生变化时，系统设置里虽然仍显示勾选，但实际内核拒绝向新二进制返回其他应用窗口画面（仅返回壁纸）。解决方法：

1. 打开「系统设置 → 隐私与安全性 → 屏幕录制」；
2. 选中 **Snapyra**，点击左下角 **「-」减号彻底移除**（仅开关拨动有时不够彻底），或者在终端执行：
   ```bash
   tccutil reset ScreenCapture com.snapyra.desktop
   ```
3. 完全退出并重新启动 Snapyra，触发截屏后按弹窗重新勾选授权并重启应用即可恢复正常。

### 4.3 macOS 录屏无法录制系统声音或麦克风

- **系统内录**：使用 macOS 13+ 原生 `ScreenCaptureKit`，复用「屏幕录制」权限，无需安装 BlackHole 等虚拟声卡。若内录无声，请按 [4.2](#mac-gray-screen) 重置一次「屏幕录制」权限并确保目标应用未处于独占音频模式。
- **麦克风收音**：前往「系统设置 → 隐私与安全性 → 麦克风」，确认已开启 Snapyra 权限。

### 4.4 Windows SmartScreen 弹出蓝色警告窗口

未购买昂贵的 EV 代码签名证书的开源 Windows 安装包在下载初期都会触发 SmartScreen。点击弹窗中的 **「更多信息」→「仍要运行」** 即可安装。你也可以核对 GitHub Actions 构建日志或从源码本地构建。

### 4.5 Windows 提示缺少 WebView2 运行时

Windows 11 与新版 Windows 10 已内置 Microsoft Edge WebView2。若使用精简版/LTSC 系统缺失该组件，请从微软官网下载安装：
- https://developer.microsoft.com/microsoft-edge/webview2/ （选择 **Evergreen Standalone Installer / x64**）

### 4.6 Windows 录屏格式（GIF 与 MP4）

- **零依赖开箱即用**：不安装任何额外依赖即可使用原生 Win32 区域录屏并直接输出动画 GIF。
- **启用 MP4 录屏**：如需录制 30/60 FPS 的 MP4 视频，只需安装开源 `ffmpeg`（例如 `winget install Gyan.FFmpeg`）并确保 `ffmpeg.exe` 在系统 `PATH` 中，重启 Snapyra 后即可自动识别启用（后台静默运行，无黑框弹窗）。

### 4.7 多显示器、高分屏与滚动长截屏注意事项

- 滚动长截屏依赖连续画面中的内容重叠区域进行像素匹配：如果页面存在**全屏固定半透明遮罩**或**大面积纯色空白**，建议将选区略微收窄到主要文字/卡片内容列，拼接准确率会显著提高。
- 若在特殊多屏组合（如竖屏副屏、负坐标主副屏、4K/5K 混搭缩放）中遇到选区或坐标偏移，欢迎携带「系统版本 + 显示器分辨率与缩放比例 + 复现步骤」提交 [Issue](https://github.com/listenBast/Snapyra/issues)。
