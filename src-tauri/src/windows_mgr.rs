use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use tauri::menu::{CheckMenuItemBuilder, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::window::Color;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Theme, WebviewUrl,
    WebviewWindowBuilder,
};
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::macos_ext;
use crate::platform::{
    apply_low_memory_webview_flags, capture_display_to_file, capture_url_for_filename,
    copy_image_bytes_to_clipboard, copy_text_to_clipboard, data_url_to_bytes, detect_system_theme,
    generate_id, list_windows, make_thumbnail_data_url, now_ms, parse_hex_or_rgb_color,
    pin_url_for_filename, read_clipboard, schedule_memory_trim,
};
use crate::state::{emit_pins_updated, ManagedPin, SharedState};
use crate::types::{
    AppSettings, CaptureSessionPayload, ClipboardPinResponse, DetectedWindow, PinPayload, Rect,
    ShortcutStatus,
};

pub const DASHBOARD_LABEL: &str = "dashboard";
const PIN_GROUPS: [&str; 4] = ["默认", "工作", "参考", "临时"];

pub fn resolve_theme(app: &AppHandle) -> String {
    let theme = app.state::<SharedState>().lock().unwrap().settings.theme.clone();
    match theme.as_str() {
        "light" => "light".into(),
        "dark" => "dark".into(),
        _ => detect_system_theme(app),
    }
}

pub fn theme_window_bg(resolved: &str) -> Color {
    if resolved == "light" {
        Color(0xf5, 0xf7, 0xfb, 0xff)
    } else {
        Color(0x0b, 0x0e, 0x14, 0xff)
    }
}

pub fn apply_theme(app: &AppHandle, theme: &str) {
    macos_ext::set_app_appearance(app, theme);
    let resolved = resolve_theme(app);
    let bg = theme_window_bg(&resolved);
    let win_theme = match theme {
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => None,
    };
    if let Some(dash) = app.get_webview_window(DASHBOARD_LABEL) {
        let _ = dash.set_theme(win_theme);
        let _ = dash.set_background_color(Some(bg));
    }
    for (label, win) in app.webview_windows() {
        if label.starts_with("rec-preview-") {
            let _ = win.set_theme(win_theme);
            let _ = win.set_background_color(Some(bg));
        }
    }
    let _ = app.emit("theme:changed", &resolved);
}

pub fn sync_dock_visibility(app: &AppHandle) {
    let hide_dock = app
        .state::<SharedState>()
        .lock()
        .unwrap()
        .settings
        .hide_dock_when_closed;
    let dash_open = app
        .get_webview_window(DASHBOARD_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    macos_ext::set_dock_visible(app, !(hide_dock && !dash_open));
}

pub fn apply_autostart(app: &AppHandle, enabled: bool) {
    let autostart = app.autolaunch();
    if enabled {
        let _ = autostart.enable();
    } else {
        let _ = autostart.disable();
    }
}

pub fn open_dashboard(app: &AppHandle) {
    macos_ext::set_dock_visible(app, true);
    if let Some(win) = app.get_webview_window(DASHBOARD_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        macos_ext::activate_app_steal_focus(app);
        return;
    }

    let resolved = resolve_theme(app);
    let bg = theme_window_bg(&resolved);
    let setting_theme = app
        .state::<SharedState>()
        .lock()
        .unwrap()
        .settings
        .theme
        .clone();
    let win_theme = match setting_theme.as_str() {
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => None,
    };

    let mut builder = apply_low_memory_webview_flags(
        WebviewWindowBuilder::new(
            app,
            DASHBOARD_LABEL,
            WebviewUrl::App("index.html#/dashboard".into()),
        )
        .title("Snapyra")
        .inner_size(1080.0, 720.0)
        .min_inner_size(860.0, 560.0)
        .background_color(bg)
        .theme(win_theme)
        .center(),
        false,
    );

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }

    if let Ok(win) = builder.build() {
        crate::platform::remember_gpu_pid_later(app, DASHBOARD_LABEL.to_string());
        let _ = win.set_focus();
        macos_ext::activate_app_steal_focus(app);
        let app_c = app.clone();
        win.on_window_event(move |ev| match ev {
            tauri::WindowEvent::CloseRequested { .. } => {
                let close_behavior = app_c
                    .state::<SharedState>()
                    .lock()
                    .unwrap()
                    .settings
                    .close_behavior
                    .clone();
                if close_behavior == "quit" {
                    crate::recording::cancel_recording(&app_c);
                    crate::scroll_capture::cancel_scroll_capture(&app_c);
                    app_c.exit(0);
                }
            }
            tauri::WindowEvent::Destroyed => {
                sync_dock_visibility(&app_c);
                schedule_memory_trim();
            }
            _ => {}
        });
    }
}

