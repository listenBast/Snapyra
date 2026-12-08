use base64::Engine;
use image::ImageFormat;
use serde::Deserialize;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

use crate::types::{BarcodeItem, DetectedWindow, OcrBlockWire, OcrResult, Rect};

pub fn resolve_helper_path(app: &AppHandle) -> Option<PathBuf> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        return None;
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(res_dir) = app.path().resource_dir() {
            let p1 = res_dir.join("bin").join("snapaura-helper");
            if p1.exists() {
                return Some(p1);
            }
            let p2 = res_dir.join("snapaura-helper");
            if p2.exists() {
                return Some(p2);
            }
        }
        // Dev mode fallback relative to workspace
        if let Ok(cwd) = std::env::current_dir() {
            let dev1 = cwd.join("resources").join("bin").join("snapaura-helper");
            if dev1.exists() {
                return Some(dev1);
            }
            let dev2 = cwd.join("..").join("resources").join("bin").join("snapaura-helper");
            if dev2.exists() {
                return Some(dev2);
            }
        }
        None
    }
}

pub fn data_url_to_bytes(data_url: &str) -> Result<Vec<u8>, String> {
    let b64 = match data_url.find(',') {
        Some(idx) => &data_url[idx + 1..],
        None => data_url,
    };
    base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("Invalid base64 image: {e}"))
}

pub fn bytes_to_data_url(bytes: &[u8], mime: &str) -> String {
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    format!("data:{mime};base64,{b64}")
}

pub fn generate_id(prefix: &str) -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let r: u32 = rand::random();
    format!("{prefix}_{ms:x}_{r:08x}")
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn make_thumbnail_data_url(png_bytes: &[u8], max_width: u32) -> (String, u32, u32) {
    if let Ok(img) = image::load_from_memory(png_bytes) {
        let w = img.width();
        let h = img.height();
        let thumb = if w > max_width {
            let new_h = ((h as f64) * (max_width as f64 / w as f64)).round().max(1.0) as u32;
            img.resize(max_width, new_h, image::imageops::FilterType::Triangle)
        } else {
            img
        };
        let mut out = Cursor::new(Vec::new());
        if thumb.to_rgb8().write_to(&mut out, ImageFormat::Jpeg).is_ok() {
            return (bytes_to_data_url(&out.into_inner(), "image/jpeg"), w, h);
        }
        return (bytes_to_data_url(png_bytes, "image/png"), w, h);
    }
    (bytes_to_data_url(png_bytes, "image/png"), 0, 0)
}

pub fn capture_display_to_file(
    bounds: &Rect,
    scale_factor: f64,
    all_displays_count: usize,
) -> Result<(String, PathBuf, u32, u32), String> {
    let filename = format!("{}.png", generate_id("cap"));
    let tmp = std::env::temp_dir().join(&filename);

    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("/usr/sbin/screencapture");
        cmd.arg("-x").arg("-t").arg("png");
        if all_displays_count > 1 {
            cmd.arg("-R").arg(format!(
                "{},{},{},{}",
                bounds.x.round() as i64,
                bounds.y.round() as i64,
                bounds.width.round() as i64,
                bounds.height.round() as i64
            ));
        }
        cmd.arg(&tmp);
        let status = cmd.status().map_err(|e| format!("screencapture failed: {e}"))?;
        if !status.success() || !tmp.exists() {
            let _ = fs::remove_file(&tmp);
            return Err("无法截取屏幕，请确认已开启「屏幕录制」权限".into());
        }
        let (w, h) = image::image_dimensions(&tmp).unwrap_or((
            (bounds.width * scale_factor).round() as u32,
            (bounds.height * scale_factor).round() as u32,
        ));
        Ok((filename, tmp, w, h))
    }

    #[cfg(target_os = "windows")]
    {
        let _ = all_displays_count;
        let x = (bounds.x * scale_factor).round() as i64;
        let y = (bounds.y * scale_factor).round() as i64;
        let w = (bounds.width * scale_factor).round().max(1.0) as u32;
        let h = (bounds.height * scale_factor).round().max(1.0) as u32;
        let out_str = tmp.to_string_lossy().replace('\'', "''");
        let ps = format!(
            "Add-Type -AssemblyName System.Drawing; $bmp = New-Object System.Drawing.Bitmap({w}, {h}); $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen({x}, {y}, 0, 0, $bmp.Size); $bmp.Save('{out_str}', [System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose()"
        );
        let status = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .status()
            .map_err(|e| format!("Windows screen capture failed: {e}"))?;
        if !status.success() || !tmp.exists() {
            let _ = fs::remove_file(&tmp);
            return Err("Windows screen capture failed".into());
        }
        Ok((filename, tmp, w, h))
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (bounds, scale_factor, all_displays_count, tmp, filename);
        Err("Screen capture unsupported on this platform".into())
    }
}

