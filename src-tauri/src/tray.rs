use std::sync::Mutex;
use tauri::image::Image;
use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager};

use crate::state::SharedState;

pub const TRAY_ID: &str = "snapyra-tray";

static LAST_TRAY_TITLE: Mutex<Option<String>> = Mutex::new(None);

fn load_tray_icon(app: &AppHandle) -> Option<Image<'static>> {
    let candidates = [
        app.path().resource_dir().ok().map(|d| d.join("trayTemplate.png")),
        app.path().resource_dir().ok().map(|d| d.join("icon.png")),
        std::env::current_dir().ok().map(|d| d.join("src-tauri/icons/trayTemplate.png")),
        std::env::current_dir().ok().map(|d| d.join("icons/trayTemplate.png")),
        std::env::current_dir().ok().map(|d| d.join("build/trayTemplate.png")),
    ];

    for cand in candidates.into_iter().flatten() {
        if cand.exists() {
            if let Ok(bytes) = std::fs::read(&cand) {
                if let Ok(img) = Image::from_bytes(&bytes) {
                    return Some(img.to_owned());
                }
            }
        }
    }
    app.default_window_icon()
        .map(|i| Image::new_owned(i.rgba().to_vec(), i.width(), i.height()))
}

pub fn init_tray(app: &AppHandle) -> tauri::Result<()> {
    let mut builder = TrayIconBuilder::with_id(TRAY_ID).tooltip("Snapyra");

    if let Some(icon) = load_tray_icon(app) {
        #[cfg(target_os = "macos")]
        {
            builder = builder.icon_templated(icon);
        }
        #[cfg(not(target_os = "macos"))]
        {
            builder = builder.icon(icon);
        }
    }

    let _tray = builder
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            match id {
                "capture" => {
                    let app_c = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = crate::windows_mgr::start_capture(&app_c, "standard", false).await;
                    });
                }
                "record" => {
                    let app_c = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = crate::windows_mgr::start_capture(&app_c, "record", false).await;
                    });
                }
                "quick_ocr" => {
                    let app_c = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = crate::windows_mgr::start_capture(&app_c, "ocr", false).await;
                    });
                }
                "rec_stop" => {
                    let app_c = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = crate::recording::stop_recording(&app_c).await;
                    });
                }
                "rec_pause_resume" => {
                    crate::recording::toggle_pause_resume(app);
                }
                "rec_cancel" => {
                    let app_c = app.clone();
                    tauri::async_runtime::spawn(async move {
                        crate::recording::cancel_recording(&app_c);
                    });
                }
                "pin_clipboard" => {
                    let app_c = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = crate::windows_mgr::create_pin_from_clipboard(&app_c);
                    });
                }
                "toggle_all_pins" => {
                    let app_c = app.clone();
                    tauri::async_runtime::spawn(async move {
                        crate::windows_mgr::toggle_all_pins(&app_c);
                    });
                }
                "disable_click_through" => {
                    let app_c = app.clone();
                    tauri::async_runtime::spawn(async move {
                        crate::windows_mgr::disable_all_click_through(&app_c);
                    });
                }
                "close_all_pins" => {
                    let app_c = app.clone();
                    tauri::async_runtime::spawn(async move {
                        crate::windows_mgr::close_all_pins(&app_c);
                    });
                }
                "open_dashboard" => {
                    let app_c = app.clone();
                    tauri::async_runtime::spawn(async move {
                        crate::windows_mgr::open_dashboard(&app_c);
                    });
                }
                "quit" => {
                    crate::recording::cancel_recording(app);
                    crate::scroll_capture::cancel_scroll_capture(app);
                    app.exit(0);
                }
                _ => {}
            }
        })
        .build(app)?;

    rebuild_tray_menu(app);
    Ok(())
}

