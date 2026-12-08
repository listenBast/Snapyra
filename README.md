# SnapAura

轻量级跨平台截屏、硬件录屏、悬浮贴图与离线 OCR 工具。

基于 **Tauri v2 + React + TypeScript + 原生 Swift 引擎** 构建（macOS 安装包仅 **4.1 MB**，菜单栏纯待机约 **25 ~ 42 MB** 内存），同时在仓库中保留了完整的 Electron 版本方便对比或独立打包。

## 主要功能

- **截屏与智能吸附**：`F1` / `⌘⇧A`（Win：`Ctrl+Shift+A`）全屏冻结截屏，自动探测窗口边界、Retina 2x 导出、10x 像素放大镜与 `HEX / RGB / HSL` 取色（`C` 复制、`Shift` 切换）。
- **矢量标注**：选择二次编辑、矩形、椭圆、锥形箭头、直线、画笔、荧光笔、马赛克/模糊、聚光灯高亮、递增序号、极简无框文字标注，完整撤销/重做。
- **截屏 / 录屏一体化**：框选后按 `Tab` 直切录屏，或 `⌘⇧R` 一键开始/停止。macOS 采用原生 `ScreenCaptureKit + VideoToolbox` 硬件编码，支持 `15/30/60 FPS`、静音/系统声音/麦克风、暂停/继续、3 秒倒计时、直出 `MP4` 与原生 `GIF`，录完弹窗支持一键复制文件。
- **悬浮贴图**：`F3` / `⌘⇧P` 置顶图片、文字便签或剪贴板色卡，支持滚轮缩放、调节透明度、双击缩略图、贴图内二次标注 (`E`)、直接识字 (`O`)、旋转翻转与鼠标穿透 (`X`)。
- **双通道离线 OCR & 二维码识别**：`⌘⇧O` 随时识字，macOS 基于 `Apple Vision` 实现自适应分片 + 暗色低对比度补全识别，自动解析二维码/条形码并支持去换行复制；Windows 使用内置 `Windows.Media.Ocr`。
- **外观与常驻体验**：支持日光 / 夜览 / 跟随系统三种外观，开机静默启动与仅菜单栏运行模式，内置截图与录屏历史记录及 OCR 全文检索。

## 开发与打包

### Tauri v2 轻量版（推荐）

```bash
npm install

# 开发模式
npm run tauri:dev

# 打包发布（macOS 输出到 release-tauri/）
npm run tauri:build
```

### Electron 保留版

```bash
# 开发模式
npm run dev

# 打包 macOS / Windows
npm run dist:mac:local
npm run dist:win
```

> 仓库内置 `.github/workflows/release-tauri.yml` 与 `.github/workflows/release.yml`，推送 `v*` 标签或手动触发 workflow 即可自动构建 macOS 与 Windows 安装包。

## License

[MIT](./LICENSE) © [listenBast](https://github.com/listenBast)
