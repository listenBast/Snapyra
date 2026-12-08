//! Native macOS floating HUDs (recording control bar & scrolling-capture bar).
//!
//! Built from plain AppKit + CoreAnimation so recording / scroll capture never
//! spins up a WKWebView process (~25 MB WebContent + ~18 MB GPU + ~5 MB network).
//! Non-macOS platforms keep using the tiny WebView HUD fallback.

#[cfg(target_os = "macos")]
mod inner {
    use crate::macos_ext::{cg_release, cg_rgba, primary_screen_height, CGPoint, CGRect, CGSize};
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    use objc2::{msg_send, sel};
    use std::ffi::CString;
    use std::sync::{Mutex, Once, OnceLock};
    use tauri::AppHandle;

    const KIND_RECORD: u8 = 1;
    const KIND_SCROLL: u8 = 2;

    const TAG_REC_PAUSE: isize = 1;
    const TAG_REC_STOP: isize = 2;
    const TAG_REC_DISCARD: isize = 3;
    const TAG_SCROLL_PIN: isize = 11;
    const TAG_SCROLL_COPY: isize = 12;
    const TAG_SCROLL_CANCEL: isize = 13;

    // NSWindowCollectionBehavior
    const CAN_JOIN_ALL_SPACES: usize = 1 << 0;
    const STATIONARY: usize = 1 << 4;
    const FULL_SCREEN_AUXILIARY: usize = 1 << 8;

    #[derive(Clone, Copy, Default)]
    #[allow(dead_code)]
    struct HudHandles {
        window: usize,
        kind: u8,
        dark: bool,
        dot: usize,
        primary_text: usize,
        secondary_text: usize,
        badge_bg: usize,
        badge_text: usize,
        btn_a: usize,
        btn_b: usize,
        btn_c: usize,
        /// 0 = none, 1 = pulsing, 2 = static
        dot_mode: u8,
        dot_rgb: (u8, u8, u8),
    }

    static HUD: Mutex<Option<HudHandles>> = Mutex::new(None);
    static HUD_APP: OnceLock<AppHandle> = OnceLock::new();
    static TARGET_OBJ: OnceLock<usize> = OnceLock::new();
    static REGISTER: Once = Once::new();

    // ---------------- ObjC helpers ----------------

    unsafe fn ns_string(s: &str) -> *mut AnyObject {
        let c = CString::new(s).unwrap_or_default();
        let cls = AnyClass::get("NSString").unwrap();
        msg_send![cls, stringWithUTF8String: c.as_ptr()]
    }

    unsafe fn ns_color(r: f64, g: f64, b: f64, a: f64) -> *mut AnyObject {
        let cls = AnyClass::get("NSColor").unwrap();
        msg_send![cls, colorWithSRGBRed: r, green: g, blue: b, alpha: a]
    }

    fn hex(c: u32) -> (f64, f64, f64) {
        (
            ((c >> 16) & 0xff) as f64 / 255.0,
            ((c >> 8) & 0xff) as f64 / 255.0,
            (c & 0xff) as f64 / 255.0,
        )
    }

    unsafe fn rect(x: f64, y: f64, w: f64, h: f64) -> CGRect {
        CGRect {
            origin: CGPoint { x, y },
            size: CGSize { width: w, height: h },
        }
    }

    unsafe fn app_is_dark() -> bool {
        let Some(app_cls) = AnyClass::get("NSApplication") else {
            return false;
        };
        let ns_app: *mut AnyObject = msg_send![app_cls, sharedApplication];
        if ns_app.is_null() {
            return false;
        }
        let appearance: *mut AnyObject = msg_send![ns_app, effectiveAppearance];
        if appearance.is_null() {
            return false;
        }
        let name: *mut AnyObject = msg_send![appearance, name];
        if name.is_null() {
            return false;
        }
        let cstr: *const std::ffi::c_char = msg_send![name, UTF8String];
        if cstr.is_null() {
            return false;
        }
        std::ffi::CStr::from_ptr(cstr).to_string_lossy().contains("Dark")
    }