pub fn update_tray_recording_title(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let Some(tray) = app.tray_by_id(TRAY_ID) else {
            return;
        };
        let state = app.state::<SharedState>();
        let rec_snapshot = state
            .lock()
            .unwrap()
            .recording
            .as_ref()
            .map(|r| r.live_state.clone());

        let title = if let Some(ref st) = rec_snapshot {
            match st.status.as_str() {
                "recording" => format!(
                    " ● {:02}:{:02}",
                    st.elapsed_sec / 60,
                    st.elapsed_sec % 60
                ),
                "paused" => format!(
                    " ⏸ {:02}:{:02}",
                    st.elapsed_sec / 60,
                    st.elapsed_sec % 60
                ),
                "countdown" => format!(" {}…", st.countdown_remaining.unwrap_or(3)),
                "processing" => " 保存中…".into(),
                _ => String::new(),
            }
        } else {
            String::new()
        };

        let should_update = {
            let mut last = LAST_TRAY_TITLE.lock().unwrap();
            if last.as_deref() == Some(title.as_str()) {
                false
            } else {
                *last = Some(title.clone());
                true
            }
        };
        if should_update {
            let _ = tray.set_title(Some(&title));
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
}

pub fn rebuild_tray_menu(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };

    let state = app.state::<SharedState>();
    let (pins_count, has_click_through, rec_snapshot) = {
        let guard = state.lock().unwrap();
        let count = guard.pins.len();
        let ct = guard.pins.values().any(|p| p.payload.click_through);
        let rec = guard.recording.as_ref().map(|r| r.live_state.clone());
        (count, ct, rec)
    };

    update_tray_recording_title(app);

    let mod_str = if cfg!(target_os = "macos") {
        "⌘⇧"
    } else {
        "Ctrl+Shift+"
    };

    let mut mb = MenuBuilder::new(app);

    if let Some(st) = rec_snapshot {
        let stop_item = MenuItemBuilder::with_id("rec_stop", format!("⏹ 停止录屏并保存 ({mod_str}R)")).build(app);
        let pause_label = if st.status == "paused" {
            "▶ 继续录屏"
        } else {
            "⏸ 暂停录屏"
        };
        let pause_item = MenuItemBuilder::with_id("rec_pause_resume", pause_label)
            .enabled(st.status == "recording" || st.status == "paused")
            .build(app);
        let cancel_item = MenuItemBuilder::with_id("rec_cancel", "✕ 放弃本次录屏").build(app);
        if let (Ok(s), Ok(p), Ok(c), Ok(sep)) = (stop_item, pause_item, cancel_item, PredefinedMenuItem::separator(app)) {
            mb = mb.item(&s).item(&p).item(&c).item(&sep);
        }
    } else {
        let cap = MenuItemBuilder::with_id("capture", format!("截屏 (F1 / {mod_str}A)")).build(app);
        let rec = MenuItemBuilder::with_id("record", format!("录屏 ({mod_str}R)")).build(app);
        let ocr = MenuItemBuilder::with_id("quick_ocr", format!("OCR 识字 ({mod_str}O)")).build(app);
        if let (Ok(c), Ok(r), Ok(o), Ok(sep)) = (cap, rec, ocr, PredefinedMenuItem::separator(app)) {
            mb = mb.item(&c).item(&r).item(&o).item(&sep);
        }
    }

    if let Ok(pin_clip) = MenuItemBuilder::with_id("pin_clipboard", format!("从剪贴板贴图 (F3 / {mod_str}P)")).build(app) {
        mb = mb.item(&pin_clip);
    }
    if let Ok(toggle_pins) = MenuItemBuilder::with_id("toggle_all_pins", format!("显示 / 隐藏全部贴图 ({pins_count})"))
        .enabled(pins_count > 0)
        .build(app)
    {
        mb = mb.item(&toggle_pins);
    }
    if has_click_through {
        if let Ok(ct_item) = MenuItemBuilder::with_id("disable_click_through", "解除所有贴图鼠标穿透").build(app) {
            mb = mb.item(&ct_item);
        }
    }
    if let Ok(close_pins) = MenuItemBuilder::with_id("close_all_pins", "关闭全部贴图")
        .enabled(pins_count > 0)
        .build(app)
    {
        mb = mb.item(&close_pins);
    }

    if let (Ok(sep1), Ok(dash), Ok(sep2), Ok(quit)) = (
        PredefinedMenuItem::separator(app),
        MenuItemBuilder::with_id("open_dashboard", format!("打开主面板 ({mod_str}D)")).build(app),
        PredefinedMenuItem::separator(app),
        MenuItemBuilder::with_id("quit", "退出 Snapyra").build(app),
    ) {
        mb = mb.item(&sep1).item(&dash).item(&sep2).item(&quit);
    }

    if let Ok(menu) = mb.build() {
        let _ = tray.set_menu(Some(menu));
    }
}
