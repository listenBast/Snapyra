use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::macos_ext;
use crate::platform::{
    bytes_to_data_url, check_permission, convert_video_to_gif, copy_file_to_clipboard,
    copy_image_bytes_to_clipboard, copy_text_to_clipboard, data_url_to_bytes,
    make_thumbnail_data_url, now_ms, open_external_url, open_privacy_settings,
    pin_url_for_filename, play_shutter_sound, recognize_text, resolve_helper_path,
    reveal_in_folder,
};
use crate::state::{emit_history_updated, emit_pins_updated, SharedState};
use crate::types::{
    AppSettings, CaptureCopyPayload, CapturePinPayload, CaptureSessionPayload,
    ClipboardPinResponse, CreateImagePinParams, GifSaveResponse, HistoryItem, OcrResult,
    PinCreatedResponse, PinPayload, PinSummary, RecordingLiveState, RecordingResult, Rect,
    SaveResponse, ScrollCaptureLiveState, StartRecordingOptions, StartScrollCaptureOptions,
    SystemInfo, UpdateCheckResult,
};
use crate::windows_mgr::{
    apply_autostart, apply_theme, close_all_captures, create_image_pin, create_pin_from_clipboard,
    finish_destroy_captures, maybe_auto_save_image, open_dashboard, register_all_shortcuts,
    resolve_theme, reveal_capture_overlay, show_pin_context_menu, start_capture,
    sync_dock_visibility, take_and_hide_captures, toggle_all_pins,
};

// ---------------- Capture ----------------

#[tauri::command]
pub async fn capture_start(
    app: AppHandle,
    mode: String,
    hide_dashboard: bool,
) -> Result<bool, String> {
    start_capture(&app, &mode, hide_dashboard).await
}

#[tauri::command]
pub fn capture_session_ready(
    state: State<SharedState>,
    session_id: String,
    display_id: u32,
) -> Option<CaptureSessionPayload> {
    let key = format!("{session_id}:{display_id}");
    state.lock().unwrap().capture_sessions.get(&key).cloned()
}

#[tauri::command]
pub async fn capture_complete_copy(
    app: AppHandle,
    state: State<'_, SharedState>,
    payload: CaptureCopyPayload,
) -> Result<bool, String> {
    let bytes = data_url_to_bytes(&payload.image_data_url)?;
    let settings = state.lock().unwrap().settings.clone();
    let app_c = app.clone();
    let bytes_c = bytes.clone();
    let sf = payload.scale_factor;
    let retina = settings.retina_export;
    tauri::async_runtime::spawn_blocking(move || copy_image_bytes_to_clipboard(&app_c, &bytes_c, sf, retina))
        .await
        .map_err(|e| e.to_string())??;
    if settings.play_sound {
        play_shutter_sound();
    }
    maybe_auto_save_image(&settings, &bytes);
    {
        let mut g = state.lock().unwrap();
        g.add_image_history(&bytes, "copy", payload.source_app, payload.ocr_text);
    }
    emit_history_updated(&app, &state);
    close_all_captures(&app);
    Ok(true)
}

#[tauri::command]
pub async fn capture_complete_save(
    app: AppHandle,
    state: State<'_, SharedState>,
    payload: CaptureCopyPayload,
) -> Result<SaveResponse, String> {
    let bytes = data_url_to_bytes(&payload.image_data_url)?;
    let settings = state.lock().unwrap().settings.clone();
    close_all_captures(&app);

    let ext = if settings.default_image_format == "jpg" {
        "jpg"
    } else {
        "png"
    };
    let default_name = format!("Snapyra_{}.{ext}", now_ms());

    let (tx, rx) = std::sync::mpsc::channel();
    let mut dlg = app
        .dialog()
        .file()
        .set_file_name(&default_name)
        .add_filter("PNG Image", &["png"])
        .add_filter("JPEG Image", &["jpg", "jpeg"]);
    if !settings.auto_save_dir.is_empty() {
        let dir = PathBuf::from(&settings.auto_save_dir);
        if dir.exists() {
            dlg = dlg.set_directory(dir);
        }
    }
    dlg.save_file(move |p| {
        let _ = tx.send(p.and_then(|fp| fp.into_path().ok()));
    });

    let chosen = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .ok()
        .flatten();
    let Some(file_path) = chosen else {
        return Ok(SaveResponse {
            saved: false,
            file_path: None,
        });
    };

    let is_jpg = file_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("jpg") || e.eq_ignore_ascii_case("jpeg"))
        .unwrap_or(false);

    if is_jpg {
        if let Ok(img) = image::load_from_memory(&bytes) {
            img.to_rgb8().save(&file_path).map_err(|e| e.to_string())?;
        } else {
            fs::write(&file_path, &bytes).map_err(|e| e.to_string())?;
        }
    } else {
        fs::write(&file_path, &bytes).map_err(|e| e.to_string())?;
    }

    if settings.play_sound {
        play_shutter_sound();
    }
    {
        let mut g = state.lock().unwrap();
        g.add_image_history(&bytes, "save", payload.source_app, payload.ocr_text);
    }
    emit_history_updated(&app, &state);

    Ok(SaveResponse {
        saved: true,
        file_path: Some(file_path.to_string_lossy().to_string()),
    })
}

