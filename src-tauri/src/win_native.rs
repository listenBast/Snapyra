//! Pure native Win32 APIs for Windows (zero PowerShell / conhost black-box popups).
//!
//! Replaces slow PowerShell / `Add-Type` / `reg.exe` / `cmd.exe` subprocesses with
//! direct Win32 calls (`gdi32`, `user32`, `dwmapi`, `advapi32`, `shell32`, `kernel32`):
//! - Screen capture via GDI `BitBlt` + `GetDIBits` (~15-30ms vs ~1000ms PowerShell)
//! - Window enumeration via `EnumWindows` + `DwmGetWindowAttribute` (~1ms vs ~1400ms C# compile)
//! - Clipboard text/image/file via `CF_UNICODETEXT` / `CF_DIB` / `PNG` / `CF_HDROP` (~3ms)
//! - System dark/light theme via `RegGetValueW` (<0.1ms)
//! - Shell open URL / privacy settings via `ShellExecuteW` (0 console flash)

#![cfg(target_os = "windows")]

use std::ffi::{c_void, OsStr};
use std::fs::File;
use std::io::BufWriter;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;
use std::ptr::null_mut;

use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ColorType, ImageEncoder, RgbaImage};

use crate::platform::{bytes_to_data_url, ClipboardContent};
use crate::types::{DetectedWindow, Rect};

pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Creates a `Command` with `CREATE_NO_WINDOW` so Windows never flashes a console window.
pub fn hidden_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

fn to_wide_null(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

type HWND = *mut c_void;
type HDC = *mut c_void;
type HBITMAP = *mut c_void;
type HGDIOBJ = *mut c_void;
type HGLOBAL = *mut c_void;
type HKEY = isize;

const SRCCOPY: u32 = 0x00CC_0020;
const CAPTUREBLT: u32 = 0x4000_0000;
const BI_RGB: u32 = 0;
const BI_BITFIELDS: u32 = 3;
const DIB_RGB_COLORS: u32 = 0;

const GWL_EXSTYLE: i32 = -20;
const WS_EX_TOOLWINDOW: i32 = 0x0000_0080;
const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
const DWMWA_CLOAKED: u32 = 14;

const CF_DIB: u32 = 8;
const CF_UNICODETEXT: u32 = 13;
const CF_HDROP: u32 = 15;
const GMEM_MOVEABLE: u32 = 0x0002;
const GMEM_ZEROINIT: u32 = 0x0040;

const HKEY_CURRENT_USER: HKEY = 0x8000_0001_u32 as i32 as isize;
const RRF_RT_REG_DWORD: u32 = 0x0000_0010;
const SW_SHOWNORMAL: i32 = 1;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct WinRect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct BitmapInfoHeader {
    bi_size: u32,
    bi_width: i32,
    bi_height: i32,
    bi_planes: u16,
    bi_bit_count: u16,
    bi_compression: u32,
    bi_size_image: u32,
    bi_x_pels_per_meter: i32,
    bi_y_pels_per_meter: i32,
    bi_clr_used: u32,
    bi_clr_important: u32,
}

#[repr(C)]
struct DropFiles {
    p_files: u32,
    pt_x: i32,
    pt_y: i32,
    f_nc: i32,
    f_wide: i32,
}

#[link(name = "user32")]
extern "system" {
    fn GetDC(hwnd: HWND) -> HDC;
    fn ReleaseDC(hwnd: HWND, hdc: HDC) -> i32;
    fn EnumWindows(lp_enum_func: extern "system" fn(HWND, isize) -> i32, l_param: isize) -> i32;
    fn IsWindowVisible(hwnd: HWND) -> i32;
    fn IsIconic(hwnd: HWND) -> i32;
    fn GetWindowTextLengthW(hwnd: HWND) -> i32;
    fn GetWindowTextW(hwnd: HWND, lp_string: *mut u16, n_max_count: i32) -> i32;
    fn GetWindowThreadProcessId(hwnd: HWND, lpdw_process_id: *mut u32) -> u32;
    fn GetWindowRect(hwnd: HWND, lp_rect: *mut WinRect) -> i32;
    fn GetWindowLongW(hwnd: HWND, n_index: i32) -> i32;
    fn OpenClipboard(hwnd_new_owner: HWND) -> i32;
    fn CloseClipboard() -> i32;
    fn EmptyClipboard() -> i32;
    fn SetClipboardData(u_format: u32, h_mem: HGLOBAL) -> HGLOBAL;
    fn GetClipboardData(u_format: u32) -> HGLOBAL;
    fn IsClipboardFormatAvailable(format: u32) -> i32;
    fn RegisterClipboardFormatW(lpsz_format: *const u16) -> u32;
}

#[link(name = "gdi32")]
extern "system" {
    fn CreateCompatibleDC(hdc: HDC) -> HDC;
    fn DeleteDC(hdc: HDC) -> i32;
    fn CreateCompatibleBitmap(hdc: HDC, cx: i32, cy: i32) -> HBITMAP;
    fn SelectObject(hdc: HDC, h: HGDIOBJ) -> HGDIOBJ;
    fn DeleteObject(ho: HGDIOBJ) -> i32;
    fn BitBlt(
        hdc_dest: HDC,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        hdc_src: HDC,
        x1: i32,
        y1: i32,
        rop: u32,
    ) -> i32;
    fn GetDIBits(
        hdc: HDC,
        hbm: HBITMAP,
        start: u32,
        c_lines: u32,
        lpv_bits: *mut c_void,
        lpbmi: *mut BitmapInfoHeader,
        usage: u32,
    ) -> i32;
}

#[link(name = "dwmapi")]
extern "system" {
    fn DwmGetWindowAttribute(
        hwnd: HWND,
        dw_attribute: u32,
        pv_attribute: *mut c_void,
        cb_attribute: u32,
    ) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GlobalAlloc(u_flags: u32, dw_bytes: usize) -> HGLOBAL;
    fn GlobalLock(h_mem: HGLOBAL) -> *mut c_void;
    fn GlobalUnlock(h_mem: HGLOBAL) -> i32;
    fn GlobalFree(h_mem: HGLOBAL) -> HGLOBAL;
    fn GlobalSize(h_mem: HGLOBAL) -> usize;
}

#[link(name = "advapi32")]
extern "system" {
    fn RegGetValueW(
        hkey: HKEY,
        lp_sub_key: *const u16,
        lp_value: *const u16,
        dw_flags: u32,
        pdw_type: *mut u32,
        pv_data: *mut c_void,
        pcb_data: *mut u32,
    ) -> i32;
}

#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteW(
        hwnd: HWND,
        lp_operation: *const u16,
        lp_file: *const u16,
        lp_parameters: *const u16,
        lp_directory: *const u16,
        n_show_cmd: i32,
    ) -> isize;
}