pub fn capture_region_to_file(
    bounds: &Rect,
    scale_factor: f64,
) -> Result<PathBuf, String> {
    let tmp = std::env::temp_dir().join(format!("{}.png", generate_id("sreg")));
    #[cfg(target_os = "macos")]
    {
        let _ = scale_factor;
        let status = Command::new("/usr/sbin/screencapture")
            .args([
                "-x",
                "-t",
                "png",
                "-R",
                &format!(
                    "{},{},{},{}",
                    bounds.x.round() as i64,
                    bounds.y.round() as i64,
                    bounds.width.round().max(16.0) as i64,
                    bounds.height.round().max(16.0) as i64
                ),
            ])
            .arg(&tmp)
            .status()
            .map_err(|e| format!("screencapture region failed: {e}"))?;
        if !status.success() || !tmp.exists() {
            let _ = fs::remove_file(&tmp);
            return Err("区域抓屏失败".into());
        }
        Ok(tmp)
    }
    #[cfg(target_os = "windows")]
    {
        let x = (bounds.x * scale_factor).round() as i64;
        let y = (bounds.y * scale_factor).round() as i64;
        let w = (bounds.width * scale_factor).round().max(16.0) as u32;
        let h = (bounds.height * scale_factor).round().max(16.0) as u32;
        let out_str = tmp.to_string_lossy().replace('\'', "''");
        let ps = format!(
            "Add-Type -AssemblyName System.Drawing; $bmp = New-Object System.Drawing.Bitmap({w}, {h}); $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen({x}, {y}, 0, 0, $bmp.Size); $bmp.Save('{out_str}', [System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose()"
        );
        let status = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .status()
            .map_err(|e| format!("Windows region capture failed: {e}"))?;
        if !status.success() || !tmp.exists() {
            let _ = fs::remove_file(&tmp);
            return Err("区域抓屏失败".into());
        }
        Ok(tmp)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (bounds, scale_factor, tmp);
        Err("Unsupported platform".into())
    }
}