#[tauri::command]
pub async fn capture_complete_pin(
    app: AppHandle,
    state: State<'_, SharedState>,
    payload: CapturePinPayload,
) -> Result<PinCreatedResponse, String> {
    let bytes = data_url_to_bytes(&payload.image_data_url)?;
    let settings = state.lock().unwrap().settings.clone();
    let (cap_labels, cap_files) = take_and_hide_captures(&app);

    if settings.play_sound {
        play_shutter_sound();
    }
    maybe_auto_save_image(&settings, &bytes);
    {
        let mut g = state.lock().unwrap();
        g.add_image_history(
            &bytes,
            "pin",
            payload.source_app.clone(),
            payload.ocr_text,
        );
    }
    emit_history_updated(&app, &state);

    let pin_id = create_image_pin(
        &app,
        payload.image_data_url,
        payload.width,
        payload.height,
        payload.scale_factor,
        Some(payload.screen_x),
        Some(payload.screen_y),
        payload.source_app,
    );
    finish_destroy_captures(&app, cap_labels, cap_files);
    Ok(PinCreatedResponse { pin_id })
}

#[tauri::command]
pub async fn capture_run_ocr(
    app: AppHandle,
    state: State<'_, SharedState>,
    image_data_url: String,
) -> Result<OcrResult, String> {
    let bytes = if image_data_url.starts_with("snapyra-media://pins/")
        || image_data_url.starts_with("http://snapyra-media.localhost/pins/")
    {
        let clean = image_data_url.split('?').next().unwrap_or(&image_data_url);
        let fname = std::path::Path::new(clean)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("");
        let path_opt = state.lock().unwrap().pin_files.get(fname).cloned();
        let path = path_opt.ok_or_else(|| "贴图文件已失效".to_string())?;
        fs::read(&path).map_err(|e| format!("读取贴图失败: {e}"))?
    } else {
        data_url_to_bytes(&image_data_url)?
    };
    tauri::async_runtime::spawn_blocking(move || recognize_text(&app, &bytes))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn capture_copy_text(app: AppHandle, text: String, close_capture: bool) -> bool {
    let _ = tauri::async_runtime::spawn_blocking(move || copy_text_to_clipboard(&text)).await;
    if close_capture {
        close_all_captures(&app);
    }
    true
}

#[tauri::command]
pub fn capture_open_url(url: String) -> bool {
    open_external_url(&url)
}

#[tauri::command]
pub async fn capture_overlay_ready(app: AppHandle, window: tauri::WebviewWindow) {
    reveal_capture_overlay(&app, &window);
}

#[tauri::command]
pub async fn capture_cancel(app: AppHandle) -> bool {
    close_all_captures(&app);
    true
}

// ---------------- Screen Recording ----------------

#[tauri::command]
pub async fn record_start(app: AppHandle, opts: StartRecordingOptions) -> Result<bool, String> {
    let (cap_labels, cap_files) = take_and_hide_captures(&app);
    crate::recording::start_recording(&app, opts, Some((cap_labels, cap_files))).await
}

#[tauri::command]
pub fn record_pause(app: AppHandle) -> bool {
    crate::recording::pause_recording(&app);
    true
}

#[tauri::command]
pub fn record_resume(app: AppHandle) -> bool {
    crate::recording::resume_recording(&app);
    true
}

#[tauri::command]
pub async fn record_stop(app: AppHandle) -> Option<RecordingResult> {
    crate::recording::stop_recording(&app).await
}

#[tauri::command]
pub async fn record_cancel(app: AppHandle) -> bool {
    crate::recording::cancel_recording(&app);
    true
}

#[tauri::command]
pub fn record_get_state(state: State<SharedState>) -> Option<RecordingLiveState> {
    state
        .lock()
        .unwrap()
        .recording
        .as_ref()
        .map(|r| r.live_state.clone())
}

#[tauri::command]
pub fn record_hud_move_by(app: AppHandle, dx: f64, dy: f64) {
    crate::recording::move_hud_by(&app, dx, dy);
}

// ---------------- Scrolling Long Screenshot ----------------

#[tauri::command]
pub async fn scroll_start(
    app: AppHandle,
    opts: StartScrollCaptureOptions,
) -> Result<bool, String> {
    let (cap_labels, cap_files) = take_and_hide_captures(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let res = crate::scroll_capture::start_scroll_capture(&app, opts);
        finish_destroy_captures(&app, cap_labels, cap_files);
        res
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scroll_finish(app: AppHandle, action: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::scroll_capture::finish_scroll_capture(&app, &action)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scroll_cancel(app: AppHandle) -> bool {
    crate::scroll_capture::cancel_scroll_capture(&app);
    true
}

#[tauri::command]
pub fn scroll_get_state(state: State<SharedState>) -> Option<ScrollCaptureLiveState> {
    state
        .lock()
        .unwrap()
        .scroll_capture
        .as_ref()
        .map(|s| s.live_state.clone())
}

#[tauri::command]
pub fn scroll_hud_move_by(app: AppHandle, dx: f64, dy: f64) {
    crate::scroll_capture::move_scroll_hud_by(&app, dx, dy);
}

#[tauri::command]
pub fn record_preview_get(state: State<SharedState>, id: String) -> Option<RecordingResult> {
    state.lock().unwrap().recording_previews.get(&id).cloned()
}

#[tauri::command]
pub fn record_copy_file(app: AppHandle, file_path: String) -> bool {
    copy_file_to_clipboard(&app, &file_path)
}

#[tauri::command]
pub async fn record_save_as(
    app: AppHandle,
    state: State<'_, SharedState>,
    file_path: String,
    format: String,
) -> Result<SaveResponse, String> {
    let src = PathBuf::from(&file_path);
    if !src.exists() {
        return Ok(SaveResponse {
            saved: false,
            file_path: None,
        });
    }
    let dir = state.lock().unwrap().settings.auto_save_dir.clone();
    let default_name = format!("Snapyra_Rec_{}.{format}", now_ms());
    let (tx, rx) = std::sync::mpsc::channel();
    let mut dlg = app.dialog().file().set_file_name(&default_name);
    if format == "gif" {
        dlg = dlg.add_filter("GIF Image", &["gif"]);
    } else {
        dlg = dlg.add_filter("MP4 Video", &["mp4"]);
    }
    if !dir.is_empty() && PathBuf::from(&dir).exists() {
        dlg = dlg.set_directory(PathBuf::from(&dir));
    }
    dlg.save_file(move |p| {
        let _ = tx.send(p.and_then(|fp| fp.into_path().ok()));
    });

    let chosen = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .ok()
        .flatten();
    if let Some(target) = chosen {
        fs::copy(&src, &target).map_err(|e| e.to_string())?;
        return Ok(SaveResponse {
            saved: true,
            file_path: Some(target.to_string_lossy().to_string()),
        });
    }
    Ok(SaveResponse {
        saved: false,
        file_path: None,
    })
}

#[tauri::command]
pub async fn record_export_gif(
    app: AppHandle,
    state: State<'_, SharedState>,
    mp4_path: String,
) -> Result<GifSaveResponse, String> {
    if !PathBuf::from(&mp4_path).exists() {
        return Ok(GifSaveResponse {
            saved: false,
            file_path: None,
            size_bytes: None,
        });
    }
    let dir = state.lock().unwrap().settings.auto_save_dir.clone();
    let default_name = format!("Snapyra_{}.gif", now_ms());
    let (tx, rx) = std::sync::mpsc::channel();
    let mut dlg = app
        .dialog()
        .file()
        .set_file_name(&default_name)
        .add_filter("GIF Image", &["gif"]);
    if !dir.is_empty() && PathBuf::from(&dir).exists() {
        dlg = dlg.set_directory(PathBuf::from(&dir));
    }
    dlg.save_file(move |p| {
        let _ = tx.send(p.and_then(|fp| fp.into_path().ok()));
    });

    let Some(target) = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .ok()
        .flatten()
    else {
        return Ok(GifSaveResponse {
            saved: false,
            file_path: None,
            size_bytes: None,
        });
    };

    let target_str = target.to_string_lossy().to_string();
    let app_c = app.clone();
    let (out_path, size_bytes) =
        tauri::async_runtime::spawn_blocking(move || convert_video_to_gif(&app_c, &mp4_path, &target_str, 12))
            .await
            .map_err(|e| e.to_string())??;

    Ok(GifSaveResponse {
        saved: true,
        file_path: Some(out_path),
        size_bytes: Some(size_bytes),
    })
}

#[tauri::command]
pub fn record_reveal_file(file_path: String) -> bool {
    reveal_in_folder(&file_path)
}

#[tauri::command]
pub async fn record_delete(app: AppHandle, id: String) -> bool {
    let state = app.state::<SharedState>();
    let label = format!("rec-preview-{id}");
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.destroy();
    }
    let removed = {
        let mut g = state.lock().unwrap();
        g.recording_previews.remove(&id);
        if let Some(pos) = g.history.iter().position(|i| i.id == id) {
            let item = g.history.remove(pos);
            g.remove_history_files(&item);
            g.save_history();
            true
        } else {
            false
        }
    };
    if removed {
        emit_history_updated(&app, &state);
    }
    removed
}

// ---------------- Pins ----------------

#[tauri::command]
pub async fn pin_create_from_clipboard(app: AppHandle) -> ClipboardPinResponse {
    create_pin_from_clipboard(&app)
}

#[tauri::command]
pub async fn pin_create_from_image(app: AppHandle, params: CreateImagePinParams) -> PinCreatedResponse {
    let pin_id = create_image_pin(
        &app,
        params.image_data_url,
        params.width,
        params.height,
        params.scale_factor.unwrap_or(1.0),
        None,
        None,
        params.source_app,
    );
    PinCreatedResponse { pin_id }
}

#[tauri::command]
pub fn pin_get_payload(state: State<SharedState>, id: String) -> Option<PinPayload> {
    state.lock().unwrap().pins.get(&id).map(|p| p.payload.clone())
}

#[tauri::command]
pub fn pin_update_image(
    app: AppHandle,
    state: State<SharedState>,
    id: String,
    image_data_url: String,
) -> Option<PinPayload> {
    let raw_bytes = data_url_to_bytes(&image_data_url).ok();
    let thumb = raw_bytes
        .as_ref()
        .map(|b| make_thumbnail_data_url(b, 180).0);

    let updated = {
        let mut g = state.lock().unwrap();
        let existing_path = g.pins.get(&id).and_then(|p| p.image_file_path.clone());
        let next_url = if let Some(ref bytes) = raw_bytes {
            let filename = format!("snapyra-pin-{id}.png");
            let file_path = existing_path.unwrap_or_else(|| std::env::temp_dir().join(&filename));
            if fs::write(&file_path, bytes).is_ok() {
                g.pin_files.insert(filename.clone(), file_path.clone());
                if let Some(pin) = g.pins.get_mut(&id) {
                    pin.image_file_path = Some(file_path);
                }
                format!("{}?v={}", pin_url_for_filename(&filename), now_ms())
            } else {
                image_data_url
            }
        } else {
            image_data_url
        };
        if let Some(pin) = g.pins.get_mut(&id) {
            pin.payload.image_data_url = Some(next_url);
            if thumb.is_some() {
                pin.thumbnail_data_url = thumb;
            }
            Some((pin.window_label.clone(), pin.payload.clone()))
        } else {
            None
        }
    };

    if let Some((label, payload)) = updated {
        let _ = app.emit_to(&label, "pin:state-changed", &payload);
        emit_pins_updated(&app, &state);
        Some(payload)
    } else {
        None
    }
}

#[tauri::command]
pub async fn pin_copy_image(app: AppHandle, id: String) -> bool {
    let state = app.state::<SharedState>();
    let (file_opt, img_opt, sf, retina) = {
        let g = state.lock().unwrap();
        let p = g.pins.get(&id);
        (
            p.and_then(|x| x.image_file_path.clone()),
            p.and_then(|x| x.payload.image_data_url.clone()),
            p.map(|x| x.payload.scale_factor).unwrap_or(1.0),
            g.settings.retina_export,
        )
    };
    if let Some(path) = file_opt {
        if let Ok(bytes) = fs::read(&path) {
            return copy_image_bytes_to_clipboard(&app, &bytes, sf, retina).is_ok();
        }
    }
    if let Some(url) = img_opt {
        if let Ok(bytes) = data_url_to_bytes(&url) {
            return copy_image_bytes_to_clipboard(&app, &bytes, sf, retina).is_ok();
        }
    }
    false
}

#[tauri::command]
pub fn pin_move_by(app: AppHandle, state: State<SharedState>, id: String, dx: f64, dy: f64) {
    let label_opt = state
        .lock()
        .unwrap()
        .pins
        .get(&id)
        .map(|p| p.window_label.clone());
    if let Some(label) = label_opt {
        if let Some(win) = app.get_webview_window(&label) {
            if let (Ok(pos), Ok(scale)) = (win.outer_position(), win.scale_factor()) {
                let lx = (pos.x as f64) / scale + dx;
                let ly = (pos.y as f64) / scale + dy;
                let _ = win.set_position(LogicalPosition::new(lx, ly));
            }
        }
    }
}

pub fn set_pin_zoom_inner(app: &AppHandle, id: &str, zoom: f64) -> Option<PinPayload> {
    let state = app.state::<SharedState>();
    let (label, payload, ref_w, ref_h) = {
        let mut g = state.lock().unwrap();
        let pin = g.pins.get_mut(id)?;
        if pin.payload.thumbnail_mode {
            return None;
        }
        let clamped = zoom.clamp(0.2, 5.0);
        pin.payload.zoom = (clamped * 1000.0).round() / 1000.0;
        let rot90 = (pin.payload.rotation % 180).abs() == 90;
        let rw = if rot90 { pin.base_height } else { pin.base_width } as f64;
        let rh = if rot90 { pin.base_width } else { pin.base_height } as f64;
        (pin.window_label.clone(), pin.payload.clone(), rw, rh)
    };

    if let Some(win) = app.get_webview_window(&label) {
        if let (Ok(pos), Ok(sz), Ok(scale)) =
            (win.outer_position(), win.inner_size(), win.scale_factor())
        {
            let cur_x = (pos.x as f64) / scale;
            let cur_y = (pos.y as f64) / scale;
            let cur_w = (sz.width as f64) / scale;
            let cur_h = (sz.height as f64) / scale;
            let nw = (ref_w * payload.zoom).round().max(64.0);
            let nh = (ref_h * payload.zoom).round().max(48.0);
            let cx = cur_x + cur_w / 2.0;
            let cy = cur_y + cur_h / 2.0;
            let _ = win.set_size(LogicalSize::new(nw, nh));
            let _ = win.set_position(LogicalPosition::new(cx - nw / 2.0, cy - nh / 2.0));
        }
    }

    let _ = app.emit_to(&label, "pin:state-changed", &payload);
    emit_pins_updated(app, &state);
    Some(payload)
}

#[tauri::command]
pub fn pin_set_zoom(app: AppHandle, id: String, zoom: f64) -> Option<PinPayload> {
    set_pin_zoom_inner(&app, &id, zoom)
}

pub fn set_pin_opacity_inner(app: &AppHandle, id: &str, opacity: f64) -> Option<PinPayload> {
    let state = app.state::<SharedState>();
    let (label, payload) = {
        let mut g = state.lock().unwrap();
        let pin = g.pins.get_mut(id)?;
        let clamped = (opacity.clamp(0.15, 1.0) * 100.0).round() / 100.0;
        pin.payload.opacity = clamped;
        (pin.window_label.clone(), pin.payload.clone())
    };
    if let Some(win) = app.get_webview_window(&label) {
        macos_ext::set_window_opacity(&win, payload.opacity);
    }
    let _ = app.emit_to(&label, "pin:state-changed", &payload);
    emit_pins_updated(app, &state);
    Some(payload)
}

#[tauri::command]
pub fn pin_set_opacity(app: AppHandle, id: String, opacity: f64) -> Option<PinPayload> {
    set_pin_opacity_inner(&app, &id, opacity)
}

pub fn toggle_pin_thumbnail_inner(app: &AppHandle, id: &str) -> Option<PinPayload> {
    let state = app.state::<SharedState>();
    let label = state.lock().unwrap().pins.get(id)?.window_label.clone();
    let win = app.get_webview_window(&label)?;
    let scale = win.scale_factor().unwrap_or(1.0);
    let pos = win.outer_position().ok()?;
    let sz = win.inner_size().ok()?;
    let cur_rect = Rect {
        x: (pos.x as f64) / scale,
        y: (pos.y as f64) / scale,
        width: (sz.width as f64) / scale,
        height: (sz.height as f64) / scale,
    };

    let (payload, target_w, target_h) = {
        let mut g = state.lock().unwrap();
        let pin = g.pins.get_mut(id)?;
        if !pin.payload.thumbnail_mode {
            pin.saved_bounds_before_thumb = Some(cur_rect);
            pin.payload.thumbnail_mode = true;
            (pin.payload.clone(), 76.0, 76.0)
        } else {
            pin.payload.thumbnail_mode = false;
            let prev = pin.saved_bounds_before_thumb.take();
            let w = prev
                .as_ref()
                .map(|r| r.width)
                .unwrap_or_else(|| (pin.base_width as f64) * pin.payload.zoom);
            let h = prev
                .as_ref()
                .map(|r| r.height)
                .unwrap_or_else(|| (pin.base_height as f64) * pin.payload.zoom);
            (pin.payload.clone(), w, h)
        }
    };

    let _ = win.set_size(LogicalSize::new(target_w, target_h));
    let _ = app.emit_to(&label, "pin:state-changed", &payload);
    emit_pins_updated(app, &state);
    Some(payload)
}

#[tauri::command]
pub fn pin_toggle_thumbnail(app: AppHandle, id: String) -> Option<PinPayload> {
    toggle_pin_thumbnail_inner(&app, &id)
}

pub fn toggle_pin_click_through_inner(
    app: &AppHandle,
    id: &str,
    force: Option<bool>,
) -> Option<PinPayload> {
    let state = app.state::<SharedState>();
    let (label, payload) = {
        let mut g = state.lock().unwrap();
        let pin = g.pins.get_mut(id)?;
        let next = force.unwrap_or(!pin.payload.click_through);
        pin.payload.click_through = next;
        (pin.window_label.clone(), pin.payload.clone())
    };
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.set_ignore_cursor_events(payload.click_through);
    }
    let _ = app.emit_to(&label, "pin:state-changed", &payload);
    emit_pins_updated(app, &state);
    Some(payload)
}

#[tauri::command]
pub fn pin_toggle_click_through(
    app: AppHandle,
    id: String,
    force: Option<bool>,
) -> Option<PinPayload> {
    toggle_pin_click_through_inner(&app, &id, force)
}

pub fn apply_pin_patch(
    app: &AppHandle,
    id: &str,
    patch: serde_json::Value,
) -> Option<PinPayload> {
    let state = app.state::<SharedState>();
    let (label, payload, swapped_90, shadow_changed) = {
        let mut g = state.lock().unwrap();
        let pin = g.pins.get_mut(id)?;
        let prev_90 = (pin.payload.rotation % 180).abs() == 90;
        let mut shadow_upd: Option<bool> = None;

        if let Some(obj) = patch.as_object() {
            if let Some(v) = obj.get("rotation").and_then(|x| x.as_i64()) {
                pin.payload.rotation = v as i32;
            }
            if let Some(v) = obj.get("flipX").and_then(|x| x.as_bool()) {
                pin.payload.flip_x = v;
            }
            if let Some(v) = obj.get("flipY").and_then(|x| x.as_bool()) {
                pin.payload.flip_y = v;
            }
            if let Some(v) = obj.get("group").and_then(|x| x.as_str()) {
                pin.payload.group = v.to_string();
            }
            if let Some(v) = obj.get("showShadow").and_then(|x| x.as_bool()) {
                pin.payload.show_shadow = v;
                shadow_upd = Some(v);
            }
        }
        let next_90 = (pin.payload.rotation % 180).abs() == 90;
        (
            pin.window_label.clone(),
            pin.payload.clone(),
            prev_90 != next_90 && !pin.payload.thumbnail_mode,
            shadow_upd,
        )
    };

    if let Some(win) = app.get_webview_window(&label) {
        if swapped_90 {
            if let (Ok(pos), Ok(sz), Ok(scale)) =
                (win.outer_position(), win.inner_size(), win.scale_factor())
            {
                let x = (pos.x as f64) / scale;
                let y = (pos.y as f64) / scale;
                let w = (sz.width as f64) / scale;
                let h = (sz.height as f64) / scale;
                let cx = x + w / 2.0;
                let cy = y + h / 2.0;
                let _ = win.set_size(LogicalSize::new(h, w));
                let _ = win.set_position(LogicalPosition::new(cx - h / 2.0, cy - w / 2.0));
            }
        }
        if let Some(sh) = shadow_changed {
            macos_ext::set_window_shadow(&win, sh);
        }
    }

    let _ = app.emit_to(&label, "pin:state-changed", &payload);
    emit_pins_updated(app, &state);
    Some(payload)
}

#[tauri::command]
pub fn pin_update_state(
    app: AppHandle,
    id: String,
    patch: serde_json::Value,
) -> Option<PinPayload> {
    apply_pin_patch(&app, &id, patch)
}

#[tauri::command]
pub fn pin_show_context_menu(app: AppHandle, id: String) {
    show_pin_context_menu(&app, &id);
}

pub fn close_pin_inner(app: &AppHandle, id: &str) {
    let state = app.state::<SharedState>();
    let label_opt = state
        .lock()
        .unwrap()
        .pins
        .remove(id)
        .map(|p| p.window_label);
    if let Some(label) = label_opt {
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.destroy();
        }
    }
    emit_pins_updated(app, &state);
}

#[tauri::command]
pub async fn pin_close(app: AppHandle, id: String) -> bool {
    close_pin_inner(&app, &id);
    true
}

#[tauri::command]
pub fn pin_list(state: State<SharedState>) -> Vec<PinSummary> {
    state.lock().unwrap().pin_summaries()
}

#[tauri::command]
pub async fn pin_focus(app: AppHandle, id: String) -> bool {
    let state = app.state::<SharedState>();
    let label_opt = {
        let mut g = state.lock().unwrap();
        if let Some(p) = g.pins.get_mut(&id) {
            p.visible = true;
            Some(p.window_label.clone())
        } else {
            None
        }
    };
    if let Some(label) = label_opt {
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.show();
            let _ = w.set_focus();
        }
        emit_pins_updated(&app, &state);
        return true;
    }
    false
}

