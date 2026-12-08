# SnapAura

轻量级跨平台截屏、硬件录屏、滚动长截屏、悬浮贴图与离线 OCR 工具。

基于 **Tauri v2 + Rust + React + TypeScript + macOS 原生 Swift 引擎** 构建，macOS 安装包仅 **4.1 MB**，菜单栏纯待机约 **25 ~ 42 MB** 内存。

![SnapAura Preview](./docs/preview.png)

## 主要功能

- **截屏与智能吸附**：`F1` / `⌘⇧A`（Win：`Ctrl+Shift+A`）全屏冻结截屏，零 Base64 直出流式渲染，自动探测窗口边界、Retina 2x 导出、10x 像素放大镜与 `HEX / RGB / HSL` 取色（`C` 复制、`Shift` 切换）。
- **矢量标注**：选择二次编辑、矩形、椭圆、锥形箭头、直线、画笔、荧光笔、马赛克/模糊、聚光灯高亮、递增序号、极简无框文字标注（支持滚轮调字号），自动记住上次颜色/粗细/字号偏好，完整撤销/重做。
- **滚动长截屏**：框选滚动区域点击「长截屏」，向下滚动即可自动识别重叠像素并避开固定顶栏/底栏，无接缝拼接成长图，一键复制或贴图。
- **截屏 / 录屏一体化**：框选后按 `Tab` 直切录屏，或 `⌘⇧R` 一键开始/停止。macOS 采用原生 `ScreenCaptureKit + VideoToolbox` 硬件编码（支持 `15/30/60 FPS`、静音/系统内录/麦克风、暂停/继续、倒计时、MP4 & GIF）；Windows 同步支持原生区域录屏与 GIF 导出。
- **悬浮贴图**：`F3` / `⌘⇧P` 置顶图片、文字便签或剪贴板色卡（macOS & Windows 均支持剪贴板图片与文字），支持滚轮缩放、调节透明度、双击缩略图、贴图内二次标注 (`E`)、直接识字 (`O`)、旋转翻转与鼠标穿透 (`X`)。
- **双通道离线 OCR & 二维码识别**：`⌘⇧O` 随时识字，macOS 基于 `Apple Vision` 自适应分片 + 暗色低对比度补全识别，自动解析二维码/条形码并支持去换行复制；Windows 使用内置 `Windows.Media.Ocr`。
- **外观与常驻体验**：支持日光 / 夜览 / 跟随系统（实时热切换），开机静默启动与仅菜单栏运行模式，内置轻量缩略图历史记录、磁盘配额自动清理、OCR 全文检索及手动检查更新。

## 下载安装

前往 [GitHub Releases](https://github.com/listenBast/SnapAura/releases) 下载对应平台安装包（支持 macOS 13+ Apple Silicon 与 Windows 10/11 x64）。

## 开发与打包

```bash
# 安装依赖
npm install

# 开发模式
npm run dev

# 打包发布（macOS 输出到 release-tauri/）
npm run build
```

> 仓库内置 `.github/workflows/release.yml`，推送 `v*` 标签后 GitHub Actions 会自动构建并将 macOS `.dmg` 与 Windows `.exe` 安装包一并发布到对应 Release。

## License

[MIT](./LICENSE) © [listenBast](https://github.com/listenBast)
