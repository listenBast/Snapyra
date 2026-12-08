use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedWindow {
    pub id: i64,
    pub owner: String,
    pub title: String,
    pub pid: i64,
    pub layer: i64,
    pub bounds: Rect,
}

// Note: TypeScript field name is `box`, so alias cleanly
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrBlockWire {
    pub text: String,
    pub confidence: f32,
    #[serde(rename = "box")]
    pub bbox: Rect,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BarcodeItem {
    pub payload: String,
    pub symbology: String,
    #[serde(rename = "box")]
    pub bbox: Rect,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrResult {
    pub text: String,
    pub blocks: Vec<OcrBlockWire>,
    pub barcodes: Vec<BarcodeItem>,
    pub engine: String,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSessionPayload {
    pub session_id: String,
    pub display_id: u32,
    pub display_bounds: Rect,
    pub scale_factor: f64,
    pub image_data_url: String,
    pub image_width: u32,
    pub image_height: u32,
    pub windows: Vec<DetectedWindow>,
    pub mode: String, // "standard" | "ocr" | "record"
    pub settings: AppSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRecordingOptions {
    pub display_id: u32,
    pub display_bounds: Rect,
    pub scale_factor: f64,
    pub region: Rect,
    pub fps: u32,
    pub audio_mode: String, // "none" | "system" | "mic"
    pub show_cursor: bool,
    pub format: String, // "mp4" | "gif"
    pub countdown_sec: u32,
    pub source_app: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingLiveState {
    pub status: String, // "countdown" | "recording" | "paused" | "processing"
    pub countdown_remaining: Option<u32>,
    pub elapsed_sec: u64,
    pub region: Rect,
    pub display_bounds: Rect,
    pub fps: u32,
    pub audio_mode: String,
    pub format: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingResult {
    pub id: String,
    pub file_path: String,
    pub media_url: String,
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub duration_sec: f64,
    pub size_bytes: u64,
    pub created_at: u64,
    pub source_app: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinPayload {
    pub id: String,
    pub kind: String, // "image" | "text" | "color"
    pub group: String,
    pub image_data_url: Option<String>,
    pub text_content: Option<String>,
    pub color_value: Option<String>,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
    pub zoom: f64,
    pub opacity: f64,
    pub rotation: i32,
    pub flip_x: bool,
    pub flip_y: bool,
    pub thumbnail_mode: bool,
    pub click_through: bool,
    pub show_shadow: bool,
    pub created_at: u64,
    pub source_app: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinSummary {
    pub id: String,
    pub kind: String,
    pub group: String,
    pub width: u32,
    pub height: u32,
    pub zoom: f64,
    pub opacity: f64,
    pub thumbnail_mode: bool,
    pub click_through: bool,
    pub visible: bool,
    pub created_at: u64,
    pub preview_text: Option<String>,
    pub color_value: Option<String>,
    pub thumbnail_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub id: String,
    pub created_at: u64,
    pub media_type: Option<String>, // "image" | "video" | "gif"
    pub width: u32,
    pub height: u32,
    pub file_path: String,
    pub media_url: Option<String>,
    pub thumbnail_data_url: String,
    pub duration_sec: Option<f64>,
    pub size_bytes: Option<u64>,
    pub ocr_text: Option<String>,
    pub barcodes: Option<Vec<BarcodeItem>>,
    pub source_app: Option<String>,
    pub tags: Option<Vec<String>>,
    pub action: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutConfig {
    pub capture: String,
    pub capture_alt: String,
    pub record: String,
    pub pin: String,
    pub pin_alt: String,
    pub quick_ocr: String,
    pub toggle_all_pins: String,
    pub open_dashboard: String,
}

impl Default for ShortcutConfig {
    fn default() -> Self {
        Self {
            capture: "F1".into(),
            capture_alt: "CommandOrControl+Shift+A".into(),
            record: "CommandOrControl+Shift+R".into(),
            pin: "F3".into(),
            pin_alt: "CommandOrControl+Shift+P".into(),
            quick_ocr: "CommandOrControl+Shift+O".into(),
            toggle_all_pins: "CommandOrControl+Shift+H".into(),
            open_dashboard: "CommandOrControl+Shift+D".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub shortcuts: ShortcutConfig,
    pub auto_save_enabled: bool,
    pub auto_save_dir: String,
    pub default_image_format: String,
    pub jpg_quality: u8,
    pub retina_export: bool,
    pub show_magnifier: bool,
    pub auto_detect_windows: bool,
    pub play_sound: bool,
    pub history_max_items: usize,
    pub default_pin_shadow: bool,
    pub theme: String, // "dark" | "light" | "system"
    pub launch_at_login: bool,
    pub start_silent_in_tray: bool,
    pub hide_dock_when_closed: bool,
    pub close_behavior: String, // "tray" | "quit"
    pub record_default_fps: u32,
    pub record_default_audio: String,
    pub record_show_cursor: bool,
    pub record_countdown: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            shortcuts: ShortcutConfig::default(),
            auto_save_enabled: false,
            auto_save_dir: String::new(),
            default_image_format: "png".into(),
            jpg_quality: 92,
            retina_export: true,
            show_magnifier: true,
            auto_detect_windows: true,
            play_sound: false,
            history_max_items: 120,
            default_pin_shadow: true,
            theme: "system".into(),
            launch_at_login: false,
            start_silent_in_tray: true,
            hide_dock_when_closed: false,
            close_behavior: "tray".into(),
            record_default_fps: 30,
            record_default_audio: "none".into(),
            record_show_cursor: true,
            record_countdown: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutStatus {
    pub key: String,
    pub accelerator: String,
    pub registered: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfo {
    pub platform: String,
    pub arch: String,
    pub os_version: String,
    pub screen_recording_granted: bool,
    pub native_helper_ready: bool,
    pub app_version: String,
    pub shortcut_statuses: Vec<ShortcutStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_url: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartScrollCaptureOptions {
    pub display_bounds: Rect,
    pub scale_factor: f64,
    pub region: Rect,
    pub source_app: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrollCaptureLiveState {
    pub status: String,
    pub width: u32,
    pub height: u32,
    pub frame_count: u32,
}

// Command payload structs
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureCopyPayload {
    pub image_data_url: String,
    pub scale_factor: f64,
    pub source_app: Option<String>,
    pub ocr_text: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturePinPayload {
    pub image_data_url: String,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
    pub screen_x: f64,
    pub screen_y: f64,
    pub source_app: Option<String>,
    pub ocr_text: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateImagePinParams {
    pub image_data_url: String,
    pub width: u32,
    pub height: u32,
    pub scale_factor: Option<f64>,
    pub source_app: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveResponse {
    pub saved: bool,
    pub file_path: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GifSaveResponse {
    pub saved: bool,
    pub file_path: Option<String>,
    pub size_bytes: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PinCreatedResponse {
    pub pin_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardPinResponse {
    pub created: bool,
    pub kind: Option<String>,
    pub id: Option<String>,
    pub reason: Option<String>,
}
