use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};

use crate::platform::{
    data_url_to_bytes, generate_id, make_thumbnail_data_url, media_url_for_filename, now_ms,
    thumb_url_for_filename,
};
use crate::types::{
    AppSettings, BarcodeItem, CaptureSessionPayload, HistoryItem, PinPayload, PinSummary,
    RecordingLiveState, RecordingResult, Rect, ShortcutStatus, StartRecordingOptions,
};

pub struct ManagedPin {
    pub window_label: String,
    pub payload: PinPayload,
    pub visible: bool,
    pub saved_bounds_before_thumb: Option<Rect>,
    pub base_width: u32,
    pub base_height: u32,
    pub thumbnail_data_url: Option<String>,
    pub image_file_path: Option<PathBuf>,
}

pub struct ActiveRecording {
    pub child: Option<Child>,
    pub native_stop: Option<Arc<AtomicBool>>,
    pub native_paused: Option<Arc<AtomicBool>>,
    pub native_thread: Option<std::thread::JoinHandle<()>>,
    pub options: StartRecordingOptions,
    pub record_id: String,
    pub border_label: String,
    pub hud_label: String,
    pub temp_mp4_path: PathBuf,
    pub live_state: RecordingLiveState,
    pub accumulated_ms: u64,
    pub segment_start_ms: u64,
    pub cancelling: bool,
    pub stopped_result: Option<(f64, u32, u32, u64)>,
}

pub struct AppStateInner {
    pub data_dir: PathBuf,
    pub history_dir: PathBuf,
    pub settings: AppSettings,
    pub history: Vec<HistoryItem>,
    pub capture_sessions: HashMap<String, CaptureSessionPayload>,
    pub capture_files: HashMap<String, PathBuf>,
    pub pin_files: HashMap<String, PathBuf>,
    pub capture_labels: Vec<String>,
    pub capture_primary_label: Option<String>,
    pub pins: HashMap<String, ManagedPin>,
    pub all_pins_hidden: bool,
    pub recording: Option<ActiveRecording>,
    pub scroll_capture: Option<crate::scroll_capture::ActiveScrollSession>,
    pub recording_previews: HashMap<String, RecordingResult>,
    pub shortcut_statuses: Vec<ShortcutStatus>,
    pub capture_verified_ok: bool,
}

pub type SharedState = Arc<Mutex<AppStateInner>>;