pub fn list_windows(app: &AppHandle, exclude_pid: u32) -> Vec<DetectedWindow> {
    #[cfg(target_os = "macos")]
    {
        #[derive(Deserialize)]
        struct Resp {
            windows: Vec<DetectedWindow>,
        }
        let Some(helper) = resolve_helper_path(app) else {
            return vec![];
        };
        let out = Command::new(helper)
            .args(["windows", "--exclude-pid", &exclude_pid.to_string()])
            .output();
        if let Ok(output) = out {
            if output.status.success() {
                if let Ok(parsed) = serde_json::from_slice::<Resp>(&output.stdout) {
                    return parsed.windows;
                }
            }
        }
        vec![]
    }

    #[cfg(target_os = "windows")]
    {
        let _ = app;
        let ps = format!(
            r#"
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class WinEnum {{
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {{ public int Left, Top, Right, Bottom; }}
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  public static List<object> List(uint excludePid) {{
    var list = new List<object>();
    EnumWindows((hWnd, lParam) => {{
      if (!IsWindowVisible(hWnd) || IsIconic(hWnd)) return true;
      uint pid; GetWindowThreadProcessId(hWnd, out pid);
      if (excludePid != 0 && pid == excludePid) return true;
      int len = GetWindowTextLength(hWnd);
      if (len == 0) return true;
      var sb = new StringBuilder(len + 1);
      GetWindowText(hWnd, sb, sb.Capacity);
      RECT r;
      if (DwmGetWindowAttribute(hWnd, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0) GetWindowRect(hWnd, out r);
      int w = r.Right - r.Left, h = r.Bottom - r.Top;
      if (w < 24 || h < 24) return true;
      list.Add(new {{ id = (long)hWnd.ToInt64(), owner = "", title = sb.ToString(), pid = (long)pid, layer = 0, bounds = new {{ x = (double)r.Left, y = (double)r.Top, width = (double)w, height = (double)h }} }});
      return true;
    }}, IntPtr.Zero);
    return list;
  }}
}}
"@
[WinEnum]::List({exclude_pid}) | ConvertTo-Json -Depth 4 -Compress
"#
        );
        if let Ok(output) = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .output()
        {
            if output.status.success() {
                if let Ok(list) = serde_json::from_slice::<Vec<DetectedWindow>>(&output.stdout) {
                    return list;
                }
                if let Ok(one) = serde_json::from_slice::<DetectedWindow>(&output.stdout) {
                    return vec![one];
                }
            }
        }
        vec![]
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, exclude_pid);
        vec![]
    }
}

pub fn recognize_text(app: &AppHandle, png_bytes: &[u8]) -> Result<OcrResult, String> {
    let start = Instant::now();
    let tmp = std::env::temp_dir().join(format!("{}.png", generate_id("ocr")));
    fs::write(&tmp, png_bytes).map_err(|e| e.to_string())?;

    #[cfg(target_os = "macos")]
    {
        #[derive(Deserialize)]
        struct HelperOcr {
            text: String,
            blocks: Vec<OcrBlockWire>,
            barcodes: Vec<BarcodeItem>,
        }
        let helper = resolve_helper_path(app).ok_or("macOS Vision helper binary missing")?;
        let out = Command::new(helper)
            .args(["ocr", &tmp.to_string_lossy()])
            .output()
            .map_err(|e| format!("Failed to invoke OCR helper: {e}"))?;
        let _ = fs::remove_file(&tmp);
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).to_string());
        }
        let parsed: HelperOcr =
            serde_json::from_slice(&out.stdout).map_err(|e| format!("Invalid OCR JSON: {e}"))?;
        Ok(OcrResult {
            text: parsed.text,
            blocks: parsed.blocks,
            barcodes: parsed.barcodes,
            engine: "Apple Vision (Offline)".into(),
            duration_ms: start.elapsed().as_millis() as u64,
        })
    }

    #[cfg(target_os = "windows")]
    {
        let _ = app;
        let escaped = tmp.to_string_lossy().replace('\'', "''");
        let ps = format!(
            r#"
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
function Await($WinRtTask, $ResultType) {{
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {{ $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' }})[0]
  $netTask = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}}
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync('{escaped}')) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$res = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$lines = $res.Lines | ForEach-Object {{ $_.Text }}
[PSCustomObject]@{{ text = ($lines -join "`n") }} | ConvertTo-Json -Compress
"#
        );
        let out = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .output()
            .map_err(|e| format!("Windows OCR failed: {e}"))?;
        let _ = fs::remove_file(&tmp);
        #[derive(Deserialize)]
        struct WinOcr {
            text: Option<String>,
        }
        let parsed: WinOcr = serde_json::from_slice(&out.stdout).unwrap_or(WinOcr { text: None });
        Ok(OcrResult {
            text: parsed.text.unwrap_or_default(),
            blocks: vec![],
            barcodes: vec![],
            engine: "Windows.Media.Ocr (Offline)".into(),
            duration_ms: start.elapsed().as_millis() as u64,
        })
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, fs::remove_file(&tmp));
        Ok(OcrResult {
            text: String::new(),
            blocks: vec![],
            barcodes: vec![],
            engine: "Unavailable".into(),
            duration_ms: start.elapsed().as_millis() as u64,
        })
    }
}