/// Immediately hides all active capture overlay windows (0ms visual dismiss)
/// and returns `(labels, temp_files)` to be destroyed AFTER any replacement
/// floating windows (`record-border`, `record-hud`, `pin-*`, `scroll-*`) have
/// been created.
///
/// On macOS, `tao` identifies windows by the raw `NSWindow` pointer address.
/// Destroying an overlay immediately before creating a new window lets libmalloc
/// reuse the freed `NSWindow` address, causing the old window's queued
/// `TaoWindowEvent::Destroyed` to evict the brand-new window.
pub fn take_and_hide_captures(app: &AppHandle) -> (Vec<String>, Vec<PathBuf>) {
    let state = app.state::<SharedState>();
    let (labels, old_files) = {
        let mut g = state.lock().unwrap();
        g.capture_sessions.clear();
        g.capture_primary_label = None;
        let files: Vec<PathBuf> = g.capture_files.drain().map(|(_, p)| p).collect();
        (std::mem::take(&mut g.capture_labels), files)
    };
    for label in &labels {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.hide();
        }
    }
    (labels, old_files)
}

pub fn finish_destroy_captures(app: &AppHandle, labels: Vec<String>, old_files: Vec<PathBuf>) {
    for label in labels {
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.destroy();
        }
    }
    for p in old_files {
        let _ = fs::remove_file(p);
    }
    // If Dashboard was auto-hidden before capture, destroy its idle WebView so
    // hidden WKWebView / WebView2 RAM (~100-140MB) is released immediately.
    if let Some(dash) = app.get_webview_window(DASHBOARD_LABEL) {
        if !dash.is_visible().unwrap_or(true) {
            let _ = dash.destroy();
        }
    }
    schedule_memory_trim();
}

pub fn close_all_captures(app: &AppHandle) {
    let (labels, old_files) = take_and_hide_captures(app);
    finish_destroy_captures(app, labels, old_files);
}