impl AppStateInner {
    fn migrate_legacy_snapaura_dir(data_dir: &Path) {
        if data_dir.join("settings.json").exists() {
            return;
        }
        let Some(parent) = data_dir.parent() else {
            return;
        };
        let legacy_dir = parent.join("com.snapaura.desktop");
        if !legacy_dir.exists() || legacy_dir == data_dir {
            return;
        }
        let _ = fs::create_dir_all(data_dir);
        let old_settings = legacy_dir.join("settings.json");
        if old_settings.exists() {
            let _ = fs::copy(&old_settings, data_dir.join("settings.json"));
        }
        let old_hist = legacy_dir.join("history");
        let new_hist = data_dir.join("history");
        if old_hist.exists() {
            let _ = fs::create_dir_all(new_hist.join("thumbs"));
            if let Ok(entries) = fs::read_dir(&old_hist) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    let name = entry.file_name();
                    if p.is_file() {
                        let _ = fs::copy(&p, new_hist.join(&name));
                    }
                }
            }
            if let Ok(thumbs) = fs::read_dir(old_hist.join("thumbs")) {
                for entry in thumbs.flatten() {
                    let p = entry.path();
                    if p.is_file() {
                        let _ = fs::copy(&p, new_hist.join("thumbs").join(entry.file_name()));
                    }
                }
            }
        }
    }

    pub fn init(app: &AppHandle) -> Self {
        let data_dir = app
            .path()
            .app_data_dir()
            .unwrap_or_else(|_| std::env::temp_dir().join("Snapyra"));
        Self::migrate_legacy_snapaura_dir(&data_dir);
        let history_dir = data_dir.join("history");
        let _ = fs::create_dir_all(&history_dir);

        let default_pictures = app
            .path()
            .picture_dir()
            .unwrap_or_else(|_| data_dir.clone())
            .join("Snapyra");

        let settings_path = data_dir.join("settings.json");
        let mut settings: AppSettings = fs::read_to_string(&settings_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();

        if settings.auto_save_dir.is_empty() {
            settings.auto_save_dir = default_pictures.to_string_lossy().to_string();
        }

        let history_index = history_dir.join("index.json");
        let thumbs_dir = history_dir.join("thumbs");
        let _ = fs::create_dir_all(&thumbs_dir);
        let mut migrated_thumbs = false;
        let history: Vec<HistoryItem> = fs::read_to_string(&history_index)
            .ok()
            .and_then(|s| serde_json::from_str::<Vec<HistoryItem>>(&s).ok())
            .unwrap_or_default()
            .into_iter()
            .filter(|i| Path::new(&i.file_path).exists())
            .map(|mut item| {
                // Upgrade legacy snapaura-media:// URLs to snapyra-media:// seamlessly
                if item.thumbnail_data_url.contains("snapaura-media") {
                    item.thumbnail_data_url = item.thumbnail_data_url.replace("snapaura-media", "snapyra-media");
                    migrated_thumbs = true;
                }
                if let Some(ref mut mu) = item.media_url {
                    if mu.contains("snapaura-media") {
                        *mu = mu.replace("snapaura-media", "snapyra-media");
                        migrated_thumbs = true;
                    }
                }
                // Migrate legacy base64 thumbnails out of index.json into standalone JPEG files
                if item.thumbnail_data_url.starts_with("data:image/jpeg")
                    || item.thumbnail_data_url.starts_with("data:image/png")
                {
                    if let Ok(raw) = data_url_to_bytes(&item.thumbnail_data_url) {
                        let ext = if item.thumbnail_data_url.starts_with("data:image/png") {
                            "png"
                        } else {
                            "jpg"
                        };
                        let thumb_name = format!("{}.{ext}", item.id);
                        if fs::write(thumbs_dir.join(&thumb_name), raw).is_ok() {
                            item.thumbnail_data_url = thumb_url_for_filename(&thumb_name);
                            migrated_thumbs = true;
                        }
                    }
                }
                item
            })
            .collect();

        let state = Self {
            data_dir,
            history_dir,
            settings,
            history,
            capture_sessions: HashMap::new(),
            capture_files: HashMap::new(),
            pin_files: HashMap::new(),
            capture_labels: Vec::new(),
            capture_primary_label: None,
            pins: HashMap::new(),
            all_pins_hidden: false,
            recording: None,
            scroll_capture: None,
            recording_previews: HashMap::new(),
            shortcut_statuses: Vec::new(),
            capture_verified_ok: false,
        };
        if migrated_thumbs {
            state.save_history();
        }
        state
    }

    pub fn save_settings(&self) {
        let _ = fs::create_dir_all(&self.data_dir);
        let p = self.data_dir.join("settings.json");
        if let Ok(json) = serde_json::to_string_pretty(&self.settings) {
            let _ = fs::write(p, json);
        }
    }

    pub fn save_history(&self) {
        let _ = fs::create_dir_all(&self.history_dir);
        let p = self.history_dir.join("index.json");
        if let Ok(json) = serde_json::to_string_pretty(&self.history) {
            let _ = fs::write(p, json);
        }
    }

    pub fn add_image_history(
        &mut self,
        png_bytes: &[u8],
        action: &str,
        source_app: Option<String>,
        ocr_text: Option<String>,
    ) -> HistoryItem {
        let id = generate_id("cap");
        let filename = format!("{id}.png");
        let file_path = self.history_dir.join(&filename);
        let _ = fs::create_dir_all(&self.history_dir);
        let _ = fs::write(&file_path, png_bytes);

        let (thumb_data, w, h) = make_thumbnail_data_url(png_bytes, 380);
        let thumb_url = self.store_thumbnail_from_data_url(&id, &thumb_data);
        let item = HistoryItem {
            id,
            created_at: now_ms(),
            media_type: Some("image".into()),
            width: w,
            height: h,
            file_path: file_path.to_string_lossy().to_string(),
            media_url: Some(media_url_for_filename(&filename)),
            thumbnail_data_url: thumb_url,
            duration_sec: None,
            size_bytes: Some(png_bytes.len() as u64),
            ocr_text,
            barcodes: None,
            source_app,
            tags: None,
            action: action.into(),
        };

        self.history.insert(0, item.clone());
        self.trim_history();
        self.save_history();
        item
    }

    pub fn add_recording_history(
        &mut self,
        id: String,
        file_path: &Path,
        format: &str,
        width: u32,
        height: u32,
        duration_sec: f64,
        size_bytes: u64,
        thumbnail_data_url: String,
        source_app: Option<String>,
    ) -> HistoryItem {
        let filename = file_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("recording.mp4");
        let thumb_url = self.store_thumbnail_from_data_url(&id, &thumbnail_data_url);
        let item = HistoryItem {
            id,
            created_at: now_ms(),
            media_type: Some(if format == "gif" { "gif" } else { "video" }.into()),
            width,
            height,
            file_path: file_path.to_string_lossy().to_string(),
            media_url: Some(media_url_for_filename(filename)),
            thumbnail_data_url: thumb_url,
            duration_sec: Some(duration_sec),
            size_bytes: Some(size_bytes),
            ocr_text: None,
            barcodes: None,
            source_app,
            tags: None,
            action: "record".into(),
        };

        self.history.insert(0, item.clone());
        self.trim_history();
        self.save_history();
        item
    }

    pub fn update_history_ocr(
        &mut self,
        id: &str,
        text: String,
        barcodes: Vec<BarcodeItem>,
    ) -> bool {
        if let Some(item) = self.history.iter_mut().find(|i| i.id == id) {
            item.ocr_text = Some(text);
            item.barcodes = Some(barcodes);
            self.save_history();
            return true;
        }
        false
    }

    fn store_thumbnail_from_data_url(&self, id: &str, data_url: &str) -> String {
        if data_url.starts_with("data:image/jpeg") || data_url.starts_with("data:image/png") {
            let ext = if data_url.starts_with("data:image/png") {
                "png"
            } else {
                "jpg"
            };
            if let Ok(raw) = data_url_to_bytes(data_url) {
                let thumbs_dir = self.history_dir.join("thumbs");
                let _ = fs::create_dir_all(&thumbs_dir);
                let name = format!("{id}.{ext}");
                if fs::write(thumbs_dir.join(&name), raw).is_ok() {
                    return thumb_url_for_filename(&name);
                }
            }
        }
        data_url.to_string()
    }

    pub fn remove_history_files(&self, item: &HistoryItem) {
        let _ = fs::remove_file(&item.file_path);
        let thumbs_dir = self.history_dir.join("thumbs");
        let _ = fs::remove_file(thumbs_dir.join(format!("{}.jpg", item.id)));
        let _ = fs::remove_file(thumbs_dir.join(format!("{}.png", item.id)));
    }

    fn trim_history(&mut self) {
        const MAX_HISTORY_BYTES: u64 = 500 * 1024 * 1024; // 500 MB soft cap
        let max_items = self.settings.history_max_items.max(10);
        while self.history.len() > max_items {
            if let Some(removed) = self.history.pop() {
                self.remove_history_files(&removed);
            }
        }
        // Evict oldest items beyond 500 MB total media size (always keep at least 5 newest)
        let mut total_bytes: u64 = self
            .history
            .iter()
            .map(|i| {
                i.size_bytes.unwrap_or_else(|| {
                    fs::metadata(&i.file_path).map(|m| m.len()).unwrap_or(0)
                })
            })
            .sum();
        while total_bytes > MAX_HISTORY_BYTES && self.history.len() > 5 {
            if let Some(removed) = self.history.pop() {
                let sz = removed.size_bytes.unwrap_or_else(|| {
                    fs::metadata(&removed.file_path).map(|m| m.len()).unwrap_or(0)
                });
                total_bytes = total_bytes.saturating_sub(sz);
                self.remove_history_files(&removed);
            }
        }
    }

    pub fn pin_summaries(&self) -> Vec<PinSummary> {
        self.pins
            .values()
            .map(|p| PinSummary {
                id: p.payload.id.clone(),
                kind: p.payload.kind.clone(),
                group: p.payload.group.clone(),
                width: p.payload.width,
                height: p.payload.height,
                zoom: p.payload.zoom,
                opacity: p.payload.opacity,
                thumbnail_mode: p.payload.thumbnail_mode,
                click_through: p.payload.click_through,
                visible: p.visible,
                created_at: p.payload.created_at,
                preview_text: p
                    .payload
                    .text_content
                    .as_ref()
                    .map(|t| t.chars().take(120).collect()),
                color_value: p.payload.color_value.clone(),
                thumbnail_data_url: p.thumbnail_data_url.clone(),
            })
            .collect()
    }
}

pub fn emit_history_updated(app: &AppHandle, state: &SharedState) {
    let list = state.lock().unwrap().history.clone();
    let _ = app.emit("history:updated", list);
}

pub fn emit_pins_updated(app: &AppHandle, state: &SharedState) {
    let summaries = state.lock().unwrap().pin_summaries();
    let _ = app.emit("pin:list", &summaries);
    crate::tray::rebuild_tray_menu(app);
}