pub fn check_permission(_app: &AppHandle, request: bool) -> bool {
    #[cfg(target_os = "macos")]
    {
        if request {
            crate::macos_ext::request_screen_capture()
        } else {
            crate::macos_ext::preflight_screen_capture()
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = request;
        true
    }
}

pub fn open_privacy_settings() {
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
            .spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("cmd")
            .args(["/C", "start", "ms-settings:privacy"])
            .spawn();
    }
}

pub fn open_external_url(url: &str) -> bool {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return false;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open").arg(url).spawn().is_ok()
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd").args(["/C", "start", "", url]).spawn().is_ok()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Command::new("xdg-open").arg(url).spawn().is_ok()
    }
}

pub fn reveal_in_folder(file_path: &str) -> bool {
    if !Path::new(file_path).exists() {
        return false;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open").args(["-R", file_path]).spawn().is_ok()
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer.exe")
            .args(["/select,", file_path])
            .spawn()
            .is_ok()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        false
    }
}

pub fn copy_text_to_clipboard(text: &str) -> bool {
    #[cfg(target_os = "macos")]
    {
        use std::io::Write;
        if let Ok(mut child) = Command::new("pbcopy")
            .stdin(std::process::Stdio::piped())
            .spawn()
        {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes());
            }
            return child.wait().map(|s| s.success()).unwrap_or(false);
        }
        false
    }
    #[cfg(target_os = "windows")]
    {
        let escaped = text.replace('\'', "''");
        Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                &format!("Set-Clipboard -Value '{escaped}'"),
            ])
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = text;
        false
    }
}