pub async fn start_capture(app: &AppHandle, mode: &str, hide_dashboard: bool) -> Result<bool, String> {
    if crate::recording::is_recording(app) {
        let _ = crate::recording::stop_recording(app).await;
        return Ok(true);
    }
    if crate::scroll_capture::is_scroll_capturing(app) {
        crate::scroll_capture::cancel_scroll_capture(app);
    }

    close_all_captures(app);

    if hide_dashboard {
        if let Some(dash) = app.get_webview_window(DASHBOARD_LABEL) {
            let _ = dash.hide();
            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
        }
    }

    let state = app.state::<SharedState>();
    let settings = state.lock().unwrap().settings.clone();
    let monitors = app
        .available_monitors()
        .map_err(|e| format!("Failed to list monitors: {e}"))?;
    if monitors.is_empty() {
        return Err("No displays found".into());
    }

    let primary_mon = app.primary_monitor().ok().flatten();
    let all_count = monitors.len();
    let session_id = generate_id("sess");

    let monitor_metrics: Vec<(i32, i32, i32, i32, f64)> = monitors
        .iter()
        .map(|m| {
            let p = m.position();
            let s = m.size();
            (p.x, p.y, s.width as i32, s.height as i32, m.scale_factor())
        })
        .collect();

    // Run window-list detection in parallel with screen capture off the Tokio worker threads
    let my_pid = std::process::id();
    let app_for_win = app.clone();
    let auto_detect = settings.auto_detect_windows;
    let metrics_for_win = monitor_metrics.clone();
    let win_task = tauri::async_runtime::spawn_blocking(move || {
        if auto_detect {
            list_windows(&app_for_win, my_pid, &metrics_for_win)
        } else {
            vec![]
        }
    });

    // Capture all monitors straight to temp PNGs inside spawn_blocking (never stalls Tokio workers)
    let mon_inputs: Vec<(usize, i32, i32, u32, u32, f64, Rect, u32)> = monitors
        .iter()
        .enumerate()
        .map(|(idx, mon)| {
            let scale = mon.scale_factor();
            let pos = mon.position();
            let size = mon.size();
            let bounds = Rect {
                x: (pos.x as f64) / scale,
                y: (pos.y as f64) / scale,
                width: (size.width as f64) / scale,
                height: (size.height as f64) / scale,
            };
            (idx, pos.x, pos.y, size.width, size.height, scale, bounds, (idx as u32) + 1)
        })
        .collect();

    let cap_results = tauri::async_runtime::spawn_blocking(move || {
        let mut out = Vec::with_capacity(mon_inputs.len());
        for (idx, px, py, pw, ph, scale, bounds, display_id) in mon_inputs {
            let (filename, file_path, img_w, img_h) = capture_display_to_file(&bounds, scale, all_count)?;
            out.push((idx, px, py, pw, ph, scale, bounds, display_id, filename, file_path, img_w, img_h));
        }
        Ok::<_, String>(out)
    })
    .await
    .map_err(|e| format!("Capture task failed: {e}"))?;

    let raw_captured = match cap_results {
        Ok(v) => v,
        Err(err) => {
            close_all_captures(app);
            if hide_dashboard {
                open_dashboard(app);
            }
            return Err(err);
        }
    };

    let mut captured_monitors = Vec::with_capacity(raw_captured.len());
    for (idx, px, py, pw, ph, scale, bounds, display_id, filename, file_path, img_w, img_h) in raw_captured {
        let stream_url = capture_url_for_filename(&filename);
        state.lock().unwrap().capture_files.insert(filename, file_path);
        captured_monitors.push((idx, px, py, pw, ph, scale, bounds, display_id, stream_url, img_w, img_h));
    }

    let windows: Vec<DetectedWindow> = win_task.await.unwrap_or_default();
    if windows.iter().any(|w| w.pid != my_pid as i64 && !w.title.trim().is_empty()) {
        state.lock().unwrap().capture_verified_ok = true;
    }

    let mut primary_label: Option<String> = None;

    for (idx, px, py, pw, ph, scale, bounds, display_id, data_url, img_w, img_h) in captured_monitors {
        let _ = (pw, ph);

        let local_windows: Vec<DetectedWindow> = windows
            .iter()
            .filter(|w| {
                let b = &w.bounds;
                b.x + b.width > bounds.x
                    && b.x < bounds.x + bounds.width
                    && b.y + b.height > bounds.y
                    && b.y < bounds.y + bounds.height
            })
            .filter_map(|w| {
                let lx = (w.bounds.x - bounds.x).max(0.0);
                let ly = (w.bounds.y - bounds.y).max(0.0);
                let lw = (w.bounds.width + (w.bounds.x - bounds.x).min(0.0))
                    .min(bounds.width - lx);
                let lh = (w.bounds.height + (w.bounds.y - bounds.y).min(0.0))
                    .min(bounds.height - ly);
                if lw >= 20.0 && lh >= 20.0 {
                    Some(DetectedWindow {
                        id: w.id,
                        owner: w.owner.clone(),
                        title: w.title.clone(),
                        pid: w.pid,
                        layer: w.layer,
                        bounds: Rect {
                            x: lx,
                            y: ly,
                            width: lw,
                            height: lh,
                        },
                    })
                } else {
                    None
                }
            })
            .collect();

        let payload = CaptureSessionPayload {
            session_id: session_id.clone(),
            display_id,
            display_bounds: bounds.clone(),
            scale_factor: scale,
            image_data_url: data_url,
            image_width: img_w,
            image_height: img_h,
            windows: local_windows,
            mode: mode.into(),
            settings: settings.clone(),
        };

        let key = format!("{session_id}:{display_id}");
        let label = format!("capture-{display_id}-{session_id}");
        {
            let mut g = state.lock().unwrap();
            g.capture_sessions.insert(key, payload);
            g.capture_labels.push(label.clone());
        }

        let is_primary = primary_mon
            .as_ref()
            .map(|pm| pm.position().x == px && pm.position().y == py)
            .unwrap_or(idx == 0);
        if is_primary || primary_label.is_none() {
            primary_label = Some(label.clone());
        }

        let url = format!("index.html#/capture?sessionId={session_id}&displayId={display_id}");
        let cap_builder = apply_low_memory_webview_flags(
            WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
                .decorations(false)
                .transparent(true)
                // On macOS keep hidden until first paint to avoid WKWebView white flash;
                // on Windows WebView2 transparent windows have no white flash and hidden
                // state can throttle initial painting/decoding.
                .visible(cfg!(target_os = "windows"))
                .resizable(false)
                .shadow(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .position(bounds.x, bounds.y)
                .inner_size(bounds.width, bounds.height)
                .focused(is_primary),
            false,
        );
        if let Ok(win) = cap_builder.build() {
            macos_ext::set_overlay_window_style(&win);
            #[cfg(target_os = "windows")]
            {
                let _ = win.set_position(tauri::PhysicalPosition::new(px, py));
                let _ = win.set_size(tauri::PhysicalSize::new(pw, ph));
            }
            #[cfg(not(target_os = "windows"))]
            {
                let _ = win.set_position(LogicalPosition::new(bounds.x, bounds.y));
                let _ = win.set_size(LogicalSize::new(bounds.width, bounds.height));
            }
        }
    }

    {
        let mut g = state.lock().unwrap();
        g.capture_primary_label = primary_label.clone();
    }

    // Safety fallback: if any capture overlay hasn't self-revealed after painting,
    // reveal cleanly (longer grace on Windows so WebView2 finishes cold-start paint first).
    let app_fb = app.clone();
    let expected_labels: Vec<String> = state.lock().unwrap().capture_labels.clone();
    let fallback_ms = if cfg!(target_os = "windows") { 1800 } else { 350 };
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(fallback_ms));
        for lbl in expected_labels {
            if let Some(w) = app_fb.get_webview_window(&lbl) {
                if !w.is_visible().unwrap_or(true) {
                    reveal_capture_overlay(&app_fb, &w);
                }
            }
        }
    });

    Ok(true)
}

pub fn reveal_capture_overlay(app: &AppHandle, window: &tauri::WebviewWindow) {
    let is_primary = app
        .state::<SharedState>()
        .lock()
        .unwrap()
        .capture_primary_label
        .as_deref()
        == Some(window.label());
    macos_ext::set_overlay_window_style(window);
    let _ = window.show();
    if is_primary {
        macos_ext::activate_app_steal_focus(app);
        let _ = window.set_focus();
    }
    crate::platform::remember_gpu_pid_later(app, window.label().to_string());
}