#[tauri::command]
pub async fn pin_toggle_all(app: AppHandle) -> bool {
    toggle_all_pins(&app)
}

#[tauri::command]
pub async fn pin_close_all(app: AppHandle) -> bool {
    crate::windows_mgr::close_all_pins(&app);
    true
}

// ---------------- History ----------------

#[tauri::command]
pub fn history_list(state: State<SharedState>) -> Vec<HistoryItem> {
    state.lock().unwrap().history.clone()
}

#[tauri::command]
pub fn history_get_image(state: State<SharedState>, id: String) -> Option<String> {
    let fp = state
        .lock()
        .unwrap()
        .history
        .iter()
        .find(|i| i.id == id)
        .map(|i| i.file_path.clone())?;
    let bytes = fs::read(fp).ok()?;
    Some(bytes_to_data_url(&bytes, "image/png"))
}

#[tauri::command]
pub fn history_delete(app: AppHandle, state: State<SharedState>, id: String) -> bool {
    let removed = {
        let mut g = state.lock().unwrap();
        if let Some(pos) = g.history.iter().position(|i| i.id == id) {
            let item = g.history.remove(pos);
            g.remove_history_files(&item);
            g.save_history();
            true
        } else {
            false
        }
    };
    if removed {
        emit_history_updated(&app, &state);
    }
    removed
}

