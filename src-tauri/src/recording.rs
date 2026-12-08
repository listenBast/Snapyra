use serde::Deserialize;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Duration;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::macos_ext;
use crate::platform::{
    apply_low_memory_webview_flags, bytes_to_data_url, convert_video_to_gif, generate_id,
    generate_video_thumbnail, media_url_for_filename, now_ms,
};
#[cfg(target_os = "macos")]
use crate::platform::resolve_helper_path;
use crate::state::{emit_history_updated, ActiveRecording, SharedState};
use crate::types::{HistoryItem, RecordingLiveState, RecordingResult, StartRecordingOptions};

pub const BORDER_LABEL: &str = "record-border";
pub const HUD_LABEL: &str = "record-hud";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HelperRecordEvent {
    event: String,
    #[allow(dead_code)]
    file_path: Option<String>,
    duration_sec: Option<f64>,
    width: Option<u32>,
    height: Option<u32>,
    size_bytes: Option<u64>,
    message: Option<String>,
}

fn fallback_video_thumb() -> String {
    let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><rect width="320" height="180" fill="#0f172a"/><circle cx="160" cy="90" r="28" fill="#0ea5e9" fill-opacity="0.22"/><polygon points="152,76 152,104 176,90" fill="#38bdf8"/></svg>"##;
    bytes_to_data_url(svg.as_bytes(), "image/svg+xml")
}

pub fn emit_recording_state(app: &AppHandle, rebuild_menu: bool) {
    let state = app.state::<SharedState>();
    let snapshot = state
        .lock()
        .unwrap()
        .recording
        .as_ref()
        .map(|r| r.live_state.clone());

    let _ = app.emit("record:state-changed", &snapshot);
    if let Some(ref st) = snapshot {
        let rgb = if st.status == "paused" {
            (245.0 / 255.0, 158.0 / 255.0, 11.0 / 255.0) // Amber #F59E0B
        } else {
            (244.0 / 255.0, 63.0 / 255.0, 94.0 / 255.0) // Rose #F43F5E
        };
        let cd = if st.status == "countdown" {
            st.countdown_remaining.filter(|&v| v > 0)
        } else {
            None
        };
        macos_ext::native_border_update(app, rgb, cd);
        crate::native_hud::update_record(app, &st.status, cd, st.elapsed_sec);
    }
    if rebuild_menu {
        crate::tray::rebuild_tray_menu(app);
    } else {
        // Tick-only update: update status bar timer title WITHOUT calling set_menu()
        // so an open macOS menu bar dropdown never gets dismissed!
        crate::tray::update_tray_recording_title(app);
    }
}