pub fn create_image_pin(
    app: &AppHandle,
    image_data_url: String,
    width: u32,
    height: u32,
    scale_factor: f64,
    x_opt: Option<f64>,
    y_opt: Option<f64>,
    source_app: Option<String>,
) -> String {
    let state = app.state::<SharedState>();
    let show_shadow = state.lock().unwrap().settings.default_pin_shadow;

    let logical_w = ((width as f64) / scale_factor.max(1.0)).round().max(80.0) as u32;
    let logical_h = ((height as f64) / scale_factor.max(1.0)).round().max(60.0) as u32;

    let (work_x, work_y, work_w, work_h) = primary_work_area(app);
    let max_w = work_w * 0.85;
    let max_h = work_h * 0.85;
    let mut init_zoom = 1.0_f64;
    if (logical_w as f64) > max_w || (logical_h as f64) > max_h {
        init_zoom = (max_w / logical_w as f64).min(max_h / logical_h as f64);
    }

    let win_w = ((logical_w as f64) * init_zoom).round().max(80.0);
    let win_h = ((logical_h as f64) * init_zoom).round().max(60.0);
    let x = x_opt.unwrap_or_else(|| work_x + (work_w - win_w) / 2.0);
    let y = y_opt.unwrap_or_else(|| work_y + (work_h - win_h) / 2.0);

    let id = generate_id("pin");
    let raw_bytes = data_url_to_bytes(&image_data_url).ok();
    let thumb = raw_bytes
        .as_ref()
        .map(|b| make_thumbnail_data_url(b, 180).0);

    // Store pinned PNG in a temp file served via snapyra-media://pins/<file> instead of
    // keeping multi-MB Base64 strings duplicated in Rust RAM + every pin:state-changed IPC.
    let (stream_url, image_file_path) = if let Some(ref bytes) = raw_bytes {
        let filename = format!("snapyra-pin-{id}.png");
        let tmp_path = std::env::temp_dir().join(&filename);
        if fs::write(&tmp_path, bytes).is_ok() {
            state
                .lock()
                .unwrap()
                .pin_files
                .insert(filename.clone(), tmp_path.clone());
            (pin_url_for_filename(&filename), Some(tmp_path))
        } else {
            (image_data_url, None)
        }
    } else {
        (image_data_url, None)
    };

    let payload = PinPayload {
        id: id.clone(),
        kind: "image".into(),
        group: PIN_GROUPS[0].into(),
        image_data_url: Some(stream_url),
        text_content: None,
        color_value: None,
        width: logical_w,
        height: logical_h,
        scale_factor,
        zoom: init_zoom,
        opacity: 1.0,
        rotation: 0,
        flip_x: false,
        flip_y: false,
        thumbnail_mode: false,
        click_through: false,
        show_shadow,
        created_at: now_ms(),
        source_app,
    };

    spawn_pin_window(app, payload, x, y, win_w, win_h, thumb, image_file_path);
    id
}

pub fn create_text_pin(app: &AppHandle, text: String) -> String {
    let show_shadow = app.state::<SharedState>().lock().unwrap().settings.default_pin_shadow;
    let lines: Vec<&str> = text.lines().collect();
    let longest = lines.iter().map(|l| l.chars().count()).max().unwrap_or(18).max(18);
    let win_w = (longest as f64 * 9.0 + 48.0).clamp(260.0, 560.0);
    let win_h = (lines.len().max(1) as f64 * 24.0 + 74.0).clamp(120.0, 440.0);
    let (wx, wy, ww, wh) = primary_work_area(app);
    let x = wx + (ww - win_w) / 2.0;
    let y = wy + (wh - win_h) / 2.0;

    let id = generate_id("pin");
    let payload = PinPayload {
        id: id.clone(),
        kind: "text".into(),
        group: PIN_GROUPS[0].into(),
        image_data_url: None,
        text_content: Some(text),
        color_value: None,
        width: win_w as u32,
        height: win_h as u32,
        scale_factor: 1.0,
        zoom: 1.0,
        opacity: 0.96,
        rotation: 0,
        flip_x: false,
        flip_y: false,
        thumbnail_mode: false,
        click_through: false,
        show_shadow,
        created_at: now_ms(),
        source_app: None,
    };

    spawn_pin_window(app, payload, x, y, win_w, win_h, None, None);
    id
}

pub fn create_color_pin(app: &AppHandle, color_hex: String) -> String {
    let show_shadow = app.state::<SharedState>().lock().unwrap().settings.default_pin_shadow;
    let win_w = 260.0;
    let win_h = 180.0;
    let (wx, wy, ww, wh) = primary_work_area(app);
    let x = wx + (ww - win_w) / 2.0;
    let y = wy + (wh - win_h) / 2.0;

    let id = generate_id("pin");
    let payload = PinPayload {
        id: id.clone(),
        kind: "color".into(),
        group: PIN_GROUPS[0].into(),
        image_data_url: None,
        text_content: None,
        color_value: Some(color_hex),
        width: win_w as u32,
        height: win_h as u32,
        scale_factor: 1.0,
        zoom: 1.0,
        opacity: 1.0,
        rotation: 0,
        flip_x: false,
        flip_y: false,
        thumbnail_mode: false,
        click_through: false,
        show_shadow,
        created_at: now_ms(),
        source_app: None,
    };

    spawn_pin_window(app, payload, x, y, win_w, win_h, None, None);
    id
}