// ---------------- RAII GDI / Clipboard Guards ----------------

struct ScreenDc(HDC);
impl Drop for ScreenDc {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = ReleaseDC(null_mut(), self.0);
            }
        }
    }
}

struct MemDc(HDC);
impl Drop for MemDc {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = DeleteDC(self.0);
            }
        }
    }
}

struct GdiBitmap(HBITMAP);
impl Drop for GdiBitmap {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = DeleteObject(self.0);
            }
        }
    }
}

struct ClipboardGuard;
impl ClipboardGuard {
    fn open() -> Option<Self> {
        for _ in 0..6 {
            if unsafe { OpenClipboard(null_mut()) } != 0 {
                return Some(Self);
            }
            std::thread::sleep(std::time::Duration::from_millis(8));
        }
        None
    }
}
impl Drop for ClipboardGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseClipboard();
        }
    }
}

// ---------------- Native GDI Screen Capture ----------------

/// Captures a physical virtual-screen rectangle `(x, y, w, h)` directly into an `RgbaImage`.
pub fn capture_rect_rgba(x: i32, y: i32, w: u32, h: u32) -> Result<RgbaImage, String> {
    if w == 0 || h == 0 {
        return Err("Invalid capture dimensions".into());
    }
    unsafe {
        let screen_dc = ScreenDc(GetDC(null_mut()));
        if screen_dc.0.is_null() {
            return Err("GetDC(NULL) failed".into());
        }
        let mem_dc = MemDc(CreateCompatibleDC(screen_dc.0));
        if mem_dc.0.is_null() {
            return Err("CreateCompatibleDC failed".into());
        }
        let bmp = GdiBitmap(CreateCompatibleBitmap(screen_dc.0, w as i32, h as i32));
        if bmp.0.is_null() {
            return Err("CreateCompatibleBitmap failed".into());
        }

        let old_obj = SelectObject(mem_dc.0, bmp.0);
        let ok = BitBlt(
            mem_dc.0,
            0,
            0,
            w as i32,
            h as i32,
            screen_dc.0,
            x,
            y,
            SRCCOPY | CAPTUREBLT,
        );
        if ok == 0 {
            let _ = SelectObject(mem_dc.0, old_obj);
            return Err("BitBlt screen capture failed".into());
        }

        let mut bmi = BitmapInfoHeader {
            bi_size: std::mem::size_of::<BitmapInfoHeader>() as u32,
            bi_width: w as i32,
            bi_height: -(h as i32), // top-down scanlines
            bi_planes: 1,
            bi_bit_count: 32,
            bi_compression: BI_RGB,
            bi_size_image: 0,
            bi_x_pels_per_meter: 0,
            bi_y_pels_per_meter: 0,
            bi_clr_used: 0,
            bi_clr_important: 0,
        };

        let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];
        let lines = GetDIBits(
            mem_dc.0,
            bmp.0,
            0,
            h,
            pixels.as_mut_ptr() as *mut c_void,
            &mut bmi,
            DIB_RGB_COLORS,
        );
        let _ = SelectObject(mem_dc.0, old_obj);
        if lines == 0 {
            return Err("GetDIBits failed".into());
        }

        // Convert BGRA -> opaque RGBA in-place
        for px in pixels.chunks_exact_mut(4) {
            px.swap(0, 2);
            px[3] = 255;
        }

        RgbaImage::from_raw(w, h, pixels).ok_or_else(|| "Failed to construct RGBA image".into())
    }
}