#[tauri::command]
pub fn history_clear(app: AppHandle, state: State<SharedState>) -> bool {
    {
        let mut g = state.lock().unwrap();
        let items: Vec<HistoryItem> = g.history.drain(..).collect();
        for item in &items {
            g.remove_history_files(item);
        }
        g.save_history();
    }
    emit_history_updated(&app, &state);
    true
}

#[tauri::command]
pub async fn history_copy(app: AppHandle, id: String) -> bool {
    let state = app.state::<SharedState>();
    let item = state
        .lock()
        .unwrap()
        .history
        .iter()
        .find(|i| i.id == id)
        .cloned();
    let Some(it) = item else { return false };
    if matches!(it.media_type.as_deref(), Some("video") | Some("gif")) {
        return copy_file_to_clipboard(&app, &it.file_path);
    }
    if let Ok(bytes) = fs::read(&it.file_path) {
        return copy_image_bytes_to_clipboard(&app, &bytes, 1.0, true).is_ok();
    }
    false
}

#[tauri::command]
pub async fn history_pin(
    app: AppHandle,
    id: String,
) -> Option<PinCreatedResponse> {
    let state = app.state::<SharedState>();
    let item = state
        .lock()
        .unwrap()
        .history
        .iter()
        .find(|i| i.id == id)
        .cloned()?;
    let bytes = fs::read(&item.file_path).ok()?;
    let data_url = bytes_to_data_url(&bytes, "image/png");
    let scale = if cfg!(target_os = "macos") { 2.0 } else { 1.0 };
    let pin_id = create_image_pin(
        &app,
        data_url,
        item.width,
        item.height,
        scale,
        None,
        None,
        item.source_app,
    );
    Some(PinCreatedResponse { pin_id })
}