pub fn copy_image_bytes_to_clipboard(
    app: &AppHandle,
    png_bytes: &[u8],
    scale_factor: f64,
    retina_export: bool,
) -> Result<(), String> {
    let final_bytes = if !retina_export && scale_factor > 1.05 {
        if let Ok(img) = image::load_from_memory(png_bytes) {
            let nw = ((img.width() as f64) / scale_factor).round().max(1.0) as u32;
            let nh = ((img.height() as f64) / scale_factor).round().max(1.0) as u32;
            let resized = img.resize(nw, nh, image::imageops::FilterType::Lanczos3);
            let mut cur = Cursor::new(Vec::new());
            if resized.write_to(&mut cur, ImageFormat::Png).is_ok() {
                cur.into_inner()
            } else {
                png_bytes.to_vec()
            }
        } else {
            png_bytes.to_vec()
        }
    } else {
        png_bytes.to_vec()
    };

    let tmp = std::env::temp_dir().join(format!("{}.png", generate_id("clip")));
    fs::write(&tmp, &final_bytes).map_err(|e| e.to_string())?;

    #[cfg(target_os = "macos")]
    {
        let helper = resolve_helper_path(app).ok_or("macOS helper not found")?;
        let status = Command::new(helper)
            .args(["copy-image", &tmp.to_string_lossy()])
            .status()
            .map_err(|e| e.to_string())?;
        let _ = fs::remove_file(&tmp);
        if status.success() {
            Ok(())
        } else {
            Err("Failed to copy image to clipboard".into())
        }
    }

    #[cfg(target_os = "windows")]
    {
        let _ = app;
        let escaped = tmp.to_string_lossy().replace('\'', "''");
        let ps = format!(
            "Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $img = [System.Drawing.Image]::FromFile('{escaped}'); [System.Windows.Forms.Clipboard]::SetImage($img); $img.Dispose()"
        );
        let status = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .status()
            .map_err(|e| e.to_string())?;
        let _ = fs::remove_file(&tmp);
        if status.success() {
            Ok(())
        } else {
            Err("Failed to copy image to clipboard".into())
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, fs::remove_file(&tmp));
        Err("Unsupported platform".into())
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardContent {
    pub kind: String,
    pub image_data_url: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub text: Option<String>,
}

pub fn read_clipboard(app: &AppHandle) -> ClipboardContent {
    #[cfg(target_os = "macos")]
    {
        if let Some(helper) = resolve_helper_path(app) {
            if let Ok(out) = Command::new(helper).arg("read-clipboard").output() {
                if out.status.success() {
                    if let Ok(parsed) = serde_json::from_slice::<ClipboardContent>(&out.stdout) {
                        return parsed;
                    }
                }
            }
        }
        ClipboardContent {
            kind: "empty".into(),
            image_data_url: None,
            width: None,
            height: None,
            text: None,
        }
    }

    #[cfg(target_os = "windows")]
    {
        let _ = app;
        let ps = r#"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
if ([System.Windows.Forms.Clipboard]::ContainsImage()) {
  $img = [System.Windows.Forms.Clipboard]::GetImage()
  $ms = New-Object System.IO.MemoryStream
  $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $b64 = [Convert]::ToBase64String($ms.ToArray())
  $res = [PSCustomObject]@{
    kind = 'image'
    imageDataUrl = ('data:image/png;base64,' + $b64)
    width = $img.Width
    height = $img.Height
  }
  $ms.Dispose()
  $img.Dispose()
  $res | ConvertTo-Json -Compress
} elseif ([System.Windows.Forms.Clipboard]::ContainsText()) {
  $txt = [System.Windows.Forms.Clipboard]::GetText()
  if (-not [string]::IsNullOrWhiteSpace($txt)) {
    [PSCustomObject]@{ kind = 'text'; text = $txt } | ConvertTo-Json -Compress
  } else {
    '{"kind":"empty"}'
  }
} else {
  '{"kind":"empty"}'
}
"#;
        if let Ok(out) = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", ps])
            .output()
        {
            if out.status.success() {
                if let Ok(parsed) = serde_json::from_slice::<ClipboardContent>(&out.stdout) {
                    return parsed;
                }
            }
        }
        ClipboardContent {
            kind: "empty".into(),
            image_data_url: None,
            width: None,
            height: None,
            text: None,
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = app;
        ClipboardContent {
            kind: "empty".into(),
            image_data_url: None,
            width: None,
            height: None,
            text: None,
        }
    }
}

pub fn copy_file_to_clipboard(app: &AppHandle, file_path: &str) -> bool {
    if !Path::new(file_path).exists() {
        return false;
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(helper) = resolve_helper_path(app) {
            return Command::new(helper)
                .args(["copy-file", file_path])
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
        }
        false
    }
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        let escaped = file_path.replace('\'', "''");
        Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                &format!("Set-Clipboard -Path '{escaped}'"),
            ])
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = app;
        false
    }
}

pub fn generate_video_thumbnail(app: &AppHandle, mp4_path: &str, out_jpg: &str) -> bool {
    #[cfg(target_os = "macos")]
    {
        if let Some(helper) = resolve_helper_path(app) {
            return Command::new(helper)
                .args(["video-thumb", mp4_path, out_jpg, "--max-width", "420"])
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
        }
        false
    }
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        if mp4_path.to_lowercase().ends_with(".gif") {
            if let Ok(img) = image::open(mp4_path) {
                let thumb = if img.width() > 420 {
                    let nh = ((img.height() as f64) * (420.0 / img.width() as f64)).round().max(1.0) as u32;
                    img.resize(420, nh, image::imageops::FilterType::Triangle)
                } else {
                    img
                };
                return thumb.to_rgb8().save(out_jpg).is_ok();
            }
            return false;
        }
        Command::new("ffmpeg.exe")
            .args(["-y", "-i", mp4_path, "-vframes", "1", "-vf", "scale=420:-2", out_jpg])
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, mp4_path, out_jpg);
        false
    }
}