fn spawn_border_and_hud(
    app: &AppHandle,
    opts: &StartRecordingOptions,
    border_label: &str,
    hud_label: &str,
) {
    let db = &opts.display_bounds;
    let pad = 4.0;
    let left = (db.x + opts.region.x - pad).max(db.x);
    let top = (db.y + opts.region.y - pad).max(db.y);
    let right = (db.x + opts.region.x + opts.region.width + pad).min(db.x + db.width);
    let bottom = (db.y + opts.region.y + opts.region.height + pad).min(db.y + db.height);
    let bx = left;
    let by = top;
    let bw = (right - left).max(24.0);
    let bh = (bottom - top).max(24.0);

    // On macOS, render border + countdown via pure native CoreAnimation NSWindow (~0.2MB RAM,
    // zero WKWebView, <1ms latency). On Windows/Linux, fall back to the tiny 1.7KB WebView chunk.
    let initial_cd = if opts.countdown_sec > 0 {
        Some(opts.countdown_sec)
    } else {
        None
    };
    let native_ok = macos_ext::native_border_show(
        app,
        bx,
        by,
        bw,
        bh,
        (244.0 / 255.0, 63.0 / 255.0, 94.0 / 255.0),
        initial_cd,
    );

    if !native_ok {
        let border_builder = apply_low_memory_webview_flags(
            WebviewWindowBuilder::new(
                app,
                border_label,
                WebviewUrl::App("index.html#/record-border".into()),
            )
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .focused(false)
            .position(bx, by)
            .inner_size(bw, bh),
            true,
        );
        if let Ok(border) = border_builder.build() {
            let _ = border.set_ignore_cursor_events(true);
            macos_ext::set_recording_overlay_style(&border, 1, false);
            let _ = border.set_position(LogicalPosition::new(bx, by));
            let _ = border.set_size(LogicalSize::new(bw, bh));
        }
    }

    let hud_w = 286.0;
    let hud_h = 48.0;
    let center_x = db.x + opts.region.x + opts.region.width / 2.0 - hud_w / 2.0;
    let hud_x = center_x
        .max(db.x + 12.0)
        .min(db.x + db.width - hud_w - 12.0);
    let mut hud_y = db.y + opts.region.y + opts.region.height + 12.0;
    if hud_y + hud_h > db.y + db.height - 20.0 {
        hud_y = db.y + opts.region.y - hud_h - 12.0;
    }
    if hud_y < db.y + 32.0 {
        hud_y = db.y + db.height - hud_h - 24.0;
    }

    if crate::native_hud::show_record(app, hud_x, hud_y, opts.fps, &opts.format, initial_cd) {
        return;
    }

    let hud_builder = apply_low_memory_webview_flags(
        WebviewWindowBuilder::new(
            app,
            hud_label,
            WebviewUrl::App("index.html#/record-hud".into()),
        )
        .decorations(false)
        .transparent(true)
        .shadow(true)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .position(hud_x, hud_y)
        .inner_size(hud_w, hud_h),
        true,
    );
    if let Ok(hud) = hud_builder.build() {
        macos_ext::set_recording_overlay_style(&hud, 2, true);
        let _ = hud.set_position(LogicalPosition::new(hud_x, hud_y));
    }
}

fn destroy_stale_recording_windows(app: &AppHandle, keep_border: Option<&str>, keep_hud: Option<&str>) {
    for (label, win) in app.webview_windows() {
        let is_rec_win = label == BORDER_LABEL
            || label == HUD_LABEL
            || label.starts_with("record-border-")
            || label.starts_with("record-hud-");
        if is_rec_win && Some(label.as_str()) != keep_border && Some(label.as_str()) != keep_hud {
            let _ = win.destroy();
        }
    }
}