#[tauri::command]
pub async fn history_run_ocr(
    app: AppHandle,
    state: State<'_, SharedState>,
    id: String,
) -> Result<OcrResult, String> {
    let fp = state
        .lock()
        .unwrap()
        .history
        .iter()
        .find(|i| i.id == id)
        .map(|i| i.file_path.clone())
        .ok_or("Image not found")?;
    let bytes = fs::read(&fp).map_err(|e| e.to_string())?;
    let app_c = app.clone();
    let res = tauri::async_runtime::spawn_blocking(move || recognize_text(&app_c, &bytes))
        .await
        .map_err(|e| e.to_string())??;

    {
        let mut g = state.lock().unwrap();
        g.update_history_ocr(&id, res.text.clone(), res.barcodes.clone());
    }
    emit_history_updated(&app, &state);
    Ok(res)
}

#[tauri::command]
pub async fn history_open_recording(app: AppHandle, id: String) -> bool {
    let state = app.state::<SharedState>();
    let item = state
        .lock()
        .unwrap()
        .history
        .iter()
        .find(|i| i.id == id)
        .cloned();
    if let Some(it) = item {
        crate::recording::open_preview_from_history(&app, &it);
        return true;
    }
    false
}

#[tauri::command]
pub async fn history_export_gif(
    app: AppHandle,
    state: State<'_, SharedState>,
    id: String,
) -> Result<GifSaveResponse, String> {
    let fp = state
        .lock()
        .unwrap()
        .history
        .iter()
        .find(|i| i.id == id)
        .map(|i| i.file_path.clone());
    let Some(mp4_path) = fp else {
        return Ok(GifSaveResponse {
            saved: false,
            file_path: None,
            size_bytes: None,
        });
    };
    record_export_gif(app, state, mp4_path).await
}