pub fn convert_video_to_gif(
    app: &AppHandle,
    mp4_path: &str,
    out_gif: &str,
    fps: u32,
) -> Result<(String, u64), String> {
    #[cfg(target_os = "macos")]
    {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct GifResp {
            file_path: String,
            size_bytes: u64,
        }
        let helper = resolve_helper_path(app).ok_or("macOS helper missing")?;
        let out = Command::new(helper)
            .args([
                "to-gif",
                mp4_path,
                out_gif,
                "--fps",
                &fps.to_string(),
                "--max-width",
                "900",
            ])
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).to_string());
        }
        let parsed: GifResp =
            serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
        Ok((parsed.file_path, parsed.size_bytes))
    }
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        let status = Command::new("ffmpeg.exe")
            .args([
                "-y",
                "-i",
                mp4_path,
                "-vf",
                &format!("fps={},scale='min(900,iw)':-1:flags=lanczos", fps.clamp(5, 15)),
                out_gif,
            ])
            .status()
            .map_err(|e| format!("Windows GIF 导出需要系统 PATH 中安装 ffmpeg: {e}"))?;
        if !status.success() {
            return Err("ffmpeg GIF conversion failed".into());
        }
        let sz = fs::metadata(out_gif).map(|m| m.len()).unwrap_or(0);
        Ok((out_gif.to_string(), sz))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, mp4_path, out_gif, fps);
        Err("GIF conversion unsupported on this platform".into())
    }
}

pub fn play_shutter_sound() {
    #[cfg(target_os = "macos")]
    {
        let path = "/System/Library/Components/CoreAudio.component/Contents/SharedSupport/SystemSounds/system/Grab.aif";
        if Path::new(path).exists() {
            let _ = Command::new("/usr/bin/afplay").arg(path).spawn();
        }
    }
}

pub fn detect_system_theme(app: &AppHandle) -> String {
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        if crate::macos_ext::detect_system_dark_mode() {
            "dark".into()
        } else {
            "light".into()
        }
    }
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        if let Ok(out) = Command::new("reg.exe")
            .args([
                "query",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                "/v",
                "AppsUseLightTheme",
            ])
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            if text.contains("0x1") {
                return "light".into();
            }
        }
        "dark".into()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = app;
        "dark".into()
    }
}

pub fn media_url_for_filename(filename: &str) -> String {
    #[cfg(target_os = "windows")]
    {
        format!("http://snapaura-media.localhost/history/{filename}")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("snapaura-media://history/{filename}")
    }
}

pub fn capture_url_for_filename(filename: &str) -> String {
    #[cfg(target_os = "windows")]
    {
        format!("http://snapaura-media.localhost/capture/{filename}")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("snapaura-media://capture/{filename}")
    }
}

pub fn thumb_url_for_filename(filename: &str) -> String {
    #[cfg(target_os = "windows")]
    {
        format!("http://snapaura-media.localhost/thumbs/{filename}")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("snapaura-media://thumbs/{filename}")
    }
}

pub fn pin_url_for_filename(filename: &str) -> String {
    #[cfg(target_os = "windows")]
    {
        format!("http://snapaura-media.localhost/pins/{filename}")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("snapaura-media://pins/{filename}")
    }
}

pub fn trim_process_memory() {
    #[cfg(target_os = "macos")]
    {
        crate::macos_ext::trim_process_memory();
    }
    #[cfg(target_os = "windows")]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetCurrentProcess() -> *mut std::ffi::c_void;
            fn SetProcessWorkingSetSize(
                h_process: *mut std::ffi::c_void,
                min_size: usize,
                max_size: usize,
            ) -> i32;
        }
        unsafe {
            let _ = SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX);
        }
    }
}