    unsafe fn layer_set_bg(layer: *mut AnyObject, rgb: (f64, f64, f64), a: f64) {
        let c = cg_rgba(rgb.0, rgb.1, rgb.2, a);
        let _: () = msg_send![layer, setBackgroundColor: c];
        cg_release(c);
    }

    unsafe fn text_layer_set(layer: *mut AnyObject, s: &str) {
        let ns = ns_string(s);
        let _: () = msg_send![layer, setString: ns];
    }

    unsafe fn text_layer_color(layer: *mut AnyObject, rgb: (f64, f64, f64), a: f64) {
        let c = cg_rgba(rgb.0, rgb.1, rgb.2, a);
        let _: () = msg_send![layer, setForegroundColor: c];
        cg_release(c);
    }

    unsafe fn make_text_layer(
        parent: *mut AnyObject,
        frame: CGRect,
        font_size: f64,
        weight: f64,
        mono: bool,
        rgb: (f64, f64, f64),
        alpha: f64,
        align: &str,
        scale: f64,
    ) -> *mut AnyObject {
        let text_cls = AnyClass::get("CATextLayer").unwrap();
        let font_cls = AnyClass::get("NSFont").unwrap();
        let layer: *mut AnyObject = msg_send![text_cls, layer];
        let font: *mut AnyObject = if mono {
            msg_send![font_cls, monospacedDigitSystemFontOfSize: font_size, weight: weight]
        } else {
            msg_send![font_cls, systemFontOfSize: font_size, weight: weight]
        };
        let _: () = msg_send![layer, setFrame: frame];
        let _: () = msg_send![layer, setFont: font as *const std::ffi::c_void];
        let _: () = msg_send![layer, setFontSize: font_size];
        let _: () = msg_send![layer, setAlignmentMode: ns_string(align)];
        let _: () = msg_send![layer, setTruncationMode: ns_string("end")];
        let _: () = msg_send![layer, setContentsScale: scale];
        text_layer_color(layer, rgb, alpha);
        let _: () = msg_send![parent, addSublayer: layer];
        layer
    }

    unsafe fn symbol_image(name: &str, point: f64) -> *mut AnyObject {
        let img_cls = AnyClass::get("NSImage").unwrap();
        let nil: *mut AnyObject = std::ptr::null_mut();
        let img: *mut AnyObject =
            msg_send![img_cls, imageWithSystemSymbolName: ns_string(name), accessibilityDescription: nil];
        if img.is_null() {
            return img;
        }
        if let Some(cfg_cls) = AnyClass::get("NSImageSymbolConfiguration") {
            let cfg: *mut AnyObject =
                msg_send![cfg_cls, configurationWithPointSize: point, weight: 0.4f64];
            if !cfg.is_null() {
                let configured: *mut AnyObject = msg_send![img, imageWithSymbolConfiguration: cfg];
                if !configured.is_null() {
                    return configured;
                }
            }
        }
        img
    }

    // ---------------- Runtime classes ----------------

    extern "C" fn hud_action(_this: *mut AnyObject, _cmd: Sel, sender: *mut AnyObject) {
        if sender.is_null() {
            return;
        }
        let tag: isize = unsafe { msg_send![sender, tag] };
        let Some(app) = HUD_APP.get().cloned() else { return };
        match tag {
            TAG_REC_PAUSE => {
                std::thread::spawn(move || crate::recording::toggle_pause_resume(&app));
            }
            TAG_REC_STOP => {
                tauri::async_runtime::spawn(async move {
                    let _ = crate::recording::stop_recording(&app).await;
                });
            }
            TAG_REC_DISCARD => {
                std::thread::spawn(move || crate::recording::cancel_recording(&app));
            }
            TAG_SCROLL_PIN | TAG_SCROLL_COPY => {
                unsafe { set_scroll_buttons_enabled(false) };
                let action = if tag == TAG_SCROLL_PIN { "pin" } else { "copy" };
                std::thread::spawn(move || {
                    let _ = crate::scroll_capture::finish_scroll_capture(&app, action);
                });
            }
            TAG_SCROLL_CANCEL => {
                std::thread::spawn(move || crate::scroll_capture::cancel_scroll_capture(&app));
            }
            _ => {}
        }
    }