#[cfg(target_os = "windows")]
fn windows_has_ffmpeg() -> bool {
    crate::platform::hidden_command("ffmpeg.exe")
        .arg("-version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

pub async fn start_recording(
    app: &AppHandle,
    opts: StartRecordingOptions,
    deferred_captures: Option<(Vec<String>, Vec<PathBuf>)>,
) -> Result<bool, String> {
    if is_recording(app) {
        cancel_recording(app);
    }

    #[cfg(target_os = "macos")]
    let helper_bin = match resolve_helper_path(app) {
        Some(p) => p,
        None => {
            if let Some((labels, files)) = deferred_captures {
                crate::windows_mgr::finish_destroy_captures(app, labels, files);
            }
            return Err("macOS 录屏助手缺失".to_string());
        }
    };

    #[cfg(target_os = "windows")]
    let use_ffmpeg = windows_has_ffmpeg() && opts.format != "gif";

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        if let Some((labels, files)) = deferred_captures {
            crate::windows_mgr::finish_destroy_captures(app, labels, files);
        }
        return Err("当前平台暂不支持录屏".into());
    }

    let state = app.state::<SharedState>();
    let rec_id = generate_id("rec");
    let border_label = format!("record-border-{rec_id}");
    let hud_label = format!("record-hud-{rec_id}");
    #[cfg(target_os = "windows")]
    let out_ext = if use_ffmpeg { "mp4" } else { "gif" };
    #[cfg(not(target_os = "windows"))]
    let out_ext = "mp4";

    let mp4_path = {
        let g = state.lock().unwrap();
        let _ = fs::create_dir_all(&g.history_dir);
        g.history_dir.join(format!("{rec_id}.{out_ext}"))
    };

    let initial_status = if opts.countdown_sec > 0 {
        "countdown"
    } else {
        "recording"
    };

    let live = RecordingLiveState {
        status: initial_status.into(),
        countdown_remaining: if opts.countdown_sec > 0 {
            Some(opts.countdown_sec)
        } else {
            Some(0)
        },
        elapsed_sec: 0,
        region: opts.region.clone(),
        display_bounds: opts.display_bounds.clone(),
        fps: opts.fps,
        audio_mode: opts.audio_mode.clone(),
        format: opts.format.clone(),
    };

    {
        let mut g = state.lock().unwrap();
        g.recording = Some(ActiveRecording {
            child: None,
            native_stop: None,
            native_paused: None,
            native_thread: None,
            options: opts.clone(),
            record_id: rec_id.clone(),
            border_label: border_label.clone(),
            hud_label: hud_label.clone(),
            temp_mp4_path: mp4_path.clone(),
            live_state: live,
            accumulated_ms: 0,
            segment_start_ms: 0,
            cancelling: false,
            stopped_result: None,
        });
    }

    // Spawn new border & HUD BEFORE destroying hidden capture overlays so macOS
    // cannot reuse a closing NSWindow heap address for `border_label`.
    spawn_border_and_hud(app, &opts, &border_label, &hud_label);
    if let Some((labels, files)) = deferred_captures {
        crate::windows_mgr::finish_destroy_captures(app, labels, files);
    }
    destroy_stale_recording_windows(app, Some(&border_label), Some(&hud_label));
    emit_recording_state(app, true);

    if opts.countdown_sec > 0 {
        // Give the freshly created border WebView a brief moment to paint its first frame
        // so the full 3 -> 2 -> 1 countdown is crisp and never skips "3".
        std::thread::sleep(Duration::from_millis(120));
        for rem in (1..=opts.countdown_sec).rev() {
            {
                let mut g = state.lock().unwrap();
                let Some(ref mut r) = g.recording else {
                    return Ok(false);
                };
                if r.cancelling || r.record_id != rec_id {
                    return Ok(false);
                }
                r.live_state.countdown_remaining = Some(rem);
            }
            emit_recording_state(app, false);
            for _ in 0..10 {
                std::thread::sleep(Duration::from_millis(100));
                let g = state.lock().unwrap();
                let cancelled = g
                    .recording
                    .as_ref()
                    .map(|r| r.cancelling || r.record_id != rec_id)
                    .unwrap_or(true);
                if cancelled {
                    return Ok(false);
                }
            }
        }
    }

    {
        let g = state.lock().unwrap();
        if g.recording.as_ref().map(|r| r.cancelling).unwrap_or(true) {
            return Ok(false);
        }
    }

    #[cfg(target_os = "macos")]
    let (mut child_opt, native_rec_handles): (
        Option<std::process::Child>,
        Option<(
            std::sync::Arc<std::sync::atomic::AtomicBool>,
            std::sync::Arc<std::sync::atomic::AtomicBool>,
            std::thread::JoinHandle<()>,
        )>,
    ) = {
        let pid = std::process::id();
        let child = Command::new(&helper_bin)
            .args([
                "record",
                "--x",
                &(opts.region.x.round() as i64).to_string(),
                "--y",
                &(opts.region.y.round() as i64).to_string(),
                "--w",
                &(opts.region.width.round() as i64).to_string(),
                "--h",
                &(opts.region.height.round() as i64).to_string(),
                "--display",
                &opts.display_id.to_string(),
                "--fps",
                &opts.fps.to_string(),
                "--scale",
                &opts.scale_factor.to_string(),
                "--audio",
                &opts.audio_mode,
                "--cursor",
                if opts.show_cursor { "1" } else { "0" },
                "--exclude-pid",
                &pid.to_string(),
                "--out",
                &mp4_path.to_string_lossy(),
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Failed to spawn recorder helper: {e}"))?;
        (Some(child), None)
    };

    #[cfg(target_os = "windows")]
    let (mut child_opt, native_rec_handles): (
        Option<std::process::Child>,
        Option<(
            std::sync::Arc<std::sync::atomic::AtomicBool>,
            std::sync::Arc<std::sync::atomic::AtomicBool>,
            std::thread::JoinHandle<()>,
        )>,
    ) = {
        let rx = ((opts.display_bounds.x + opts.region.x) * opts.scale_factor).round() as i32;
        let ry = ((opts.display_bounds.y + opts.region.y) * opts.scale_factor).round() as i32;
        let mut rw = (opts.region.width * opts.scale_factor).round().max(16.0) as u32;
        let mut rh = (opts.region.height * opts.scale_factor).round().max(16.0) as u32;
        rw = (rw / 2) * 2;
        rh = (rh / 2) * 2;

        if use_ffmpeg {
            let child = crate::platform::hidden_command("ffmpeg.exe")
                .args([
                    "-y",
                    "-f",
                    "gdigrab",
                    "-framerate",
                    &opts.fps.to_string(),
                    "-offset_x",
                    &rx.to_string(),
                    "-offset_y",
                    &ry.to_string(),
                    "-video_size",
                    &format!("{rw}x{rh}"),
                    "-draw_mouse",
                    if opts.show_cursor { "1" } else { "0" },
                    "-i",
                    "desktop",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                    "-crf",
                    "23",
                    "-pix_fmt",
                    "yuv420p",
                    &mp4_path.to_string_lossy(),
                ])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("Failed to spawn ffmpeg recorder: {e}"))?;
            (Some(child), None)
        } else {
            // Zero-dependency pure native Win32 GDI frame capture thread (zero PowerShell, zero black console!)
            let frames_dir = std::env::temp_dir().join(format!("snapyra-winrec-{rec_id}"));
            let _ = fs::create_dir_all(&frames_dir);
            let target_fps = opts.fps.clamp(5, 15);
            let interval = Duration::from_millis((1000 / target_fps) as u64);
            let stop_flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let paused_flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let stop_c = stop_flag.clone();
            let paused_c = paused_flag.clone();

            let handle = std::thread::spawn(move || {
                let mut frame_idx: u32 = 0;
                while !stop_c.load(std::sync::atomic::Ordering::Relaxed) {
                    if paused_c.load(std::sync::atomic::Ordering::Relaxed) {
                        std::thread::sleep(Duration::from_millis(60));
                        continue;
                    }
                    let t0 = std::time::Instant::now();
                    let out_file = frames_dir.join(format!("f_{frame_idx:05}.png"));
                    if crate::win_native::capture_rect_to_png(rx, ry, rw, rh, &out_file).is_ok() {
                        frame_idx += 1;
                    }
                    let elapsed = t0.elapsed();
                    if elapsed < interval {
                        std::thread::sleep(interval - elapsed);
                    }
                }
            });
            (None, Some((stop_flag, paused_flag, handle)))
        }
    };

    let stdout = child_opt.as_mut().and_then(|c| c.stdout.take());

    {
        let mut g = state.lock().unwrap();
        if let Some(ref mut r) = g.recording {
            r.child = child_opt;
            if let Some((stop_f, paused_f, handle)) = native_rec_handles {
                r.native_stop = Some(stop_f);
                r.native_paused = Some(paused_f);
                r.native_thread = Some(handle);
            }
            r.live_state.status = "recording".into();
            r.live_state.countdown_remaining = Some(0);
            r.segment_start_ms = now_ms();
        }
    }
    emit_recording_state(app, true);

    // Background reader thread for helper JSON stdout events
    if let Some(out_stream) = stdout {
        let app_ev = app.clone();
        let rec_id_ev = rec_id.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(out_stream);
            for line in reader.lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(ev) = serde_json::from_str::<HelperRecordEvent>(trimmed) {
                    let st = app_ev.state::<SharedState>();
                    let mut should_emit = false;
                    let mut should_rebuild_menu = false;
                    {
                        let mut g = st.lock().unwrap();
                        let mut mark_verified = false;
                        if let Some(ref mut r) = g.recording {
                            if r.record_id == rec_id_ev {
                                match ev.event.as_str() {
                                    "started" => {
                                        let was_recording = r.live_state.status == "recording";
                                        r.live_state.status = "recording".into();
                                        r.segment_start_ms = now_ms();
                                        mark_verified = true;
                                        should_emit = true;
                                        should_rebuild_menu = !was_recording;
                                    }
                                    "paused" => {
                                        if r.live_state.status == "recording" {
                                            r.accumulated_ms += now_ms().saturating_sub(r.segment_start_ms);
                                            r.live_state.status = "paused".into();
                                            should_emit = true;
                                            should_rebuild_menu = true;
                                        }
                                    }
                                    "resumed" => {
                                        if r.live_state.status == "paused" {
                                            r.segment_start_ms = now_ms();
                                            r.live_state.status = "recording".into();
                                            should_emit = true;
                                            should_rebuild_menu = true;
                                        }
                                    }
                                    "stopped" => {
                                        r.stopped_result = Some((
                                            ev.duration_sec.unwrap_or(0.5),
                                            ev.width.unwrap_or(0),
                                            ev.height.unwrap_or(0),
                                            ev.size_bytes.unwrap_or(0),
                                        ));
                                    }
                                    "error" => {
                                        eprintln!(
                                            "[Snapyra Recorder Error] {}",
                                            ev.message.unwrap_or_default()
                                        );
                                    }
                                    _ => {}
                                }
                            }
                        }
                        if mark_verified {
                            g.capture_verified_ok = true;
                        }
                    }
                    if should_emit {
                        emit_recording_state(&app_ev, should_rebuild_menu);
                    }
                }
            }
        });
    }

    // Lightweight 500ms ticker thread for HUD timer & macOS menu bar title
    let app_tick = app.clone();
    let rec_id_tick = rec_id.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(500));
        let st = app_tick.state::<SharedState>();
        let updated = {
            let mut g = st.lock().unwrap();
            match g.recording {
                Some(ref mut r) if r.record_id == rec_id_tick => {
                    if r.live_state.status == "recording" {
                        let total_ms = r.accumulated_ms + now_ms().saturating_sub(r.segment_start_ms);
                        let new_sec = total_ms / 1000;
                        if new_sec != r.live_state.elapsed_sec {
                            r.live_state.elapsed_sec = new_sec;
                            true
                        } else {
                            false
                        }
                    } else {
                        false
                    }
                }
                _ => break,
            }
        };
        if updated {
            emit_recording_state(&app_tick, false);
        }
    });

    Ok(true)
}