/// Captures a physical rectangle directly to a fast-compressed PNG file (~15-30ms for 1080p).
pub fn capture_rect_to_png(x: i32, y: i32, w: u32, h: u32, out_path: &Path) -> Result<(), String> {
    let img = capture_rect_rgba(x, y, w, h)?;
    let file = File::create(out_path).map_err(|e| format!("Failed to create PNG file: {e}"))?;
    let writer = BufWriter::new(file);
    let encoder = PngEncoder::new_with_quality(writer, CompressionType::Fast, FilterType::Sub);
    encoder
        .write_image(img.as_raw(), w, h, ColorType::Rgba8.into())
        .map_err(|e| format!("Failed to encode fast PNG: {e}"))?;
    Ok(())
}

// ---------------- Native Window Enumeration ----------------

#[derive(Clone, Copy)]
pub struct MonitorMetrics {
    pub phys_x: i32,
    pub phys_y: i32,
    pub phys_w: i32,
    pub phys_h: i32,
    pub scale: f64,
}

struct EnumContext<'a> {
    exclude_pid: u32,
    monitors: &'a [MonitorMetrics],
    out: Vec<DetectedWindow>,
}

fn scale_for_point(monitors: &[MonitorMetrics], cx: i32, cy: i32) -> f64 {
    for m in monitors {
        if cx >= m.phys_x
            && cx < m.phys_x + m.phys_w
            && cy >= m.phys_y
            && cy < m.phys_y + m.phys_h
        {
            return m.scale.max(1.0);
        }
    }
    monitors.first().map(|m| m.scale.max(1.0)).unwrap_or(1.0)
}