#[tauri::command]
pub fn history_reveal(state: State<SharedState>, id: String) -> bool {
    let fp = state
        .lock()
        .unwrap()
        .history
        .iter()
        .find(|i| i.id == id)
        .map(|i| i.file_path.clone());
    fp.map(|p| reveal_in_folder(&p)).unwrap_or(false)
}

// ---------------- Settings & System ----------------

#[tauri::command]
pub fn settings_get(state: State<SharedState>) -> AppSettings {
    state.lock().unwrap().settings.clone()
}

#[tauri::command]
pub fn settings_update(
    app: AppHandle,
    state: State<SharedState>,
    patch: serde_json::Value,
) -> AppSettings {
    let mut shortcuts_changed = false;
    let mut autostart_changed: Option<bool> = None;
    let mut dock_changed = false;
    let mut theme_changed: Option<String> = None;

    let updated = {
        let mut g = state.lock().unwrap();
        let mut current_val = serde_json::to_value(&g.settings).unwrap_or(serde_json::json!({}));
        if let (Some(cur_obj), Some(patch_obj)) = (current_val.as_object_mut(), patch.as_object()) {
            for (k, v) in patch_obj {
                if k == "shortcuts" {
                    shortcuts_changed = true;
                    if let (Some(sc_cur), Some(sc_patch)) =
                        (cur_obj.get_mut("shortcuts").and_then(|x| x.as_object_mut()), v.as_object())
                    {
                        for (sk, sv) in sc_patch {
                            sc_cur.insert(sk.clone(), sv.clone());
                        }
                    }
                } else {
                    if k == "launchAtLogin" {
                        autostart_changed = v.as_bool();
                    }
                    if k == "hideDockWhenClosed" {
                        dock_changed = true;
                    }
                    if k == "theme" {
                        theme_changed = v.as_str().map(|s| s.to_string());
                    }
                    cur_obj.insert(k.clone(), v.clone());
                }
            }
        }
        if let Ok(next_settings) = serde_json::from_value::<AppSettings>(current_val) {
            g.settings = next_settings;
            g.save_settings();
        }
        g.settings.clone()
    };

    if shortcuts_changed {
        register_all_shortcuts(&app);
    }
    if let Some(enabled) = autostart_changed {
        apply_autostart(&app, enabled);
    }
    if dock_changed {
        sync_dock_visibility(&app);
    }
    if let Some(theme) = theme_changed {
        apply_theme(&app, &theme);
    }

    updated
}