pub fn is_recording(app: &AppHandle) -> bool {
    app.state::<SharedState>().lock().unwrap().recording.is_some()
}

pub fn pause_recording(app: &AppHandle) {
    let mut emit_now = false;
    {
        let st = app.state::<SharedState>();
        let mut g = st.lock().unwrap();
        if let Some(ref mut r) = g.recording {
            if r.live_state.status == "recording" {
                if let Some(ref mut child) = r.child {
                    if let Some(ref mut stdin) = child.stdin {
                        let _ = stdin.write_all(b"pause\n");
                        let _ = stdin.flush();
                    }
                } else if let Some(ref paused_f) = r.native_paused {
                    paused_f.store(true, std::sync::atomic::Ordering::SeqCst);
                    r.accumulated_ms += now_ms().saturating_sub(r.segment_start_ms);
                    r.live_state.status = "paused".into();
                    emit_now = true;
                }
            }
        }
    }
    if emit_now {
        emit_recording_state(app, true);
    }
}

pub fn resume_recording(app: &AppHandle) {
    let mut emit_now = false;
    {
        let st = app.state::<SharedState>();
        let mut g = st.lock().unwrap();
        if let Some(ref mut r) = g.recording {
            if r.live_state.status == "paused" {
                if let Some(ref mut child) = r.child {
                    if let Some(ref mut stdin) = child.stdin {
                        let _ = stdin.write_all(b"resume\n");
                        let _ = stdin.flush();
                    }
                } else if let Some(ref paused_f) = r.native_paused {
                    paused_f.store(false, std::sync::atomic::Ordering::SeqCst);
                    r.segment_start_ms = now_ms();
                    r.live_state.status = "recording".into();
                    emit_now = true;
                }
            }
        }
    }
    if emit_now {
        emit_recording_state(app, true);
    }
}