extern "system" fn enum_windows_cb(hwnd: HWND, l_param: isize) -> i32 {
    unsafe {
        let ctx = &mut *(l_param as *mut EnumContext);
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
            return 1;
        }

        let mut pid: u32 = 0;
        let _ = GetWindowThreadProcessId(hwnd, &mut pid);
        if ctx.exclude_pid != 0 && pid == ctx.exclude_pid {
            return 1;
        }

        // Skip cloaked Windows 10/11 UWP / virtual-desktop invisible windows
        let mut cloaked: u32 = 0;
        let hr_cloak = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&mut cloaked as *mut u32) as *mut c_void,
            std::mem::size_of::<u32>() as u32,
        );
        if hr_cloak == 0 && cloaked != 0 {
            return 1;
        }

        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE);
        if (ex_style & WS_EX_TOOLWINDOW) != 0 {
            return 1;
        }

        let text_len = GetWindowTextLengthW(hwnd);
        if text_len <= 0 {
            return 1;
        }
        let mut buf = vec![0u16; (text_len as usize) + 1];
        let copied = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if copied <= 0 {
            return 1;
        }
        let title = String::from_utf16_lossy(&buf[..copied as usize]);
        if title == "Program Manager" || title == "Windows Input Experience" {
            return 1;
        }

        let mut r = WinRect::default();
        let hr_rect = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&mut r as *mut WinRect) as *mut c_void,
            std::mem::size_of::<WinRect>() as u32,
        );
        if hr_rect != 0 && GetWindowRect(hwnd, &mut r) == 0 {
            return 1;
        }

        let pw = r.right - r.left;
        let ph = r.bottom - r.top;
        if pw < 24 || ph < 24 {
            return 1;
        }

        let cx = r.left + pw / 2;
        let cy = r.top + ph / 2;
        let scale = scale_for_point(ctx.monitors, cx, cy);

        ctx.out.push(DetectedWindow {
            id: hwnd as usize as i64,
            owner: String::new(),
            title,
            pid: pid as i64,
            layer: 0,
            bounds: Rect {
                x: (r.left as f64) / scale,
                y: (r.top as f64) / scale,
                width: (pw as f64) / scale,
                height: (ph as f64) / scale,
            },
        });
    }
    1
}

pub fn list_windows(exclude_pid: u32, monitors: &[MonitorMetrics]) -> Vec<DetectedWindow> {
    let mut ctx = EnumContext {
        exclude_pid,
        monitors,
        out: Vec::with_capacity(64),
    };
    unsafe {
        let _ = EnumWindows(enum_windows_cb, (&mut ctx as *mut EnumContext) as isize);
    }
    ctx.out
}

// ---------------- Native Win32 Clipboard ----------------

unsafe fn alloc_global_bytes(data: &[u8]) -> Option<HGLOBAL> {
    let hmem = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, data.len());
    if hmem.is_null() {
        return None;
    }
    let ptr = GlobalLock(hmem) as *mut u8;
    if ptr.is_null() {
        let _ = GlobalFree(hmem);
        return None;
    }
    std::ptr::copy_nonoverlapping(data.as_ptr(), ptr, data.len());
    let _ = GlobalUnlock(hmem);
    Some(hmem)
}

pub fn copy_text_to_clipboard(text: &str) -> bool {
    let wide = to_wide_null(text);
    let byte_slice = unsafe {
        std::slice::from_raw_parts(wide.as_ptr() as *const u8, wide.len() * 2)
    };
    let Some(_guard) = ClipboardGuard::open() else {
        return false;
    };
    unsafe {
        let _ = EmptyClipboard();
        let Some(hmem) = alloc_global_bytes(byte_slice) else {
            return false;
        };
        if SetClipboardData(CF_UNICODETEXT, hmem).is_null() {
            let _ = GlobalFree(hmem);
            return false;
        }
    }
    true
}