pub fn create_pin_from_clipboard(app: &AppHandle) -> ClipboardPinResponse {
    let clip = read_clipboard(app);
    if clip.kind == "image" {
        if let Some(data_url) = clip.image_data_url {
            let w = clip.width.unwrap_or(400);
            let h = clip.height.unwrap_or(300);
            let (_, _, ww, _) = primary_work_area(app);
            let scale = if (w as f64) > ww { 2.0 } else { 1.0 };
            let id = create_image_pin(app, data_url, w, h, scale, None, None, None);
            return ClipboardPinResponse {
                created: true,
                kind: Some("image".into()),
                id: Some(id),
                reason: None,
            };
        }
    } else if clip.kind == "text" {
        if let Some(text) = clip.text {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                if let Some(hex) = parse_hex_or_rgb_color(trimmed) {
                    let id = create_color_pin(app, hex);
                    return ClipboardPinResponse {
                        created: true,
                        kind: Some("color".into()),
                        id: Some(id),
                        reason: None,
                    };
                }
                let id = create_text_pin(app, trimmed.to_string());
                return ClipboardPinResponse {
                    created: true,
                    kind: Some("text".into()),
                    id: Some(id),
                    reason: None,
                };
            }
        }
    }

    // Fallback: re-pin latest screenshot from history
    let latest = {
        let st = app.state::<SharedState>();
        let g = st.lock().unwrap();
        g.history
            .iter()
            .find(|i| i.media_type.as_deref().unwrap_or("image") == "image")
            .cloned()
    };
    if let Some(item) = latest {
        if let Ok(bytes) = fs::read(&item.file_path) {
            let data_url = crate::platform::bytes_to_data_url(&bytes, "image/png");
            let scale = if cfg!(target_os = "macos") { 2.0 } else { 1.0 };
            let id = create_image_pin(
                app,
                data_url,
                item.width,
                item.height,
                scale,
                None,
                None,
                item.source_app,
            );
            return ClipboardPinResponse {
                created: true,
                kind: Some("image".into()),
                id: Some(id),
                reason: None,
            };
        }
    }

    ClipboardPinResponse {
        created: false,
        kind: None,
        id: None,
        reason: Some("剪贴板为空，且暂无历史截图可贴图".into()),
    }
}

fn primary_work_area(app: &AppHandle) -> (f64, f64, f64, f64) {
    if let Ok(Some(mon)) = app.primary_monitor() {
        let s = mon.scale_factor();
        let p = mon.position();
        let sz = mon.size();
        return (
            (p.x as f64) / s,
            (p.y as f64) / s,
            (sz.width as f64) / s,
            (sz.height as f64) / s,
        );
    }
    (0.0, 0.0, 1440.0, 900.0)
}

fn spawn_pin_window(
    app: &AppHandle,
    payload: PinPayload,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    thumb: Option<String>,
    image_file_path: Option<PathBuf>,
) {
    let label = format!("pin-{}", payload.id);
    let pin_id = payload.id.clone();
    let opacity = payload.opacity;
    let show_shadow = payload.show_shadow;

    {
        let st = app.state::<SharedState>();
        let mut g = st.lock().unwrap();
        g.pins.insert(
            pin_id.clone(),
            ManagedPin {
                window_label: label.clone(),
                base_width: payload.width,
                base_height: payload.height,
                payload,
                visible: true,
                saved_bounds_before_thumb: None,
                thumbnail_data_url: thumb,
                image_file_path,
            },
        );
    }

    let url = format!("index.html#/pin?id={pin_id}");
    let pin_builder = apply_low_memory_webview_flags(
        WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
            .decorations(false)
            .transparent(true)
            .shadow(show_shadow)
            .resizable(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .position(x, y)
            .inner_size(w, h)
            .min_inner_size(56.0, 56.0),
        false,
    );
    if let Ok(win) = pin_builder.build() {
        crate::platform::remember_gpu_pid_later(app, label.clone());
        macos_ext::set_floating_window_style(&win, 1, show_shadow);
        if opacity < 0.999 {
            macos_ext::set_window_opacity(&win, opacity);
        }

        let app_c = app.clone();
        let id_c = pin_id.clone();
        win.on_window_event(move |ev| {
            if let tauri::WindowEvent::Destroyed = ev {
                let st = app_c.state::<SharedState>();
                let removed_file = {
                    let mut g = st.lock().unwrap();
                    let removed = g.pins.remove(&id_c);
                    if let Some(ref p) = removed.as_ref().and_then(|m| m.image_file_path.as_ref()) {
                        if let Some(fname) = p.file_name().and_then(|n| n.to_str()) {
                            g.pin_files.remove(fname);
                        }
                    }
                    removed.and_then(|m| m.image_file_path)
                };
                if let Some(path) = removed_file {
                    let _ = fs::remove_file(path);
                }
                emit_pins_updated(&app_c, &st);
                schedule_memory_trim();
            }
        });
    }

    let st = app.state::<SharedState>();
    emit_pins_updated(app, &st);
}

pub fn toggle_all_pins(app: &AppHandle) -> bool {
    let st = app.state::<SharedState>();
    let (new_hidden, labels) = {
        let mut g = st.lock().unwrap();
        if g.pins.is_empty() {
            return false;
        }
        g.all_pins_hidden = !g.all_pins_hidden;
        let hidden = g.all_pins_hidden;
        let mut list = Vec::new();
        for p in g.pins.values_mut() {
            p.visible = !hidden;
            list.push(p.window_label.clone());
        }
        (hidden, list)
    };

    for label in labels {
        if let Some(w) = app.get_webview_window(&label) {
            if new_hidden {
                let _ = w.hide();
            } else {
                let _ = w.show();
            }
        }
    }
    emit_pins_updated(app, &st);
    !new_hidden
}

pub fn disable_all_click_through(app: &AppHandle) {
    let st = app.state::<SharedState>();
    let targets: Vec<(String, PinPayload)> = {
        let mut g = st.lock().unwrap();
        let mut out = Vec::new();
        for p in g.pins.values_mut() {
            if p.payload.click_through {
                p.payload.click_through = false;
                out.push((p.window_label.clone(), p.payload.clone()));
            }
        }
        out
    };

    for (label, payload) in targets {
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.set_ignore_cursor_events(false);
            let _ = app.emit_to(&label, "pin:state-changed", &payload);
        }
    }
    emit_pins_updated(app, &st);
}