pub fn toggle_pause_resume(app: &AppHandle) {
    let status = app
        .state::<SharedState>()
        .lock()
        .unwrap()
        .recording
        .as_ref()
        .map(|r| r.live_state.status.clone());
    match status.as_deref() {
        Some("recording") => pause_recording(app),
        Some("paused") => resume_recording(app),
        _ => {}
    }
}

pub fn move_hud_by(app: &AppHandle, dx: f64, dy: f64) {
    let hud_label = app
        .state::<SharedState>()
        .lock()
        .unwrap()
        .recording
        .as_ref()
        .map(|r| r.hud_label.clone())
        .unwrap_or_else(|| HUD_LABEL.to_string());
    if let Some(hud) = app.get_webview_window(&hud_label) {
        if let (Ok(pos), Ok(scale)) = (hud.outer_position(), hud.scale_factor()) {
            let lx = (pos.x as f64) / scale + dx;
            let ly = (pos.y as f64) / scale + dy;
            let _ = hud.set_position(LogicalPosition::new(lx, ly));
        }
    }
}

pub async fn stop_recording(app: &AppHandle) -> Option<RecordingResult> {
    let state = app.state::<SharedState>();

    let (
        is_countdown,
        rec_id,
        border_label,
        hud_label,
        opts,
        mp4_path,
        mut child_opt,
        native_stop,
        native_thread,
        fallback_ms,
    ) = {
        let mut g = state.lock().unwrap();
        let Some(ref mut r) = g.recording else {
            return None;
        };
        if r.live_state.status == "countdown" {
            drop(g);
            cancel_recording(app);
            return None;
        }
        r.live_state.status = "processing".into();
        let elapsed_ms = if r.segment_start_ms > 0 {
            r.accumulated_ms + now_ms().saturating_sub(r.segment_start_ms)
        } else {
            r.accumulated_ms
        };
        (
            false,
            r.record_id.clone(),
            r.border_label.clone(),
            r.hud_label.clone(),
            r.options.clone(),
            r.temp_mp4_path.clone(),
            r.child.take(),
            r.native_stop.take(),
            r.native_thread.take(),
            elapsed_ms,
        )
    };
    let _ = is_countdown;

    emit_recording_state(app, true);

    macos_ext::native_border_close(app);
    if let Some(w) = app.get_webview_window(&border_label) {
        let _ = w.hide();
    }

    // Stop native Rust recorder thread if active
    if let Some(stop_f) = native_stop {
        stop_f.store(true, std::sync::atomic::Ordering::SeqCst);
    }
    if let Some(handle) = native_thread {
        let _ = handle.join();
    }

    // Tell helper/ffmpeg to finalize cleanly and wait for exit
    if let Some(mut child) = child_opt.take() {
        if let Some(mut stdin) = child.stdin.take() {
            #[cfg(target_os = "windows")]
            {
                if mp4_path.extension().and_then(|e| e.to_str()) == Some("mp4") {
                    let _ = stdin.write_all(b"q\n");
                } else {
                    let _ = stdin.write_all(b"stop\n");
                }
            }
            #[cfg(not(target_os = "windows"))]
            {
                let _ = stdin.write_all(b"stop\n");
            }
            let _ = stdin.flush();
        }
        let _ = child.wait();
    }

    // On Windows zero-dependency GIF mode, assemble captured PNG frames into animated GIF cleanly in Rust
    #[cfg(target_os = "windows")]
    if mp4_path.extension().and_then(|e| e.to_str()) == Some("gif") {
        let frames_dir = std::env::temp_dir().join(format!("snapyra-winrec-{rec_id}"));
        if frames_dir.exists() {
            let mut entries: Vec<PathBuf> = fs::read_dir(&frames_dir)
                .ok()
                .into_iter()
                .flatten()
                .filter_map(|e| e.ok().map(|x| x.path()))
                .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("png"))
                .collect();
            entries.sort();
            if !entries.is_empty() {
                if let Ok(out_file) = fs::File::create(&mp4_path) {
                    let mut encoder = image::codecs::gif::GifEncoder::new_with_speed(out_file, 15);
                    let _ = encoder.set_repeat(image::codecs::gif::Repeat::Infinite);
                    let delay_ms = (1000 / opts.fps.clamp(5, 15)) as u32;
                    let delay = image::Delay::from_numer_denom_ms(delay_ms, 1);
                    for frame_path in &entries {
                        if let Ok(img) = image::open(frame_path) {
                            let rgba = if img.width() > 960 {
                                let nh = ((img.height() as f64) * (960.0 / img.width() as f64)).round().max(1.0) as u32;
                                img.resize(960, nh, image::imageops::FilterType::Triangle).to_rgba8()
                            } else {
                                img.to_rgba8()
                            };
                            let frame = image::Frame::from_parts(rgba, 0, 0, delay);
                            let _ = encoder.encode_frame(frame);
                        }
                    }
                }
            }
            let _ = fs::remove_dir_all(&frames_dir);
        }
    }

    // Collect stopped metadata if reported by reader thread
    let stopped_meta = {
        let mut g = state.lock().unwrap();
        let meta = g.recording.as_ref().and_then(|r| r.stopped_result);
        g.recording = None;
        meta
    };

    crate::native_hud::close(app);
    if let Some(w) = app.get_webview_window(&hud_label) {
        let _ = w.hide();
    }
    emit_recording_state(app, true);

    if !mp4_path.exists() {
        if let Some(w) = app.get_webview_window(&border_label) {
            let _ = w.destroy();
        }
        if let Some(w) = app.get_webview_window(&hud_label) {
            let _ = w.destroy();
        }
        return None;
    }

    let mut final_path: PathBuf = mp4_path.clone();
    let mut final_format = if mp4_path.extension().and_then(|e| e.to_str()) == Some("gif") {
        "gif".to_string()
    } else {
        "mp4".to_string()
    };
    let (dur_sec, meta_w, meta_h, mut final_size) = stopped_meta.unwrap_or((
        (fallback_ms as f64 / 1000.0).max(0.5),
        (opts.region.width * opts.scale_factor).round() as u32,
        (opts.region.height * opts.scale_factor).round() as u32,
        0,
    ));

    // Extract thumbnail before optional GIF conversion
    let tmp_thumb = std::env::temp_dir().join(format!("snapyra-thumb-{rec_id}.jpg"));
    let mut thumb_data_url = fallback_video_thumb();
    if generate_video_thumbnail(app, &final_path.to_string_lossy(), &tmp_thumb.to_string_lossy()) {
        if let Ok(bytes) = fs::read(&tmp_thumb) {
            thumb_data_url = bytes_to_data_url(&bytes, "image/jpeg");
        }
        let _ = fs::remove_file(&tmp_thumb);
    }

    if opts.format == "gif" && final_format != "gif" {
        let gif_path = final_path.with_extension("gif");
        if let Ok((out_gif, gif_size)) = convert_video_to_gif(
            app,
            &final_path.to_string_lossy(),
            &gif_path.to_string_lossy(),
            opts.fps.min(15),
        ) {
            let _ = fs::remove_file(&final_path);
            final_path = PathBuf::from(out_gif);
            final_size = gif_size;
            final_format = "gif".into();
        }
    }

    if final_size == 0 {
        final_size = fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0);
    }
    if final_size == 0 {
        if let Some(w) = app.get_webview_window(&border_label) {
            let _ = w.destroy();
        }
        if let Some(w) = app.get_webview_window(&hud_label) {
            let _ = w.destroy();
        }
        return None;
    }

    let (auto_save_enabled, auto_save_dir) = {
        let g = state.lock().unwrap();
        (g.settings.auto_save_enabled, g.settings.auto_save_dir.clone())
    };
    if auto_save_enabled && !auto_save_dir.is_empty() {
        let _ = fs::create_dir_all(&auto_save_dir);
        let dst = PathBuf::from(&auto_save_dir).join(format!("{rec_id}.{final_format}"));
        let _ = fs::copy(&final_path, dst);
    }

    let entry = {
        let mut g = state.lock().unwrap();
        g.add_recording_history(
            rec_id.clone(),
            &final_path,
            &final_format,
            meta_w,
            meta_h,
            dur_sec,
            final_size,
            thumb_data_url,
            opts.source_app.clone(),
        )
    };
    emit_history_updated(app, &state);

    let filename = final_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("rec.mp4");

    let result = RecordingResult {
        id: entry.id.clone(),
        file_path: entry.file_path.clone(),
        media_url: entry
            .media_url
            .clone()
            .unwrap_or_else(|| media_url_for_filename(filename)),
        format: final_format,
        width: meta_w,
        height: meta_h,
        duration_sec: dur_sec,
        size_bytes: final_size,
        created_at: entry.created_at,
        source_app: opts.source_app,
    };

    open_preview_window(app, result.clone());
    if let Some(w) = app.get_webview_window(&border_label) {
        let _ = w.destroy();
    }
    if let Some(w) = app.get_webview_window(&hud_label) {
        let _ = w.destroy();
    }
    crate::platform::schedule_memory_trim();
    Some(result)
}