pub fn copy_image_png_to_clipboard(png_bytes: &[u8]) -> Result<(), String> {
    let img = image::load_from_memory(png_bytes)
        .map_err(|e| format!("Failed to decode PNG for clipboard: {e}"))?
        .to_rgba8();
    let w = img.width();
    let h = img.height();

    // Build standard bottom-up 32-bit CF_DIB (accepted by Paint, WeChat, QQ, Office, browsers)
    let hdr_size = std::mem::size_of::<BitmapInfoHeader>();
    let pixel_bytes = (w as usize) * (h as usize) * 4;
    let mut dib = Vec::with_capacity(hdr_size + pixel_bytes);
    let hdr = BitmapInfoHeader {
        bi_size: hdr_size as u32,
        bi_width: w as i32,
        bi_height: h as i32, // positive = bottom-up
        bi_planes: 1,
        bi_bit_count: 32,
        bi_compression: BI_RGB,
        bi_size_image: pixel_bytes as u32,
        bi_x_pels_per_meter: 0,
        bi_y_pels_per_meter: 0,
        bi_clr_used: 0,
        bi_clr_important: 0,
    };
    let hdr_slice = unsafe {
        std::slice::from_raw_parts((&hdr as *const BitmapInfoHeader) as *const u8, hdr_size)
    };
    dib.extend_from_slice(hdr_slice);

    let raw = img.as_raw();
    let stride = (w as usize) * 4;
    for y in (0..h as usize).rev() {
        let row = &raw[y * stride..(y + 1) * stride];
        for px in row.chunks_exact(4) {
            dib.push(px[2]); // B
            dib.push(px[1]); // G
            dib.push(px[0]); // R
            dib.push(px[3]); // A
        }
    }

    let Some(_guard) = ClipboardGuard::open() else {
        return Err("Failed to open Windows clipboard".into());
    };
    unsafe {
        let _ = EmptyClipboard();

        let Some(h_dib) = alloc_global_bytes(&dib) else {
            return Err("GlobalAlloc failed for CF_DIB".into());
        };
        if SetClipboardData(CF_DIB, h_dib).is_null() {
            let _ = GlobalFree(h_dib);
            return Err("SetClipboardData(CF_DIB) failed".into());
        }

        // Also put raw PNG format so PNG-aware apps preserve alpha transparency
        let png_fmt_name = to_wide_null("PNG");
        let cf_png = RegisterClipboardFormatW(png_fmt_name.as_ptr());
        if cf_png != 0 {
            if let Some(h_png) = alloc_global_bytes(png_bytes) {
                if SetClipboardData(cf_png, h_png).is_null() {
                    let _ = GlobalFree(h_png);
                }
            }
        }
    }
    Ok(())
}

pub fn copy_file_to_clipboard(file_path: &str) -> bool {
    let mut wide = to_wide_null(file_path);
    wide.push(0); // double-null terminator required by CF_HDROP

    let hdr_size = std::mem::size_of::<DropFiles>();
    let hdr = DropFiles {
        p_files: hdr_size as u32,
        pt_x: 0,
        pt_y: 0,
        f_nc: 0,
        f_wide: 1,
    };
    let mut payload = Vec::with_capacity(hdr_size + wide.len() * 2);
    unsafe {
        let hdr_bytes = std::slice::from_raw_parts((&hdr as *const DropFiles) as *const u8, hdr_size);
        let path_bytes = std::slice::from_raw_parts(wide.as_ptr() as *const u8, wide.len() * 2);
        payload.extend_from_slice(hdr_bytes);
        payload.extend_from_slice(path_bytes);
    }

    let Some(_guard) = ClipboardGuard::open() else {
        return false;
    };
    unsafe {
        let _ = EmptyClipboard();
        let Some(hmem) = alloc_global_bytes(&payload) else {
            return false;
        };
        if SetClipboardData(CF_HDROP, hmem).is_null() {
            let _ = GlobalFree(hmem);
            return false;
        }
    }
    true
}