    extern "C" fn accepts_first_mouse(_this: *mut AnyObject, _cmd: Sel, _event: *mut AnyObject) -> Bool {
        Bool::YES
    }

    extern "C" fn can_move_window(_this: *mut AnyObject, _cmd: Sel) -> Bool {
        Bool::YES
    }

    extern "C" fn pill_mouse_down(this: *mut AnyObject, _cmd: Sel, event: *mut AnyObject) {
        unsafe {
            let win: *mut AnyObject = msg_send![this, window];
            if !win.is_null() && !event.is_null() {
                let _: () = msg_send![win, performWindowDragWithEvent: event];
            }
        }
    }

    unsafe fn register_classes() {
        REGISTER.call_once(|| {
            if let Some(ns_object) = AnyClass::get("NSObject") {
                if let Some(mut b) = ClassBuilder::new("SnapAuraHudTarget", ns_object) {
                    b.add_method(
                        sel!(onHudAction:),
                        hud_action as extern "C" fn(*mut AnyObject, Sel, *mut AnyObject),
                    );
                    b.register();
                }
            }
            if let Some(effect) = AnyClass::get("NSVisualEffectView") {
                if let Some(mut b) = ClassBuilder::new("SnapAuraHudPill", effect) {
                    b.add_method(
                        sel!(mouseDown:),
                        pill_mouse_down as extern "C" fn(*mut AnyObject, Sel, *mut AnyObject),
                    );
                    b.add_method(
                        sel!(acceptsFirstMouse:),
                        accepts_first_mouse as extern "C" fn(*mut AnyObject, Sel, *mut AnyObject) -> Bool,
                    );
                    b.add_method(
                        sel!(mouseDownCanMoveWindow),
                        can_move_window as extern "C" fn(*mut AnyObject, Sel) -> Bool,
                    );
                    b.register();
                }
            }
            if let Some(button) = AnyClass::get("NSButton") {
                if let Some(mut b) = ClassBuilder::new("SnapAuraHudButton", button) {
                    b.add_method(
                        sel!(acceptsFirstMouse:),
                        accepts_first_mouse as extern "C" fn(*mut AnyObject, Sel, *mut AnyObject) -> Bool,
                    );
                    b.register();
                }
            }
            if let Some(cls) = AnyClass::get("SnapAuraHudTarget") {
                let obj: *mut AnyObject = msg_send![cls, new];
                let _ = TARGET_OBJ.set(obj as usize);
            }
        });
    }

    // ---------------- Building blocks ----------------

    struct Palette {
        text: (f64, f64, f64),
        muted: (f64, f64, f64),
        chip_bg: ((f64, f64, f64), f64),
        accent_sky: (f64, f64, f64),
    }

