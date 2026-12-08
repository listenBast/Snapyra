use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};

use crate::platform::{
    generate_id, make_thumbnail_data_url, media_url_for_filename, now_ms,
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
}

pub struct ActiveRecording {
    pub child: Option<Child>,
    pub options: StartRecordingOptions,
    pub record_id: String,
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
    pub capture_labels: Vec<String>,
    pub pins: HashMap<String, ManagedPin>,
    pub all_pins_hidden: bool,
    pub recording: Option<ActiveRecording>,
    pub recording_previews: HashMap<String, RecordingResult>,
    pub shortcut_statuses: Vec<ShortcutStatus>,
    pub capture_verified_ok: bool,
}

pub type SharedState = Arc<Mutex<AppStateInner>>;

impl AppStateInner {
    pub fn init(app: &AppHandle) -> Self {
        let data_dir = app
            .path()
            .app_data_dir()
            .unwrap_or_else(|_| std::env::temp_dir().join("SnapAura"));
        let history_dir = data_dir.join("history");
        let _ = fs::create_dir_all(&history_dir);

        let default_pictures = app
            .path()
            .picture_dir()
            .unwrap_or_else(|_| data_dir.clone())
            .join("SnapAura");

        let settings_path = data_dir.join("settings.json");
        let mut settings: AppSettings = fs::read_to_string(&settings_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();

        if settings.auto_save_dir.is_empty() {
            settings.auto_save_dir = default_pictures.to_string_lossy().to_string();
        }

        let history_index = history_dir.join("index.json");
        let history: Vec<HistoryItem> = fs::read_to_string(&history_index)
            .ok()
            .and_then(|s| serde_json::from_str::<Vec<HistoryItem>>(&s).ok())
            .unwrap_or_default()
            .into_iter()
            .filter(|i| Path::new(&i.file_path).exists())
            .collect();

        Self {
            data_dir,
            history_dir,
            settings,
            history,
            capture_sessions: HashMap::new(),
            capture_labels: Vec::new(),
            pins: HashMap::new(),
            all_pins_hidden: false,
            recording: None,
            recording_previews: HashMap::new(),
            shortcut_statuses: Vec::new(),
            capture_verified_ok: false,
        }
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

        let (thumb, w, h) = make_thumbnail_data_url(png_bytes, 380);
        let item = HistoryItem {
            id,
            created_at: now_ms(),
            media_type: Some("image".into()),
            width: w,
            height: h,
            file_path: file_path.to_string_lossy().to_string(),
            media_url: Some(media_url_for_filename(&filename)),
            thumbnail_data_url: thumb,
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
        let item = HistoryItem {
            id,
            created_at: now_ms(),
            media_type: Some(if format == "gif" { "gif" } else { "video" }.into()),
            width,
            height,
            file_path: file_path.to_string_lossy().to_string(),
            media_url: Some(media_url_for_filename(filename)),
            thumbnail_data_url,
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

    fn trim_history(&mut self) {
        let max_items = self.settings.history_max_items.max(10);
        while self.history.len() > max_items {
            if let Some(removed) = self.history.pop() {
                let _ = fs::remove_file(&removed.file_path);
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