fn dib_bytes_to_png(dib: &[u8]) -> Option<(Vec<u8>, u32, u32)> {
    let hdr_size = std::mem::size_of::<BitmapInfoHeader>();
    if dib.len() < hdr_size {
        return None;
    }
    let hdr = unsafe { std::ptr::read_unaligned(dib.as_ptr() as *const BitmapInfoHeader) };
    let w = hdr.bi_width.unsigned_abs();
    let h = hdr.bi_height.unsigned_abs();
    if w == 0 || h == 0 || w > 16384 || h > 16384 {
        return None;
    }
    let top_down = hdr.bi_height < 0;
    let bpp = hdr.bi_bit_count;
    if bpp != 24 && bpp != 32 {
        return None;
    }

    let mut offset = hdr.bi_size as usize;
    if hdr.bi_compression == BI_BITFIELDS && hdr.bi_size == 40 {
        offset += 12; // 3 DWORD channel masks
    } else if hdr.bi_clr_used > 0 {
        offset += (hdr.bi_clr_used as usize) * 4;
    }
    if offset >= dib.len() {
        return None;
    }

    let bytes_per_px = (bpp / 8) as usize;
    let row_stride = ((w as usize) * bytes_per_px + 3) & !3;
    let pixel_data = &dib[offset..];
    if pixel_data.len() < row_stride * (h as usize) {
        return None;
    }

    let mut rgba = vec![0u8; (w as usize) * (h as usize) * 4];
    let mut has_nonzero_alpha = false;
    for y in 0..(h as usize) {
        let src_y = if top_down { y } else { (h as usize) - 1 - y };
        let src_row = &pixel_data[src_y * row_stride..src_y * row_stride + (w as usize) * bytes_per_px];
        let dst_row = &mut rgba[y * (w as usize) * 4..(y + 1) * (w as usize) * 4];
        for x in 0..(w as usize) {
            let b = src_row[x * bytes_per_px];
            let g = src_row[x * bytes_per_px + 1];
            let r = src_row[x * bytes_per_px + 2];
            let a = if bytes_per_px == 4 {
                let av = src_row[x * 4 + 3];
                if av != 0 {
                    has_nonzero_alpha = true;
                }
                av
            } else {
                255
            };
            dst_row[x * 4] = r;
            dst_row[x * 4 + 1] = g;
            dst_row[x * 4 + 2] = b;
            dst_row[x * 4 + 3] = a;
        }
    }
    // Many Windows apps write 32-bit DIBs with alpha byte zeroed out; treat all-zero alpha as opaque.
    if bytes_per_px == 4 && !has_nonzero_alpha {
        for px in rgba.chunks_exact_mut(4) {
            px[3] = 255;
        }
    }

    let mut out = Vec::new();
    let encoder = PngEncoder::new_with_quality(&mut out, CompressionType::Fast, FilterType::Sub);
    encoder
        .write_image(&rgba, w, h, ColorType::Rgba8.into())
        .ok()?;
    Some((out, w, h))
}

pub fn read_clipboard() -> ClipboardContent {
    let empty = || ClipboardContent {
        kind: "empty".into(),
        image_data_url: None,
        width: None,
        height: None,
        text: None,
    };
    let Some(_guard) = ClipboardGuard::open() else {
        return empty();
    };

    unsafe {
        // 1. Prefer raw PNG clipboard format if available
        let png_fmt_name = to_wide_null("PNG");
        let cf_png = RegisterClipboardFormatW(png_fmt_name.as_ptr());
        if cf_png != 0 && IsClipboardFormatAvailable(cf_png) != 0 {
            let h = GetClipboardData(cf_png);
            if !h.is_null() {
                let sz = GlobalSize(h);
                let ptr = GlobalLock(h) as *const u8;
                if !ptr.is_null() && sz > 8 {
                    let bytes = std::slice::from_raw_parts(ptr, sz).to_vec();
                    let _ = GlobalUnlock(h);
                    if let Ok(img) = image::load_from_memory(&bytes) {
                        return ClipboardContent {
                            kind: "image".into(),
                            image_data_url: Some(bytes_to_data_url(&bytes, "image/png")),
                            width: Some(img.width()),
                            height: Some(img.height()),
                            text: None,
                        };
                    }
                } else if !ptr.is_null() {
                    let _ = GlobalUnlock(h);
                }
            }
        }

        // 2. Standard Windows CF_DIB bitmap
        if IsClipboardFormatAvailable(CF_DIB) != 0 {
            let h = GetClipboardData(CF_DIB);
            if !h.is_null() {
                let sz = GlobalSize(h);
                let ptr = GlobalLock(h) as *const u8;
                if !ptr.is_null() && sz >= std::mem::size_of::<BitmapInfoHeader>() {
                    let dib = std::slice::from_raw_parts(ptr, sz).to_vec();
                    let _ = GlobalUnlock(h);
                    if let Some((png_bytes, w, h_px)) = dib_bytes_to_png(&dib) {
                        return ClipboardContent {
                            kind: "image".into(),
                            image_data_url: Some(bytes_to_data_url(&png_bytes, "image/png")),
                            width: Some(w),
                            height: Some(h_px),
                            text: None,
                        };
                    }
                } else if !ptr.is_null() {
                    let _ = GlobalUnlock(h);
                }
            }
        }

        // 3. Unicode text
        if IsClipboardFormatAvailable(CF_UNICODETEXT) != 0 {
            let h = GetClipboardData(CF_UNICODETEXT);
            if !h.is_null() {
                let sz = GlobalSize(h);
                let ptr = GlobalLock(h) as *const u16;
                if !ptr.is_null() && sz >= 2 {
                    let max_u16 = sz / 2;
                    let slice = std::slice::from_raw_parts(ptr, max_u16);
                    let len = slice.iter().position(|&c| c == 0).unwrap_or(max_u16);
                    let text = String::from_utf16_lossy(&slice[..len]);
                    let _ = GlobalUnlock(h);
                    if !text.trim().is_empty() {
                        return ClipboardContent {
                            kind: "text".into(),
                            image_data_url: None,
                            width: None,
                            height: None,
                            text: Some(text),
                        };
                    }
                } else if !ptr.is_null() {
                    let _ = GlobalUnlock(h);
                }
            }
        }
    }
    empty()
}