pub fn close_all_pins(app: &AppHandle) {
    let st = app.state::<SharedState>();
    let labels: Vec<String> = {
        let mut g = st.lock().unwrap();
        let list: Vec<String> = g.pins.values().map(|p| p.window_label.clone()).collect();
        g.pins.clear();
        list
    };
    for label in labels {
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.destroy();
        }
    }
    emit_pins_updated(app, &st);
}

pub fn show_pin_context_menu(app: &AppHandle, id: &str) {
    let st = app.state::<SharedState>();
    let Some((label, payload)) = st
        .lock()
        .unwrap()
        .pins
        .get(id)
        .map(|p| (p.window_label.clone(), p.payload.clone()))
    else {
        return;
    };

    let Some(win) = app.get_webview_window(&label) else {
        return;
    };

    let mut mb = MenuBuilder::new(app);
    if payload.kind == "image" {
        if let (Ok(m1), Ok(m2), Ok(s1), Ok(m3), Ok(m4), Ok(s2), Ok(m5), Ok(m6), Ok(m7)) = (
            MenuItemBuilder::with_id(format!("pin:{id}:copy"), "复制图片 (⌘C)").build(app),
            MenuItemBuilder::with_id(format!("pin:{id}:save"), "另存为图片 (⌘S)").build(app),
            PredefinedMenuItem::separator(app),
            MenuItemBuilder::with_id(format!("pin:{id}:annotate"), "在贴图上标注 (E)").build(app),
            MenuItemBuilder::with_id(format!("pin:{id}:ocr"), "OCR 识字 (O)").build(app),
            PredefinedMenuItem::separator(app),
            MenuItemBuilder::with_id(format!("pin:{id}:rotate"), "顺时针旋转 90° (R)").build(app),
            MenuItemBuilder::with_id(format!("pin:{id}:flipx"), "水平翻转 (H)").build(app),
            MenuItemBuilder::with_id(format!("pin:{id}:flipy"), "垂直翻转 (V)").build(app),
        ) {
            mb = mb
                .item(&m1)
                .item(&m2)
                .item(&s1)
                .item(&m3)
                .item(&m4)
                .item(&s2)
                .item(&m5)
                .item(&m6)
                .item(&m7);
        }
    } else if payload.kind == "text" {
        if let Ok(m1) = MenuItemBuilder::with_id(format!("pin:{id}:copy"), "复制文本").build(app) {
            mb = mb.item(&m1);
        }
    } else if payload.kind == "color" {
        let lbl = format!("复制色值 {}", payload.color_value.as_deref().unwrap_or(""));
        if let Ok(m1) = MenuItemBuilder::with_id(format!("pin:{id}:copy"), lbl).build(app) {
            mb = mb.item(&m1);
        }
    }

    // Opacity submenu
    let mut op_sub = SubmenuBuilder::new(app, "透明度");
    for pct in [100, 85, 70, 50, 30] {
        let checked = ((payload.opacity * 100.0).round() as i32 - pct).abs() <= 6;
        if let Ok(it) = CheckMenuItemBuilder::with_id(format!("pin:{id}:op:{pct}"), format!("{pct}%"))
            .checked(checked)
            .build(app)
        {
            op_sub = op_sub.item(&it);
        }
    }

    // Group submenu
    let mut grp_sub = SubmenuBuilder::new(app, "分组");
    for grp in PIN_GROUPS {
        if let Ok(it) = CheckMenuItemBuilder::with_id(format!("pin:{id}:grp:{grp}"), grp)
            .checked(payload.group == grp)
            .build(app)
        {
            grp_sub = grp_sub.item(&it);
        }
    }

    let thumb_label = if payload.thumbnail_mode {
        "还原尺寸 (双击)"
    } else {
        "缩略图模式 (双击)"
    };
    let shadow_label = if payload.show_shadow {
        "隐藏阴影"
    } else {
        "显示阴影"
    };
    let ct_label = if payload.click_through {
        "关闭鼠标穿透"
    } else {
        "开启鼠标穿透 (X)"
    };

    if let (
        Ok(sep),
        Ok(thumb_i),
        Ok(reset_i),
        Ok(op_m),
        Ok(grp_m),
        Ok(shadow_i),
        Ok(ct_i),
        Ok(sep2),
        Ok(close_i),
    ) = (
        PredefinedMenuItem::separator(app),
        MenuItemBuilder::with_id(format!("pin:{id}:thumb"), thumb_label).build(app),
        MenuItemBuilder::with_id(format!("pin:{id}:reset"), "重置缩放为 100%").build(app),
        op_sub.build(),
        grp_sub.build(),
        MenuItemBuilder::with_id(format!("pin:{id}:shadow"), shadow_label).build(app),
        MenuItemBuilder::with_id(format!("pin:{id}:ct"), ct_label).build(app),
        PredefinedMenuItem::separator(app),
        MenuItemBuilder::with_id(format!("pin:{id}:close"), "销毁此贴图 (Esc)").build(app),
    ) {
        mb = mb
            .item(&sep)
            .item(&thumb_i)
            .item(&reset_i)
            .item(&op_m)
            .item(&grp_m)
            .item(&shadow_i)
            .item(&ct_i)
            .item(&sep2)
            .item(&close_i);
    }

    if let Ok(menu) = mb.build() {
        let _ = win.popup_menu(&menu);
    }
}