    fn palette(dark: bool) -> Palette {
        if dark {
            Palette {
                text: hex(0xf1f5f9),
                muted: hex(0xcbd5e1),
                chip_bg: (hex(0xffffff), 0.10),
                accent_sky: hex(0x7dd3fc),
            }
        } else {
            Palette {
                text: hex(0x0f172a),
                muted: hex(0x475569),
                chip_bg: (hex(0x0f172a), 0.08),
                accent_sky: hex(0x0284c7),
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    unsafe fn make_button(
        parent: *mut AnyObject,
        frame: CGRect,
        symbol: &str,
        symbol_pt: f64,
        title: Option<&str>,
        tint: (f64, f64, f64),
        bg: Option<((f64, f64, f64), f64)>,
        tag: isize,
        tooltip: &str,
    ) -> *mut AnyObject {
        let cls = AnyClass::get("SnapAuraHudButton")
            .or_else(|| AnyClass::get("NSButton"))
            .unwrap();
        let alloc: *mut AnyObject = msg_send![cls, alloc];
        let btn: *mut AnyObject = msg_send![alloc, initWithFrame: frame];
        let _: () = msg_send![btn, setBordered: Bool::NO];
        let _: () = msg_send![btn, setTitle: ns_string(title.unwrap_or(""))];
        let img = symbol_image(symbol, symbol_pt);
        if !img.is_null() {
            let _: () = msg_send![btn, setImage: img];
        }
        // NSImageOnly = 1, NSImageLeft = 2 (kept snug against the title)
        let pos: usize = if title.is_some() { 2 } else { 1 };
        let _: () = msg_send![btn, setImagePosition: pos];
        if title.is_some() {
            let _: () = msg_send![btn, setImageHugsTitle: Bool::YES];
        }
        if title.is_some() {
            let font_cls = AnyClass::get("NSFont").unwrap();
            let font: *mut AnyObject = msg_send![font_cls, systemFontOfSize: 12.0f64, weight: 0.3f64];
            let _: () = msg_send![btn, setFont: font];
        }
        let _: () = msg_send![btn, setContentTintColor: ns_color(tint.0, tint.1, tint.2, 1.0)];
        let _: () = msg_send![btn, setWantsLayer: Bool::YES];
        let layer: *mut AnyObject = msg_send![btn, layer];
        if !layer.is_null() {
            let _: () = msg_send![layer, setCornerRadius: frame.size.height / 2.0];
            if let Some((rgb, a)) = bg {
                layer_set_bg(layer, rgb, a);
            }
        }
        if let Some(target) = TARGET_OBJ.get() {
            let _: () = msg_send![btn, setTarget: *target as *mut AnyObject];
            let _: () = msg_send![btn, setAction: sel!(onHudAction:)];
        }
        let _: () = msg_send![btn, setTag: tag];
        let _: () = msg_send![btn, setToolTip: ns_string(tooltip)];
        let _: () = msg_send![parent, addSubview: btn];
        let _: () = msg_send![btn, release];
        btn
    }

    unsafe fn make_panel(x: f64, y: f64, w: f64, h: f64) -> Option<(*mut AnyObject, *mut AnyObject, *mut AnyObject, f64)> {
        let panel_cls = AnyClass::get("NSPanel")?;
        let scr_h = primary_screen_height();
        // Keep the same outer footprint as the old 286/340x48 WebView HUD, with a 2px breathing
        // margin so the window shadow renders cleanly around the rounded pill.
        let inset = 2.0;
        let (pw, ph) = (w - inset * 2.0, h - inset * 2.0);
        let frame = rect(x + inset, scr_h - (y + inset + ph), pw, ph);
        let alloc: *mut AnyObject = msg_send![panel_cls, alloc];
        // NSWindowStyleMaskBorderless (0) | NSWindowStyleMaskNonactivatingPanel (1 << 7)
        let style: usize = 1 << 7;
        let panel: *mut AnyObject = msg_send![
            alloc,
            initWithContentRect: frame,
            styleMask: style,
            backing: 2usize,
            defer: Bool::NO
        ];
        if panel.is_null() {
            return None;
        }
        let color_cls = AnyClass::get("NSColor")?;
        let clear: *mut AnyObject = msg_send![color_cls, clearColor];
        let _: () = msg_send![panel, setReleasedWhenClosed: Bool::NO];
        let _: () = msg_send![panel, setOpaque: Bool::NO];
        let _: () = msg_send![panel, setBackgroundColor: clear];
        let _: () = msg_send![panel, setHasShadow: Bool::YES];
        let _: () = msg_send![panel, setFloatingPanel: Bool::YES];
        let _: () = msg_send![panel, setBecomesKeyOnlyIfNeeded: Bool::YES];
        let _: () = msg_send![panel, setHidesOnDeactivate: Bool::NO];
        let _: () = msg_send![panel, setMovableByWindowBackground: Bool::YES];
        let _: () = msg_send![panel, setLevel: 27isize];
        let behavior: usize = CAN_JOIN_ALL_SPACES | FULL_SCREEN_AUXILIARY | STATIONARY;
        let _: () = msg_send![panel, setCollectionBehavior: behavior];

        let pill_cls = AnyClass::get("SnapAuraHudPill").or_else(|| AnyClass::get("NSVisualEffectView"))?;
        let pill_frame = rect(0.0, 0.0, pw, ph);
        let pill_alloc: *mut AnyObject = msg_send![pill_cls, alloc];
        let pill: *mut AnyObject = msg_send![pill_alloc, initWithFrame: pill_frame];
        // NSVisualEffectMaterialHUDWindow = 13, BlendingModeBehindWindow = 0, StateActive = 1
        let _: () = msg_send![pill, setMaterial: 13isize];
        let _: () = msg_send![pill, setBlendingMode: 0isize];
        let _: () = msg_send![pill, setState: 1isize];
        let _: () = msg_send![pill, setWantsLayer: Bool::YES];
        let pill_layer: *mut AnyObject = msg_send![pill, layer];
        if !pill_layer.is_null() {
            let _: () = msg_send![pill_layer, setCornerRadius: ph / 2.0];
            let _: () = msg_send![pill_layer, setMasksToBounds: Bool::YES];
        }
        let _: () = msg_send![panel, setContentView: pill];
        let _: () = msg_send![pill, release];

        let scale: f64 = msg_send![panel, backingScaleFactor];
        let scale = if scale >= 1.0 { scale } else { 2.0 };
        Some((panel, pill, pill_layer, scale))
    }

    unsafe fn make_dot(parent_layer: *mut AnyObject, x: f64, h: f64, scale: f64) -> *mut AnyObject {
        let layer_cls = AnyClass::get("CALayer").unwrap();
        let dot: *mut AnyObject = msg_send![layer_cls, layer];
        let d = 10.0;
        let _: () = msg_send![dot, setFrame: rect(x, (h - d) / 2.0, d, d)];
        let _: () = msg_send![dot, setCornerRadius: d / 2.0];
        let _: () = msg_send![dot, setContentsScale: scale];
        let _: () = msg_send![parent_layer, addSublayer: dot];
        dot
    }

    unsafe fn set_dot(h: &mut HudHandles, rgb: (u8, u8, u8), pulse: bool) {
        let dot = h.dot as *mut AnyObject;
        if dot.is_null() {
            return;
        }
        let mode = if pulse { 1 } else { 2 };
        if h.dot_rgb != rgb {
            layer_set_bg(
                dot,
                (rgb.0 as f64 / 255.0, rgb.1 as f64 / 255.0, rgb.2 as f64 / 255.0),
                1.0,
            );
            h.dot_rgb = rgb;
        }
        if h.dot_mode != mode {
            let _: () = msg_send![dot, removeAllAnimations];
            if pulse {
                if let (Some(anim_cls), Some(num_cls)) =
                    (AnyClass::get("CABasicAnimation"), AnyClass::get("NSNumber"))
                {
                    let anim: *mut AnyObject = msg_send![anim_cls, animationWithKeyPath: ns_string("opacity")];
                    let from: *mut AnyObject = msg_send![num_cls, numberWithDouble: 1.0f64];
                    let to: *mut AnyObject = msg_send![num_cls, numberWithDouble: 0.35f64];
                    let _: () = msg_send![anim, setFromValue: from];
                    let _: () = msg_send![anim, setToValue: to];
                    let _: () = msg_send![anim, setDuration: 0.85f64];
                    let _: () = msg_send![anim, setAutoreverses: Bool::YES];
                    let _: () = msg_send![anim, setRepeatCount: f32::MAX];
                    let _: () = msg_send![dot, addAnimation: anim, forKey: ns_string("pulse")];
                }
            }
            h.dot_mode = mode;
        }
    }

    unsafe fn begin_tx() {
        if let Some(tx) = AnyClass::get("CATransaction") {
            let _: () = msg_send![tx, begin];
            let _: () = msg_send![tx, setDisableActions: Bool::YES];
        }
    }

    unsafe fn commit_tx() {
        if let Some(tx) = AnyClass::get("CATransaction") {
            let _: () = msg_send![tx, commit];
        }
    }

    unsafe fn close_on_main() {
        let old = HUD.lock().unwrap().take();
        if let Some(h) = old {
            let win = h.window as *mut AnyObject;
            if !win.is_null() {
                let nil: *mut AnyObject = std::ptr::null_mut();
                let _: () = msg_send![win, orderOut: nil];
                let _: () = msg_send![win, close];
                let _: () = msg_send![win, release];
            }
        }
    }

    unsafe fn set_button_enabled(btn: usize, enabled: bool) {
        let b = btn as *mut AnyObject;
        if b.is_null() {
            return;
        }
        let _: () = msg_send![b, setEnabled: Bool::new(enabled)];
        let _: () = msg_send![b, setAlphaValue: if enabled { 1.0f64 } else { 0.45f64 }];
    }

    unsafe fn set_scroll_buttons_enabled(enabled: bool) {
        let h = *HUD.lock().unwrap();
        if let Some(h) = h.filter(|h| h.kind == KIND_SCROLL) {
            set_button_enabled(h.btn_a, enabled);
            set_button_enabled(h.btn_b, enabled);
            set_button_enabled(h.btn_c, enabled);
        }
    }

    // ---------------- Public API ----------------

    pub fn show_record(app: &AppHandle, x: f64, y: f64, fps: u32, format: &str, countdown: Option<u32>) -> bool {
        let _ = HUD_APP.set(app.clone());
        let badge = if format == "gif" { "GIF".to_string() } else { format!("{fps}P") };
        let _ = app.run_on_main_thread(move || unsafe {
            register_classes();
            close_on_main();
            let (w, h) = (286.0, 48.0);
            let Some((panel, pill, pill_layer, scale)) = make_panel(x, y, w, h) else { return };
            let dark = app_is_dark();
            let p = palette(dark);
            let ih = h - 4.0; // inner pill height
            let iw = w - 4.0;

            begin_tx();
            let dot = make_dot(pill_layer, 14.0, ih, scale);
            let timer = make_text_layer(pill_layer, rect(32.0, (ih - 18.0) / 2.0, 70.0, 18.0), 14.0, 0.3, true, p.text, 1.0, "left", scale);
            let layer_cls = AnyClass::get("CALayer").unwrap();
            let badge_bg: *mut AnyObject = msg_send![layer_cls, layer];
            let _: () = msg_send![badge_bg, setFrame: rect(104.0, (ih - 18.0) / 2.0, 34.0, 18.0)];
            let _: () = msg_send![badge_bg, setCornerRadius: 5.0f64];
            layer_set_bg(badge_bg, p.chip_bg.0, p.chip_bg.1);
            let _: () = msg_send![pill_layer, addSublayer: badge_bg];
            let badge_text = make_text_layer(badge_bg, rect(0.0, 2.5, 34.0, 13.0), 10.0, 0.3, true, p.muted, 1.0, "center", scale);
            text_layer_set(badge_text, &badge);
            commit_tx();

            let discard_x = iw - 8.0 - 28.0;
            let stop_x = discard_x - 4.0 - 62.0;
            let pause_x = stop_x - 4.0 - 28.0;
            let by = (ih - 28.0) / 2.0;
            let pause = make_button(pill, rect(pause_x, by, 28.0, 28.0), "pause.fill", 11.0, None, p.text, Some(p.chip_bg), TAG_REC_PAUSE, "暂停录制");
            let stop = make_button(pill, rect(stop_x, by, 62.0, 28.0), "stop.fill", 9.0, Some("停止"), (1.0, 1.0, 1.0), Some((hex(0xf43f5e), 1.0)), TAG_REC_STOP, "停止录制并保存");
            let discard = make_button(pill, rect(discard_x, by, 28.0, 28.0), "trash", 11.0, None, hex(0x94a3b8), None, TAG_REC_DISCARD, "放弃本次录屏");

            let mut handles = HudHandles {
                window: panel as usize,
                kind: KIND_RECORD,
                dark,
                dot: dot as usize,
                primary_text: timer as usize,
                badge_bg: badge_bg as usize,
                badge_text: badge_text as usize,
                btn_a: pause as usize,
                btn_b: stop as usize,
                btn_c: discard as usize,
                ..Default::default()
            };
            apply_record_state(&mut handles, if countdown.is_some() { "countdown" } else { "recording" }, countdown, 0);
            let _: () = msg_send![panel, orderFrontRegardless];
            *HUD.lock().unwrap() = Some(handles);
        });
        true
    }

    unsafe fn apply_record_state(h: &mut HudHandles, status: &str, countdown: Option<u32>, elapsed: u64) {
        begin_tx();
        let timer = h.primary_text as *mut AnyObject;
        let text = match status {
            "processing" => "保存中".to_string(),
            "countdown" => format!("准备 {}s", countdown.unwrap_or(3)),
            _ => format!("{:02}:{:02}", elapsed / 60, elapsed % 60),
        };
        text_layer_set(timer, &text);
        match status {
            "paused" => set_dot(h, (0xfb, 0xbf, 0x24), false),
            "countdown" | "processing" => set_dot(h, (0x0e, 0xa5, 0xe9), true),
            _ => set_dot(h, (0xf4, 0x3f, 0x5e), true),
        }
        let badge_hidden = status == "processing";
        let _: () = msg_send![h.badge_bg as *mut AnyObject, setHidden: Bool::new(badge_hidden)];
        commit_tx();

        let pause = h.btn_a as *mut AnyObject;
        if !pause.is_null() {
            let hide_pause = status == "countdown" || status == "processing";
            let _: () = msg_send![pause, setHidden: Bool::new(hide_pause)];
            let paused = status == "paused";
            let img = symbol_image(if paused { "play.fill" } else { "pause.fill" }, 11.0);
            if !img.is_null() {
                let _: () = msg_send![pause, setImage: img];
            }
            let _: () = msg_send![pause, setToolTip: ns_string(if paused { "继续录制" } else { "暂停录制" })];
        }
        let processing = status == "processing";
        set_button_enabled(h.btn_b, !processing);
        set_button_enabled(h.btn_c, !processing);
    }

    pub fn update_record(app: &AppHandle, status: &str, countdown: Option<u32>, elapsed: u64) {
        let status = status.to_string();
        let _ = app.run_on_main_thread(move || unsafe {
            let mut guard = HUD.lock().unwrap();
            if let Some(h) = guard.as_mut().filter(|h| h.kind == KIND_RECORD) {
                apply_record_state(h, &status, countdown, elapsed);
            }
        });
    }

    pub fn show_scroll(app: &AppHandle, x: f64, y: f64, width: u32, height: u32) -> bool {
        let _ = HUD_APP.set(app.clone());
        let _ = app.run_on_main_thread(move || unsafe {
            register_classes();
            close_on_main();
            let (w, h) = (340.0, 48.0);
            let Some((panel, pill, pill_layer, scale)) = make_panel(x, y, w, h) else { return };
            let dark = app_is_dark();
            let p = palette(dark);
            let ih = h - 4.0;
            let iw = w - 4.0;

            begin_tx();
            let dot = make_dot(pill_layer, 14.0, ih, scale);
            let status = make_text_layer(pill_layer, rect(32.0, (ih - 16.0) / 2.0, 62.0, 16.0), 12.0, 0.23, false, p.text, 1.0, "left", scale);
            text_layer_set(status, "向下滚动");
            let size = make_text_layer(pill_layer, rect(96.0, (ih - 15.0) / 2.0, 98.0, 15.0), 11.0, 0.0, true, p.muted, 0.85, "left", scale);
            text_layer_set(size, &format!("{width}×{height}"));
            commit_tx();

            let cancel_x = iw - 8.0 - 28.0;
            let done_x = cancel_x - 4.0 - 66.0;
            let pin_x = done_x - 4.0 - 28.0;
            let by = (ih - 28.0) / 2.0;
            let pin = make_button(pill, rect(pin_x, by, 28.0, 28.0), "pin.fill", 11.0, None, p.accent_sky, Some(p.chip_bg), TAG_SCROLL_PIN, "完成并贴图");
            let done = make_button(pill, rect(done_x, by, 66.0, 28.0), "checkmark", 10.0, Some("完成"), (1.0, 1.0, 1.0), Some((hex(0x10b981), 1.0)), TAG_SCROLL_COPY, "完成并复制到剪贴板");
            let cancel = make_button(pill, rect(cancel_x, by, 28.0, 28.0), "trash", 11.0, None, hex(0x94a3b8), None, TAG_SCROLL_CANCEL, "取消");

            let mut handles = HudHandles {
                window: panel as usize,
                kind: KIND_SCROLL,
                dark,
                dot: dot as usize,
                primary_text: status as usize,
                secondary_text: size as usize,
                btn_a: pin as usize,
                btn_b: done as usize,
                btn_c: cancel as usize,
                ..Default::default()
            };
            begin_tx();
            set_dot(&mut handles, (0x0e, 0xa5, 0xe9), true);
            commit_tx();
            let _: () = msg_send![panel, orderFrontRegardless];
            *HUD.lock().unwrap() = Some(handles);
        });
        true
    }

    pub fn update_scroll(app: &AppHandle, max_reached: bool, width: u32, height: u32) {
        let _ = app.run_on_main_thread(move || unsafe {
            let mut guard = HUD.lock().unwrap();
            if let Some(h) = guard.as_mut().filter(|h| h.kind == KIND_SCROLL) {
                begin_tx();
                text_layer_set(h.primary_text as *mut AnyObject, if max_reached { "已达上限" } else { "向下滚动" });
                text_layer_set(h.secondary_text as *mut AnyObject, &format!("{width}×{height}"));
                if max_reached {
                    set_dot(h, (0xfb, 0xbf, 0x24), false);
                }
                commit_tx();
            }
        });
    }

    pub fn close(app: &AppHandle) {
        let _ = app.run_on_main_thread(|| unsafe { close_on_main() });
    }
}

#[cfg(not(target_os = "macos"))]
mod inner {
    use tauri::AppHandle;

    pub fn show_record(_app: &AppHandle, _x: f64, _y: f64, _fps: u32, _format: &str, _countdown: Option<u32>) -> bool {
        false
    }
    pub fn update_record(_app: &AppHandle, _status: &str, _countdown: Option<u32>, _elapsed: u64) {}
    pub fn show_scroll(_app: &AppHandle, _x: f64, _y: f64, _width: u32, _height: u32) -> bool {
        false
    }
    pub fn update_scroll(_app: &AppHandle, _max_reached: bool, _width: u32, _height: u32) {}
    pub fn close(_app: &AppHandle) {}
}

pub use inner::*;
