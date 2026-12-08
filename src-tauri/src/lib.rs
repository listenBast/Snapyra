mod commands;
mod macos_ext;
mod native_hud;
mod platform;
mod recording;
mod scroll_capture;
mod state;
mod tray;
mod types;
#[cfg(target_os = "windows")]
mod win_native;
mod windows_mgr;

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::{Arc, Mutex};
use tauri::http::{header, Response, StatusCode};
use tauri::Manager;
use tauri_plugin_autostart::MacosLauncher;

use state::{AppStateInner, SharedState};

fn serve_media_request(
    history_dir: &Path,
    capture_file: Option<&Path>,
    request: &tauri::http::Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let raw_path = request.uri().path();
    let host = request.uri().host().unwrap_or("");
    let filename = Path::new(raw_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("");

    let full_path = if let Some(cap_p) = capture_file {
        cap_p.to_path_buf()
    } else if host == "thumbs" || raw_path.starts_with("/thumbs/") {
        history_dir.join("thumbs").join(filename)
    } else {
        history_dir.join(filename)
    };

    if filename.is_empty() || !full_path.exists() {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .body(Vec::new())
            .unwrap();
    }

    let mime = match full_path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "mp4" => "video/mp4",
        "gif" => "image/gif",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        _ => "application/octet-stream",
    };

    let Ok(mut file) = File::open(&full_path) else {
        return Response::builder()
            .status(StatusCode::INTERNAL_SERVER_ERROR)
            .body(Vec::new())
            .unwrap();
    };
    let Ok(meta) = file.metadata() else {
        return Response::builder()
            .status(StatusCode::INTERNAL_SERVER_ERROR)
            .body(Vec::new())
            .unwrap();
    };
    let file_len = meta.len();

    // Support HTTP Range headers for smooth <video> seeking & looping in WKWebView / WebView2
    if let Some(range_val) = request.headers().get(header::RANGE).and_then(|v| v.to_str().ok()) {
        if let Some(spec) = range_val.strip_prefix("bytes=") {
            let mut parts = spec.split('-');
            let start = parts
                .next()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
            let end = parts
                .next()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(file_len.saturating_sub(1))
                .min(file_len.saturating_sub(1));

            if start <= end && start < file_len {
                let len = (end - start + 1).min(4 * 1024 * 1024); // cap chunk at 4MB for snappy streaming
                let actual_end = start + len - 1;
                let mut buf = vec![0u8; len as usize];
                if file.seek(SeekFrom::Start(start)).is_ok() && file.read_exact(&mut buf).is_ok() {
                    return Response::builder()
                        .status(StatusCode::PARTIAL_CONTENT)
                        .header(header::CONTENT_TYPE, mime)
                        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                        .header(header::ACCEPT_RANGES, "bytes")
                        .header(
                            header::CONTENT_RANGE,
                            format!("bytes {start}-{actual_end}/{file_len}"),
                        )
                        .header(header::CONTENT_LENGTH, len.to_string())
                        .body(buf)
                        .unwrap();
                }
            }
        }
    }

    let mut all = Vec::with_capacity(file_len as usize);
    let _ = file.read_to_end(&mut all);
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, all.len().to_string())
        .body(all)
        .unwrap()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Use a balanced 4-worker Tokio runtime (low RAM while preventing worker starvation
    // when dialogs, capture I/O, and WebView2 IPC run concurrently on Windows).
    let _lean_rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .max_blocking_threads(8)
        .thread_stack_size(512 * 1024)
        .enable_all()
        .build()
        .expect("failed to build lean tokio runtime");
    tauri::async_runtime::set(_lean_rt.handle().clone());

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let app_c = app.clone();
            tauri::async_runtime::spawn(async move {
                windows_mgr::open_dashboard(&app_c);
            });
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .register_uri_scheme_protocol("snapyra-media", |ctx, request| {
            let raw_path = request.uri().path();
            let host = request.uri().host().unwrap_or("");
            let is_capture = host == "capture" || raw_path.starts_with("/capture/");
            let is_pin = host == "pins" || raw_path.starts_with("/pins/");
            let filename = Path::new(raw_path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("");
            let (history_dir, direct_path) = {
                let g = ctx.app_handle().state::<SharedState>();
                let lock = g.lock().unwrap();
                let dp = if is_capture {
                    lock.capture_files.get(filename).cloned()
                } else if is_pin {
                    lock.pin_files.get(filename).cloned()
                } else {
                    None
                };
                (lock.history_dir.clone(), dp)
            };
            serve_media_request(&history_dir, direct_path.as_deref(), &request)
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let shared: SharedState = Arc::new(Mutex::new(AppStateInner::init(&handle)));
            let initial_settings = shared.lock().unwrap().settings.clone();
            app.manage(shared);
            platform::init_app_handle(&handle);

            macos_ext::set_app_appearance(&handle, &initial_settings.theme);
            tray::init_tray(&handle)?;
            windows_mgr::register_all_shortcuts(&handle);

            // Handle popup Pin context menu item clicks globally
            app.on_menu_event(|app_h, ev| {
                let id = ev.id().as_ref();
                if id.starts_with("pin:") {
                    windows_mgr::handle_pin_menu_action(app_h, id);
                }
            });

            // Silent background startup when launched at login (--hidden)
            if macos_ext::was_opened_as_hidden_or_login() {
                if initial_settings.hide_dock_when_closed {
                    macos_ext::set_dock_visible(&handle, false);
                }
                platform::schedule_memory_trim();
            } else {
                windows_mgr::open_dashboard(&handle);
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::capture_start,
            commands::capture_session_ready,
            commands::capture_complete_copy,
            commands::capture_complete_save,
            commands::capture_complete_pin,
            commands::capture_run_ocr,
            commands::capture_copy_text,
            commands::capture_open_url,
            commands::capture_overlay_ready,
            commands::capture_cancel,
            commands::record_start,
            commands::record_pause,
            commands::record_resume,
            commands::record_stop,
            commands::record_cancel,
            commands::record_get_state,
            commands::record_hud_move_by,
            commands::scroll_start,
            commands::scroll_finish,
            commands::scroll_cancel,
            commands::scroll_get_state,
            commands::scroll_hud_move_by,
            commands::record_preview_get,
            commands::record_copy_file,
            commands::record_save_as,
            commands::record_export_gif,
            commands::record_reveal_file,
            commands::record_delete,
            commands::pin_create_from_clipboard,
            commands::pin_create_from_image,
            commands::pin_get_payload,
            commands::pin_update_image,
            commands::pin_copy_image,
            commands::pin_move_by,
            commands::pin_set_zoom,
            commands::pin_set_opacity,
            commands::pin_toggle_thumbnail,
            commands::pin_toggle_click_through,
            commands::pin_update_state,
            commands::pin_show_context_menu,
            commands::pin_close,
            commands::pin_list,
            commands::pin_focus,
            commands::pin_toggle_all,
            commands::pin_close_all,
            commands::history_list,
            commands::history_get_image,
            commands::history_delete,
            commands::history_clear,
            commands::history_copy,
            commands::history_pin,
            commands::history_run_ocr,
            commands::history_open_recording,
            commands::history_export_gif,
            commands::history_reveal,
            commands::settings_get,
            commands::settings_update,
            commands::theme_get_resolved,
            commands::settings_choose_dir,
            commands::system_info,
            commands::system_request_permission,
            commands::system_open_privacy_settings,
            commands::dashboard_show,
            commands::app_relaunch,
            commands::system_check_update,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Snapyra Tauri app");

    app.run(|app_handle, event| match event {
        tauri::RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() {
                api.prevent_exit();
            }
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            if !has_visible_windows {
                windows_mgr::open_dashboard(app_handle);
            }
        }
        _ => {}
    });
}