pub fn cancel_recording(app: &AppHandle) {
    let state = app.state::<SharedState>();
    let taken = {
        let mut g = state.lock().unwrap();
        if let Some(ref mut r) = g.recording {
            r.cancelling = true;
        }
        g.recording.take()
    };

    if let Some(mut rec) = taken {
        if let Some(stop_f) = rec.native_stop.take() {
            stop_f.store(true, std::sync::atomic::Ordering::SeqCst);
        }
        if let Some(handle) = rec.native_thread.take() {
            let _ = handle.join();
        }
        if let Some(mut child) = rec.child.take() {
            if let Some(mut stdin) = child.stdin.take() {
                #[cfg(target_os = "windows")]
                {
                    if rec.temp_mp4_path.extension().and_then(|e| e.to_str()) == Some("mp4") {
                        let _ = stdin.write_all(b"q\n");
                    } else {
                        let _ = stdin.write_all(b"stop\n");
                    }
                }
                #[cfg(not(target_os = "windows"))]
                {
                    let _ = stdin.write_all(b"stop\n");
                }
                let _ = stdin.flush();
            }
            let _ = child.wait();
        }
        let _ = fs::remove_file(&rec.temp_mp4_path);
        #[cfg(target_os = "windows")]
        {
            let frames_dir = std::env::temp_dir().join(format!("snapyra-winrec-{}", rec.record_id));
            let _ = fs::remove_dir_all(&frames_dir);
        }
    }

    macos_ext::native_border_close(app);
    crate::native_hud::close(app);
    destroy_stale_recording_windows(app, None, None);
    emit_recording_state(app, true);
    crate::platform::schedule_memory_trim();
}