// ---------------- Native Registry Theme & Shell Open ----------------

pub fn detect_system_light_theme() -> bool {
    let subkey = to_wide_null(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
    let value_name = to_wide_null("AppsUseLightTheme");
    let mut data: u32 = 0;
    let mut size: u32 = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            value_name.as_ptr(),
            RRF_RT_REG_DWORD,
            null_mut(),
            (&mut data as *mut u32) as *mut c_void,
            &mut size,
        )
    };
    status == 0 && data == 1
}

pub fn open_with_shell(target: &str) -> bool {
    let op = to_wide_null("open");
    let file = to_wide_null(target);
    let ret = unsafe {
        ShellExecuteW(
            null_mut(),
            op.as_ptr(),
            file.as_ptr(),
            null_mut(),
            null_mut(),
            SW_SHOWNORMAL,
        )
    };
    ret > 32
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn win32_capture_rect_and_fast_png_works_without_subprocesses() {
        let t0 = Instant::now();
        let img = capture_rect_rgba(0, 0, 128, 96).expect("GDI BitBlt capture failed");
        assert_eq!(img.width(), 128);
        assert_eq!(img.height(), 96);

        let tmp = std::env::temp_dir().join("snapyra_win32_test_cap.png");
        capture_rect_to_png(0, 0, 128, 96, &tmp).expect("GDI fast PNG capture failed");
        let meta = std::fs::metadata(&tmp).expect("PNG output missing");
        assert!(meta.len() > 100);
        let _ = std::fs::remove_file(&tmp);
        assert!(
            t0.elapsed().as_millis() < 1000,
            "Win32 capture unexpectedly slow: {:?}",
            t0.elapsed()
        );
    }

    #[test]
    fn win32_list_windows_is_fast_and_safe() {
        let t0 = Instant::now();
        let mons = [MonitorMetrics {
            phys_x: 0,
            phys_y: 0,
            phys_w: 1920,
            phys_h: 1080,
            scale: 1.0,
        }];
        let _wins = list_windows(std::process::id(), &mons);
        assert!(
            t0.elapsed().as_millis() < 500,
            "EnumWindows unexpectedly slow: {:?}",
            t0.elapsed()
        );
    }

    #[test]
    fn win32_clipboard_text_and_image_roundtrip() {
        let sample = "Snapyra Win32 剪贴板测试 123";
        assert!(copy_text_to_clipboard(sample), "copy_text_to_clipboard failed");
        let got_text = read_clipboard();
        assert_eq!(got_text.kind, "text");
        assert_eq!(got_text.text.as_deref(), Some(sample));

        let mut png = Vec::new();
        let raw = vec![0x22u8; 32 * 24 * 4];
        let enc = PngEncoder::new_with_quality(&mut png, CompressionType::Fast, FilterType::Sub);
        enc.write_image(&raw, 32, 24, ColorType::Rgba8.into())
            .expect("encode test png");
        copy_image_png_to_clipboard(&png).expect("copy_image_png_to_clipboard failed");
        let got_img = read_clipboard();
        assert_eq!(got_img.kind, "image");
        assert_eq!(got_img.width, Some(32));
        assert_eq!(got_img.height, Some(24));
        assert!(got_img
            .image_data_url
            .as_deref()
            .unwrap_or("")
            .starts_with("data:image/png;base64,"));
    }

    #[test]
    fn win32_theme_and_hidden_command_work() {
        let _ = detect_system_light_theme();
        let out = hidden_command("cmd.exe")
            .args(["/C", "echo snapyra_ok"])
            .output()
            .expect("hidden_command failed");
        assert!(out.status.success());
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(stdout.contains("snapyra_ok"));
    }
}