pub fn handle_pin_menu_action(app: &AppHandle, event_id: &str) {
    let Some(rest) = event_id.strip_prefix("pin:") else {
        return;
    };
    let parts: Vec<&str> = rest.split(':').collect();
    if parts.len() < 2 {
        return;
    }
    let pin_id = parts[0].to_string();
    let action = parts[1];

    match action {
        "copy" => {
            let st = app.state::<SharedState>();
            let info = st.lock().unwrap().pins.get(&pin_id).map(|p| {
                (
                    p.payload.kind.clone(),
                    p.payload.image_data_url.clone(),
                    p.payload.text_content.clone(),
                    p.payload.color_value.clone(),
                    p.payload.scale_factor,
                )
            });
            let retina = st.lock().unwrap().settings.retina_export;
            if let Some((kind, img, text, color, sf)) = info {
                if kind == "image" {
                    if let Some(url) = img {
                        if let Ok(bytes) = data_url_to_bytes(&url) {
                            let _ = copy_image_bytes_to_clipboard(app, &bytes, sf, retina);
                        }
                    }
                } else if kind == "text" {
                    if let Some(t) = text {
                        copy_text_to_clipboard(&t);
                    }
                } else if kind == "color" {
                    if let Some(c) = color {
                        copy_text_to_clipboard(&c);
                    }
                }
            }
        }
        "save" => {
            let st = app.state::<SharedState>();
            let img_opt = st
                .lock()
                .unwrap()
                .pins
                .get(&pin_id)
                .and_then(|p| p.payload.image_data_url.clone());
            if let Some(url) = img_opt {
                if let Ok(bytes) = data_url_to_bytes(&url) {
                    let app_c = app.clone();
                    app.dialog()
                        .file()
                        .set_file_name(format!("Snapyra_Pin_{}.png", now_ms()))
                        .add_filter("PNG Image", &["png"])
                        .save_file(move |fp| {
                            let _ = &app_c;
                            if let Some(path) = fp.and_then(|p| p.into_path().ok()) {
                                let _ = fs::write(path, bytes);
                            }
                        });
                }
            }
        }
        "annotate" => {
            let label = format!("pin-{pin_id}");
            let _ = app.emit_to(&label, "pin:cmd-from-menu", "toggle-annotate");
        }
        "ocr" => {
            let label = format!("pin-{pin_id}");
            let _ = app.emit_to(&label, "pin:cmd-from-menu", "run-ocr");
        }
        "rotate" => {
            let cur = app
                .state::<SharedState>()
                .lock()
                .unwrap()
                .pins
                .get(&pin_id)
                .map(|p| p.payload.rotation)
                .unwrap_or(0);
            let patch = serde_json::json!({ "rotation": (cur + 90) % 360 });
            let _ = crate::commands::apply_pin_patch(app, &pin_id, patch);
        }
        "flipx" => {
            let cur = app
                .state::<SharedState>()
                .lock()
                .unwrap()
                .pins
                .get(&pin_id)
                .map(|p| p.payload.flip_x)
                .unwrap_or(false);
            let _ = crate::commands::apply_pin_patch(app, &pin_id, serde_json::json!({ "flipX": !cur }));
        }
        "flipy" => {
            let cur = app
                .state::<SharedState>()
                .lock()
                .unwrap()
                .pins
                .get(&pin_id)
                .map(|p| p.payload.flip_y)
                .unwrap_or(false);
            let _ = crate::commands::apply_pin_patch(app, &pin_id, serde_json::json!({ "flipY": !cur }));
        }
        "thumb" => {
            let _ = crate::commands::toggle_pin_thumbnail_inner(app, &pin_id);
        }
        "reset" => {
            let _ = crate::commands::set_pin_zoom_inner(app, &pin_id, 1.0);
        }
        "op" if parts.len() >= 3 => {
            if let Ok(pct) = parts[2].parse::<f64>() {
                let _ = crate::commands::set_pin_opacity_inner(app, &pin_id, pct / 100.0);
            }
        }
        "grp" if parts.len() >= 3 => {
            let _ = crate::commands::apply_pin_patch(app, &pin_id, serde_json::json!({ "group": parts[2] }));
        }
        "shadow" => {
            let cur = app
                .state::<SharedState>()
                .lock()
                .unwrap()
                .pins
                .get(&pin_id)
                .map(|p| p.payload.show_shadow)
                .unwrap_or(true);
            let _ = crate::commands::apply_pin_patch(app, &pin_id, serde_json::json!({ "showShadow": !cur }));
        }
        "ct" => {
            let _ = crate::commands::toggle_pin_click_through_inner(app, &pin_id, None);
        }
        "close" => {
            crate::commands::close_pin_inner(app, &pin_id);
        }
        _ => {}
    }
}