pub fn open_preview_window(app: &AppHandle, result: RecordingResult) {
    let label = format!("rec-preview-{}", result.id);
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.show();
        let _ = win.set_focus();
        return;
    }

    {
        let st = app.state::<SharedState>();
        st.lock()
            .unwrap()
            .recording_previews
            .insert(result.id.clone(), result.clone());
    }

    let resolved = crate::windows_mgr::resolve_theme(app);
    let bg = crate::windows_mgr::theme_window_bg(&resolved);
    let url = format!("index.html#/record-preview?id={}", result.id);
    let mut builder = apply_low_memory_webview_flags(
        WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
            .title("Snapyra 录屏预览")
            .inner_size(540.0, 430.0)
            .min_inner_size(420.0, 340.0)
            .background_color(bg)
            .always_on_top(true)
            .center(),
        true,
    );

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }

    if let Ok(win) = builder.build() {
        crate::platform::remember_gpu_pid_later(app, label.clone());
        let _ = win.set_size(LogicalSize::new(540.0, 430.0));
        let app_c = app.clone();
        let id_c = result.id.clone();
        win.on_window_event(move |ev| {
            if let tauri::WindowEvent::Destroyed = ev {
                app_c
                    .state::<SharedState>()
                    .lock()
                    .unwrap()
                    .recording_previews
                    .remove(&id_c);
                crate::platform::schedule_memory_trim();
            }
        });
    }
}

pub fn open_preview_from_history(app: &AppHandle, item: &HistoryItem) {
    let is_gif = item.media_type.as_deref() == Some("gif");
    let filename = std::path::Path::new(&item.file_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("rec.mp4");
    let size = item.size_bytes.unwrap_or_else(|| {
        fs::metadata(&item.file_path).map(|m| m.len()).unwrap_or(0)
    });
    open_preview_window(
        app,
        RecordingResult {
            id: item.id.clone(),
            file_path: item.file_path.clone(),
            media_url: item
                .media_url
                .clone()
                .unwrap_or_else(|| media_url_for_filename(filename)),
            format: if is_gif { "gif".into() } else { "mp4".into() },
            width: item.width,
            height: item.height,
            duration_sec: item.duration_sec.unwrap_or(0.0),
            size_bytes: size,
            created_at: item.created_at,
            source_app: item.source_app.clone(),
        },
    );
}