#[cfg(target_os = "windows")]
pub const WIN_WEBVIEW_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,Translate --disable-background-networking --disable-component-update --disable-sync --disk-cache-size=1 --media-cache-size=1 --renderer-process-limit=2";

pub fn apply_low_memory_webview_flags<'a, R: tauri::Runtime, M: tauri::Manager<R>>(
    builder: tauri::WebviewWindowBuilder<'a, R, M>,
    ephemeral: bool,
) -> tauri::WebviewWindowBuilder<'a, R, M> {
    let mut b = builder;
    if ephemeral {
        b = b.incognito(true);
    }
    #[cfg(target_os = "windows")]
    {
        b = b.additional_browser_args(WIN_WEBVIEW_ARGS);
    }
    b
}

static APP_HANDLE: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

pub fn init_app_handle(app: &AppHandle) {
    let _ = APP_HANDLE.set(app.clone());
}

/// Records the WebKit GPU helper PID of a freshly shown WebView window (after it painted).
pub fn remember_gpu_pid_later(app: &AppHandle, label: String) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(1500));
        if let Some(w) = app.get_webview_window(&label) {
            crate::macos_ext::remember_webkit_gpu_pid(&w);
        }
    });
}

/// After SnapAura has had no WebView open for a while, shut down WebKit's shared GPU and
/// networking helper processes so standby memory returns to the bare Rust process.
/// A short grace period keeps back-to-back captures instant.
fn schedule_webkit_idle_teardown() {
    use std::sync::atomic::{AtomicU64, Ordering};
    static IDLE_GEN: AtomicU64 = AtomicU64::new(0);
    let gen = IDLE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(20));
        if IDLE_GEN.load(Ordering::SeqCst) != gen {
            return;
        }
        let Some(app) = APP_HANDLE.get() else { return };
        if !app.webview_windows().is_empty() {
            return;
        }
        let _ = app.run_on_main_thread(crate::macos_ext::webkit_idle_teardown);
        std::thread::sleep(std::time::Duration::from_millis(800));
        trim_process_memory();
    });
}

pub fn schedule_memory_trim() {
    use std::sync::atomic::{AtomicBool, Ordering};
    static TRIM_PENDING: AtomicBool = AtomicBool::new(false);
    if TRIM_PENDING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    std::thread::spawn(|| {
        // Pass 1: immediate reclaim right after window destruction
        std::thread::sleep(std::time::Duration::from_millis(350));
        trim_process_memory();
        // Pass 2: secondary reclaim after WebKit / WebView2 finishes async teardown
        std::thread::sleep(std::time::Duration::from_millis(1800));
        trim_process_memory();
        TRIM_PENDING.store(false, Ordering::SeqCst);
        schedule_webkit_idle_teardown();
    });
}

pub fn parse_hex_or_rgb_color(input: &str) -> Option<String> {
    let s = input.trim();
    if let Some(rest) = s.strip_prefix('#') {
        if (rest.len() == 3 || rest.len() == 6) && rest.chars().all(|c| c.is_ascii_hexdigit()) {
            if rest.len() == 3 {
                let expanded: String = rest.chars().flat_map(|c| [c, c]).collect();
                return Some(format!("#{}", expanded.to_uppercase()));
            }
            return Some(format!("#{}", rest.to_uppercase()));
        }
    }
    let lower = s.to_lowercase();
    if lower.starts_with("rgb(") || lower.starts_with("rgba(") {
        if let (Some(open), Some(close)) = (lower.find('('), lower.find(')')) {
            let nums: Vec<u8> = lower[open + 1..close]
                .split(',')
                .take(3)
                .filter_map(|p| p.trim().parse::<u8>().ok())
                .collect();
            if nums.len() == 3 {
                return Some(format!("#{:02X}{:02X}{:02X}", nums[0], nums[1], nums[2]));
            }
        }
    }
    None
}