pub fn register_all_shortcuts(app: &AppHandle) {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();

    let state = app.state::<SharedState>();
    let cfg = state.lock().unwrap().settings.shortcuts.clone();

    let entries: Vec<(&str, String)> = vec![
        ("capture", cfg.capture),
        ("captureAlt", cfg.capture_alt),
        ("record", cfg.record),
        ("pin", cfg.pin),
        ("pinAlt", cfg.pin_alt),
        ("quickOcr", cfg.quick_ocr),
        ("toggleAllPins", cfg.toggle_all_pins),
        ("openDashboard", cfg.open_dashboard),
    ];

    let mut seen = HashSet::new();
    let mut statuses = Vec::new();

    for (key, raw_accel) in entries {
        let accel = raw_accel.trim().to_string();
        if accel.is_empty() {
            statuses.push(ShortcutStatus {
                key: key.into(),
                accelerator: String::new(),
                registered: false,
            });
            continue;
        }
        let lower = accel.to_lowercase();
        if seen.contains(&lower) {
            statuses.push(ShortcutStatus {
                key: key.into(),
                accelerator: accel,
                registered: true,
            });
            continue;
        }
        seen.insert(lower);

        let tauri_accel = accel.replace("CommandOrControl", "CmdOrCtrl");
        let parsed: Result<Shortcut, _> = tauri_accel.parse();
        let ok = if let Ok(sc) = parsed {
            let action_key = key.to_string();
            gs.on_shortcut(sc, move |app_h, _sc, event| {
                if event.state != ShortcutState::Pressed {
                    return;
                }
                let app_c = app_h.clone();
                match action_key.as_str() {
                    "capture" | "captureAlt" => {
                        tauri::async_runtime::spawn(async move {
                            let _ = start_capture(&app_c, "standard", false).await;
                        });
                    }
                    "record" => {
                        tauri::async_runtime::spawn(async move {
                            let _ = start_capture(&app_c, "record", false).await;
                        });
                    }
                    "quickOcr" => {
                        tauri::async_runtime::spawn(async move {
                            let _ = start_capture(&app_c, "ocr", false).await;
                        });
                    }
                    "pin" | "pinAlt" => {
                        tauri::async_runtime::spawn(async move {
                            let _ = create_pin_from_clipboard(&app_c);
                        });
                    }
                    "toggleAllPins" => {
                        tauri::async_runtime::spawn(async move {
                            toggle_all_pins(&app_c);
                        });
                    }
                    "openDashboard" => {
                        tauri::async_runtime::spawn(async move {
                            open_dashboard(&app_c);
                        });
                    }
                    _ => {}
                }
            })
            .is_ok()
        } else {
            false
        };

        statuses.push(ShortcutStatus {
            key: key.into(),
            accelerator: accel,
            registered: ok,
        });
    }

    state.lock().unwrap().shortcut_statuses = statuses;
}

pub fn maybe_auto_save_image(settings: &AppSettings, png_bytes: &[u8]) {
    if !settings.auto_save_enabled || settings.auto_save_dir.is_empty() {
        return;
    }
    let dir = PathBuf::from(&settings.auto_save_dir);
    let _ = fs::create_dir_all(&dir);
    let ext = if settings.default_image_format == "jpg" {
        "jpg"
    } else {
        "png"
    };
    let target = dir.join(format!("Snapyra_{}.{ext}", now_ms()));
    if ext == "jpg" {
        if let Ok(img) = image::load_from_memory(png_bytes) {
            let _ = img.to_rgb8().save(&target);
            return;
        }
    }
    let _ = fs::write(target, png_bytes);
}