#[tauri::command]
pub fn theme_get_resolved(app: AppHandle) -> String {
    let resolved = resolve_theme(&app);
    let bg = crate::windows_mgr::theme_window_bg(&resolved);
    if let Some(dash) = app.get_webview_window(crate::windows_mgr::DASHBOARD_LABEL) {
        let _ = dash.set_background_color(Some(bg));
    }
    resolved
}

#[tauri::command]
pub async fn settings_choose_dir(app: AppHandle) -> Option<String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().pick_folder(move |p| {
        let _ = tx.send(p.and_then(|fp| fp.into_path().ok()));
    });
    tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .ok()
        .flatten()
        .map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
pub fn system_info(app: AppHandle, state: State<SharedState>) -> SystemInfo {
    let platform = if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win32"
    } else {
        "linux"
    };
    let helper_ready = if cfg!(target_os = "macos") {
        resolve_helper_path(&app).is_some()
    } else {
        cfg!(target_os = "windows")
    };
    let (statuses, verified_ok) = {
        let g = state.lock().unwrap();
        (g.shortcut_statuses.clone(), g.capture_verified_ok)
    };
    SystemInfo {
        platform: platform.into(),
        arch: std::env::consts::ARCH.into(),
        os_version: std::env::consts::OS.into(),
        screen_recording_granted: verified_ok || check_permission(&app, false),
        native_helper_ready: helper_ready,
        app_version: app.package_info().version.to_string(),
        shortcut_statuses: statuses,
    }
}

#[tauri::command]
pub fn system_request_permission(app: AppHandle) -> bool {
    let ok = check_permission(&app, true);
    if !ok {
        open_privacy_settings();
    }
    ok
}

#[tauri::command]
pub fn system_open_privacy_settings() -> bool {
    open_privacy_settings();
    true
}

#[tauri::command]
pub async fn dashboard_show(app: AppHandle) -> bool {
    open_dashboard(&app);
    true
}

#[tauri::command]
pub fn app_relaunch(app: AppHandle) {
    app.restart();
}

fn parse_semver(v: &str) -> (u32, u32, u32) {
    let clean = v.trim().trim_start_matches('v').trim_start_matches('V');
    let mut parts = clean.split('.').map(|s| {
        s.chars()
            .take_while(|c| c.is_ascii_digit())
            .collect::<String>()
            .parse::<u32>()
            .unwrap_or(0)
    });
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

#[tauri::command]
pub async fn system_check_update(app: AppHandle) -> UpdateCheckResult {
    let current = app.package_info().version.to_string();
    let fallback_url = "https://github.com/listenBast/Snapyra/releases".to_string();

    tauri::async_runtime::spawn_blocking(move || {
        let curl_bin = if cfg!(target_os = "windows") {
            "curl.exe"
        } else {
            "curl"
        };
        let output = crate::platform::hidden_command(curl_bin)
            .args([
                "-sSL",
                "--max-time",
                "8",
                "-H",
                "Accept: application/vnd.github+json",
                "-H",
                "User-Agent: Snapyra",
                "https://api.github.com/repos/listenBast/Snapyra/releases/latest",
            ])
            .output();

        let Ok(out) = output else {
            return UpdateCheckResult {
                current_version: current.clone(),
                latest_version: current,
                has_update: false,
                release_url: fallback_url,
                error: Some("网络连接失败".into()),
            };
        };

        if !out.status.success() {
            return UpdateCheckResult {
                current_version: current.clone(),
                latest_version: current,
                has_update: false,
                release_url: fallback_url,
                error: Some("无法连接 GitHub".into()),
            };
        }

        let Ok(val) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else {
            return UpdateCheckResult {
                current_version: current.clone(),
                latest_version: current,
                has_update: false,
                release_url: fallback_url,
                error: Some("解析版本信息失败".into()),
            };
        };

        let tag = val
            .get("tag_name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .trim_start_matches('v')
            .to_string();
        if tag.is_empty() {
            return UpdateCheckResult {
                current_version: current.clone(),
                latest_version: current,
                has_update: false,
                release_url: fallback_url,
                error: Some("暂无发布版本".into()),
            };
        }
        let html_url = val
            .get("html_url")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or(fallback_url);
        let has_update = parse_semver(&tag) > parse_semver(&current);
        UpdateCheckResult {
            current_version: current,
            latest_version: tag,
            has_update,
            release_url: html_url,
            error: None,
        }
    })
    .await
    .unwrap_or(UpdateCheckResult {
        current_version: "1.0.0".into(),
        latest_version: "1.0.0".into(),
        has_update: false,
        release_url: "https://github.com/listenBast/Snapyra/releases".into(),
        error: Some("检查更新中断".into()),
    })
}
