#[cfg(target_os = "macos")]
mod inner {
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{msg_send, Encode, Encoding, RefEncode};
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use std::ffi::c_void;
    use std::sync::Mutex;
    use tauri::{ActivationPolicy, AppHandle, WebviewWindow};

    #[repr(C)]
    pub struct CGColor {
        _private: [u8; 0],
    }
    unsafe impl RefEncode for CGColor {
        const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("CGColor", &[]));
    }

    #[repr(C)]
    struct CGPath {
        _private: [u8; 0],
    }
    unsafe impl RefEncode for CGPath {
        const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("CGPath", &[]));
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct CGPoint {
        pub x: f64,
        pub y: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct CGSize {
        pub width: f64,
        pub height: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct CGRect {
        pub origin: CGPoint,
        pub size: CGSize,
    }

    unsafe impl Encode for CGPoint {
        const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
    }
    unsafe impl Encode for CGSize {
        const ENCODING: Encoding = Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
    }
    unsafe impl Encode for CGRect {
        const ENCODING: Encoding = Encoding::Struct("CGRect", &[CGPoint::ENCODING, CGSize::ENCODING]);
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
        fn CGColorCreateGenericRGB(r: f64, g: f64, b: f64, a: f64) -> *mut CGColor;
        fn CGColorRelease(color: *mut CGColor);
        fn CGPathCreateWithRoundedRect(
            rect: CGRect,
            corner_width: f64,
            corner_height: f64,
            transform: *const c_void,
        ) -> *mut CGPath;
        fn CGPathCreateMutable() -> *mut CGPath;
        fn CGPathMoveToPoint(path: *mut CGPath, m: *const c_void, x: f64, y: f64);
        fn CGPathAddLineToPoint(path: *mut CGPath, m: *const c_void, x: f64, y: f64);
        fn CGPathRelease(path: *mut CGPath);
    }

    #[link(name = "QuartzCore", kind = "framework")]
    extern "C" {}

    pub fn cg_rgba(r: f64, g: f64, b: f64, a: f64) -> *mut CGColor {
        unsafe { CGColorCreateGenericRGB(r, g, b, a) }
    }

    pub fn cg_release(c: *mut CGColor) {
        if !c.is_null() {
            unsafe { CGColorRelease(c) }
        }
    }

    #[derive(Clone, Copy)]
    struct NativeBorderHandles {
        window: usize,
        dashed_layer: usize,
        corner_layer: usize,
        badge_layer: usize,
        text_layer: usize,
    }

    static NATIVE_BORDER: Mutex<Option<NativeBorderHandles>> = Mutex::new(None);

    pub unsafe fn primary_screen_height() -> f64 {
        let Some(scr_cls) = AnyClass::get("NSScreen") else {
            return 900.0;
        };
        let screens: *mut AnyObject = msg_send![scr_cls, screens];
        if screens.is_null() {
            return 900.0;
        }
        let primary: *mut AnyObject = msg_send![screens, firstObject];
        if primary.is_null() {
            return 900.0;
        }
        let frame: CGRect = msg_send![primary, frame];
        frame.size.height
    }

    unsafe fn close_native_border_on_main() {
        let old = NATIVE_BORDER.lock().unwrap().take();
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

    unsafe fn set_text_layer_value(text_layer: *mut AnyObject, badge_layer: *mut AnyObject, countdown: Option<u32>) {
        if let Some(n) = countdown.filter(|&v| v > 0) {
            let s = format!("{n}\0");
            if let Some(str_cls) = AnyClass::get("NSString") {
                let ns_s: *mut AnyObject = msg_send![str_cls, stringWithUTF8String: s.as_ptr() as *const i8];
                let _: () = msg_send![text_layer, setString: ns_s];
            }
            let _: () = msg_send![badge_layer, setHidden: Bool::NO];
        } else {
            let _: () = msg_send![badge_layer, setHidden: Bool::YES];
        }
    }

    /// Shows a pure native CoreAnimation dashed border & centered countdown overlay
    /// (zero WKWebView -> ~0.2MB RAM instead of ~55MB, <1ms display latency).
    pub fn native_border_show(
        app: &AppHandle,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        rgb: (f64, f64, f64),
        countdown: Option<u32>,
    ) -> bool {
        let _ = app.run_on_main_thread(move || unsafe {
            close_native_border_on_main();

            let Some(win_cls) = AnyClass::get("NSWindow") else { return };
            let Some(color_cls) = AnyClass::get("NSColor") else { return };
            let Some(shape_cls) = AnyClass::get("CAShapeLayer") else { return };
            let Some(layer_cls) = AnyClass::get("CALayer") else { return };
            let Some(text_cls) = AnyClass::get("CATextLayer") else { return };
            let Some(num_cls) = AnyClass::get("NSNumber") else { return };
            let Some(arr_cls) = AnyClass::get("NSArray") else { return };
            let Some(str_cls) = AnyClass::get("NSString") else { return };
            let Some(font_cls) = AnyClass::get("NSFont") else { return };

            let scr_h = primary_screen_height();
            let ns_frame = CGRect {
                origin: CGPoint { x, y: scr_h - (y + h) },
                size: CGSize { width: w, height: h },
            };

            let alloc: *mut AnyObject = msg_send![win_cls, alloc];
            let ns_win: *mut AnyObject = msg_send![
                alloc,
                initWithContentRect: ns_frame,
                styleMask: 0usize, // NSWindowStyleMaskBorderless
                backing: 2usize,   // NSBackingStoreBuffered
                defer: Bool::NO
            ];
            if ns_win.is_null() {
                return;
            }

            let clear_ns: *mut AnyObject = msg_send![color_cls, clearColor];
            let _: () = msg_send![ns_win, setReleasedWhenClosed: Bool::NO];
            let _: () = msg_send![ns_win, setOpaque: Bool::NO];
            let _: () = msg_send![ns_win, setBackgroundColor: clear_ns];
            let _: () = msg_send![ns_win, setHasShadow: Bool::NO];
            let _: () = msg_send![ns_win, setIgnoresMouseEvents: Bool::YES];
            let _: () = msg_send![ns_win, setLevel: 26isize]; // NSStatusWindowLevel + 1
            let behavior: usize = CAN_JOIN_ALL_SPACES | FULL_SCREEN_AUXILIARY | STATIONARY;
            let _: () = msg_send![ns_win, setCollectionBehavior: behavior];
            let _: () = msg_send![ns_win, setHidesOnDeactivate: Bool::NO];

            let content_view: *mut AnyObject = msg_send![ns_win, contentView];
            if content_view.is_null() {
                let _: () = msg_send![ns_win, release];
                return;
            }
            let _: () = msg_send![content_view, setWantsLayer: Bool::YES];
            let root_layer: *mut AnyObject = msg_send![content_view, layer];
            if root_layer.is_null() {
                let _: () = msg_send![ns_win, release];
                return;
            }
            let scale: f64 = msg_send![ns_win, backingScaleFactor];
            let scale = if scale >= 1.0 { scale } else { 2.0 };
            let local_bounds = CGRect {
                origin: CGPoint { x: 0.0, y: 0.0 },
                size: CGSize { width: w, height: h },
            };

            let accent_cg = CGColorCreateGenericRGB(rgb.0, rgb.1, rgb.2, 1.0);
            let clear_cg = CGColorCreateGenericRGB(0.0, 0.0, 0.0, 0.0);
            let shadow_ring_cg = CGColorCreateGenericRGB(0.0, 0.0, 0.0, 0.35);

            // Subtle inner dark contrast outline so dashed border stays visible on bright white apps
            let contrast_layer: *mut AnyObject = msg_send![shape_cls, layer];
            let _: () = msg_send![contrast_layer, setFrame: local_bounds];
            let contrast_path = CGPathCreateWithRoundedRect(
                CGRect {
                    origin: CGPoint { x: 2.5, y: 2.5 },
                    size: CGSize { width: (w - 5.0).max(1.0), height: (h - 5.0).max(1.0) },
                },
                3.0,
                3.0,
                std::ptr::null(),
            );
            let _: () = msg_send![contrast_layer, setPath: contrast_path];
            let _: () = msg_send![contrast_layer, setFillColor: clear_cg];
            let _: () = msg_send![contrast_layer, setStrokeColor: shadow_ring_cg];
            let _: () = msg_send![contrast_layer, setLineWidth: 1.0f64];
            let _: () = msg_send![root_layer, addSublayer: contrast_layer];
            CGPathRelease(contrast_path);

            // Primary crisp 2px dashed border
            let dashed_layer: *mut AnyObject = msg_send![shape_cls, layer];
            let _: () = msg_send![dashed_layer, setFrame: local_bounds];
            let dash_path = CGPathCreateWithRoundedRect(
                CGRect {
                    origin: CGPoint { x: 1.5, y: 1.5 },
                    size: CGSize { width: (w - 3.0).max(1.0), height: (h - 3.0).max(1.0) },
                },
                4.0,
                4.0,
                std::ptr::null(),
            );
            let _: () = msg_send![dashed_layer, setPath: dash_path];
            let _: () = msg_send![dashed_layer, setFillColor: clear_cg];
            let _: () = msg_send![dashed_layer, setStrokeColor: accent_cg];
            let _: () = msg_send![dashed_layer, setLineWidth: 2.0f64];
            let n6: *mut AnyObject = msg_send![num_cls, numberWithDouble: 6.0f64];
            let n4: *mut AnyObject = msg_send![num_cls, numberWithDouble: 4.0f64];
            let dash_objs = [n6, n4];
            let dash_arr: *mut AnyObject =
                msg_send![arr_cls, arrayWithObjects: dash_objs.as_ptr(), count: 2usize];
            let _: () = msg_send![dashed_layer, setLineDashPattern: dash_arr];
            let _: () = msg_send![root_layer, addSublayer: dashed_layer];
            CGPathRelease(dash_path);

            // Solid 3px L-shaped corner accents (16px arms)
            let corner_layer: *mut AnyObject = msg_send![shape_cls, layer];
            let _: () = msg_send![corner_layer, setFrame: local_bounds];
            let arm = 16.0f64.min(w * 0.25).min(h * 0.25);
            let cpath = CGPathCreateMutable();
            let ins = 1.5;
            // Bottom-left
            CGPathMoveToPoint(cpath, std::ptr::null(), ins, ins + arm);
            CGPathAddLineToPoint(cpath, std::ptr::null(), ins, ins);
            CGPathAddLineToPoint(cpath, std::ptr::null(), ins + arm, ins);
            // Bottom-right
            CGPathMoveToPoint(cpath, std::ptr::null(), w - ins - arm, ins);
            CGPathAddLineToPoint(cpath, std::ptr::null(), w - ins, ins);
            CGPathAddLineToPoint(cpath, std::ptr::null(), w - ins, ins + arm);
            // Top-left
            CGPathMoveToPoint(cpath, std::ptr::null(), ins, h - ins - arm);
            CGPathAddLineToPoint(cpath, std::ptr::null(), ins, h - ins);
            CGPathAddLineToPoint(cpath, std::ptr::null(), ins + arm, h - ins);
            // Top-right
            CGPathMoveToPoint(cpath, std::ptr::null(), w - ins - arm, h - ins);
            CGPathAddLineToPoint(cpath, std::ptr::null(), w - ins, h - ins);
            CGPathAddLineToPoint(cpath, std::ptr::null(), w - ins, h - ins - arm);
            let _: () = msg_send![corner_layer, setPath: cpath];
            let _: () = msg_send![corner_layer, setFillColor: clear_cg];
            let _: () = msg_send![corner_layer, setStrokeColor: accent_cg];
            let _: () = msg_send![corner_layer, setLineWidth: 3.0f64];
            let _: () = msg_send![root_layer, addSublayer: corner_layer];
            CGPathRelease(cpath);

            // Centered countdown badge circle + Retina CATextLayer
            let compact = w < 130.0 || h < 130.0;
            let badge_d = if compact { 56.0 } else { 96.0 };
            let font_sz = if compact { 28.0 } else { 48.0 };
            let badge_layer: *mut AnyObject = msg_send![layer_cls, layer];
            let badge_frame = CGRect {
                origin: CGPoint { x: (w - badge_d) / 2.0, y: (h - badge_d) / 2.0 },
                size: CGSize { width: badge_d, height: badge_d },
            };
            let badge_bg = CGColorCreateGenericRGB(2.0 / 255.0, 6.0 / 255.0, 23.0 / 255.0, 0.84);
            let badge_ring = CGColorCreateGenericRGB(244.0 / 255.0, 63.0 / 255.0, 94.0 / 255.0, 0.92);
            let white_cg = CGColorCreateGenericRGB(1.0, 1.0, 1.0, 1.0);
            let _: () = msg_send![badge_layer, setFrame: badge_frame];
            let _: () = msg_send![badge_layer, setCornerRadius: badge_d / 2.0];
            let _: () = msg_send![badge_layer, setBackgroundColor: badge_bg];
            let _: () = msg_send![badge_layer, setBorderColor: badge_ring];
            let _: () = msg_send![badge_layer, setBorderWidth: 2.0f64];
            let _: () = msg_send![badge_layer, setContentsScale: scale];

            let text_layer: *mut AnyObject = msg_send![text_cls, layer];
            let text_h = font_sz * 1.18;
            let text_frame = CGRect {
                origin: CGPoint { x: 0.0, y: (badge_d - text_h) / 2.0 },
                size: CGSize { width: badge_d, height: text_h },
            };
            let font: *mut AnyObject = msg_send![font_cls, boldSystemFontOfSize: font_sz];
            let align_center: *mut AnyObject =
                msg_send![str_cls, stringWithUTF8String: b"center\0".as_ptr() as *const i8];
            let _: () = msg_send![text_layer, setFrame: text_frame];
            let _: () = msg_send![text_layer, setFont: font as *const c_void];
            let _: () = msg_send![text_layer, setFontSize: font_sz];
            let _: () = msg_send![text_layer, setForegroundColor: white_cg];
            let _: () = msg_send![text_layer, setAlignmentMode: align_center];
            let _: () = msg_send![text_layer, setContentsScale: scale];
            set_text_layer_value(text_layer, badge_layer, countdown);

            let _: () = msg_send![badge_layer, addSublayer: text_layer];
            let _: () = msg_send![root_layer, addSublayer: badge_layer];

            CGColorRelease(accent_cg);
            CGColorRelease(clear_cg);
            CGColorRelease(shadow_ring_cg);
            CGColorRelease(badge_bg);
            CGColorRelease(badge_ring);
            CGColorRelease(white_cg);

            let _: () = msg_send![ns_win, orderFrontRegardless];

            *NATIVE_BORDER.lock().unwrap() = Some(NativeBorderHandles {
                window: ns_win as usize,
                dashed_layer: dashed_layer as usize,
                corner_layer: corner_layer as usize,
                badge_layer: badge_layer as usize,
                text_layer: text_layer as usize,
            });
        });
        true
    }

    pub fn native_border_update(app: &AppHandle, rgb: (f64, f64, f64), countdown: Option<u32>) {
        let _ = app.run_on_main_thread(move || unsafe {
            let handles = *NATIVE_BORDER.lock().unwrap();
            let Some(h) = handles else { return };
            if let Some(tx_cls) = AnyClass::get("CATransaction") {
                let _: () = msg_send![tx_cls, begin];
                let _: () = msg_send![tx_cls, setDisableActions: Bool::YES];
            }
            let accent_cg = CGColorCreateGenericRGB(rgb.0, rgb.1, rgb.2, 1.0);
            let _: () = msg_send![h.dashed_layer as *mut AnyObject, setStrokeColor: accent_cg];
            let _: () = msg_send![h.corner_layer as *mut AnyObject, setStrokeColor: accent_cg];
            CGColorRelease(accent_cg);
            set_text_layer_value(
                h.text_layer as *mut AnyObject,
                h.badge_layer as *mut AnyObject,
                countdown,
            );
            if let Some(tx_cls) = AnyClass::get("CATransaction") {
                let _: () = msg_send![tx_cls, commit];
            }
        });
    }

    pub fn native_border_close(app: &AppHandle) {
        let _ = app.run_on_main_thread(|| unsafe {
            close_native_border_on_main();
        });
    }

    // macOS NSWindowCollectionBehavior flags
    const CAN_JOIN_ALL_SPACES: usize = 1 << 0;
    const STATIONARY: usize = 1 << 4;
    const FULL_SCREEN_AUXILIARY: usize = 1 << 8;

    unsafe fn get_ns_window(window: &WebviewWindow) -> Option<*mut AnyObject> {
        let handle = window.window_handle().ok()?;
        match handle.as_raw() {
            RawWindowHandle::AppKit(appkit) => {
                let ns_view = appkit.ns_view.as_ptr() as *mut AnyObject;
                if ns_view.is_null() {
                    return None;
                }
                let ns_win: *mut AnyObject = msg_send![ns_view, window];
                if ns_win.is_null() {
                    None
                } else {
                    Some(ns_win)
                }
            }
            _ => None,
        }
    }

    pub fn set_overlay_window_style(window: &WebviewWindow) {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || unsafe {
            if let Some(ns_win) = get_ns_window(&w) {
                // NSScreenSaverWindowLevel (1000) floats cleanly above macOS menu bar & Dock
                let level: isize = 1001;
                let _: () = msg_send![ns_win, setLevel: level];
                let behavior: usize = CAN_JOIN_ALL_SPACES | FULL_SCREEN_AUXILIARY | STATIONARY;
                let _: () = msg_send![ns_win, setCollectionBehavior: behavior];
                let _: () = msg_send![ns_win, setHasShadow: Bool::NO];
                let _: () = msg_send![ns_win, setHidesOnDeactivate: Bool::NO];
            }
        });
    }

    pub fn set_floating_window_style(window: &WebviewWindow, level_offset: isize, has_shadow: bool) {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || unsafe {
            if let Some(ns_win) = get_ns_window(&w) {
                // NSFloatingWindowLevel = 3
                let level: isize = 3 + level_offset;
                let _: () = msg_send![ns_win, setLevel: level];
                let behavior: usize = CAN_JOIN_ALL_SPACES | FULL_SCREEN_AUXILIARY;
                let _: () = msg_send![ns_win, setCollectionBehavior: behavior];
                let _: () = msg_send![ns_win, setHasShadow: Bool::new(has_shadow)];
                let _: () = msg_send![ns_win, setHidesOnDeactivate: Bool::NO];
                let _: () = msg_send![ns_win, orderFrontRegardless];
            }
        });
    }

    pub fn set_recording_overlay_style(window: &WebviewWindow, level_offset: isize, has_shadow: bool) {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || unsafe {
            if let Some(ns_win) = get_ns_window(&w) {
                // NSStatusWindowLevel = 25: floats cleanly above Menu Bar, Dock, normal & floating windows
                let level: isize = 25 + level_offset;
                let _: () = msg_send![ns_win, setLevel: level];
                let behavior: usize = CAN_JOIN_ALL_SPACES | FULL_SCREEN_AUXILIARY | STATIONARY;
                let _: () = msg_send![ns_win, setCollectionBehavior: behavior];
                let _: () = msg_send![ns_win, setHasShadow: Bool::new(has_shadow)];
                let _: () = msg_send![ns_win, setHidesOnDeactivate: Bool::NO];
                let _: () = msg_send![ns_win, orderFrontRegardless];
            }
        });
    }

    pub fn set_window_opacity(window: &WebviewWindow, alpha: f64) {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || unsafe {
            if let Some(ns_win) = get_ns_window(&w) {
                let _: () = msg_send![ns_win, setAlphaValue: alpha];
            }
        });
    }

    pub fn set_window_shadow(window: &WebviewWindow, has_shadow: bool) {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || unsafe {
            if let Some(ns_win) = get_ns_window(&w) {
                let _: () = msg_send![ns_win, setHasShadow: Bool::new(has_shadow)];
            }
        });
    }

    pub fn activate_app_steal_focus(app: &AppHandle) {
        let _ = app.run_on_main_thread(|| unsafe {
            if let Some(cls) = AnyClass::get("NSApplication") {
                let ns_app: *mut AnyObject = msg_send![cls, sharedApplication];
                if !ns_app.is_null() {
                    let _: () = msg_send![ns_app, activateIgnoringOtherApps: Bool::YES];
                }
            }
        });
    }

    pub fn set_app_appearance(app: &AppHandle, theme: &str) {
        let theme_owned = theme.to_string();
        let _ = app.run_on_main_thread(move || unsafe {
            let Some(app_cls) = AnyClass::get("NSApplication") else { return };
            let ns_app: *mut AnyObject = msg_send![app_cls, sharedApplication];
            if ns_app.is_null() {
                return;
            }
            if theme_owned == "system" {
                let nil: *mut AnyObject = std::ptr::null_mut();
                let _: () = msg_send![ns_app, setAppearance: nil];
                return;
            }
            let name_c = if theme_owned == "dark" {
                b"NSAppearanceNameDarkAqua\0".as_ptr() as *const i8
            } else {
                b"NSAppearanceNameAqua\0".as_ptr() as *const i8
            };
            let Some(str_cls) = AnyClass::get("NSString") else { return };
            let ns_str: *mut AnyObject = msg_send![str_cls, stringWithUTF8String: name_c];
            let Some(ap_cls) = AnyClass::get("NSAppearance") else { return };
            let appearance: *mut AnyObject = msg_send![ap_cls, appearanceNamed: ns_str];
            let _: () = msg_send![ns_app, setAppearance: appearance];
        });
    }

    pub fn set_dock_visible(app: &AppHandle, visible: bool) {
        let policy = if visible {
            ActivationPolicy::Regular
        } else {
            ActivationPolicy::Accessory
        };
        let _ = app.set_activation_policy(policy);
    }

    pub fn preflight_screen_capture() -> bool {
        unsafe { CGPreflightScreenCaptureAccess() }
    }

    pub fn request_screen_capture() -> bool {
        unsafe { CGRequestScreenCaptureAccess() }
    }

    pub fn detect_system_dark_mode() -> bool {
        unsafe {
            let Some(ud_cls) = AnyClass::get("NSUserDefaults") else {
                return false;
            };
            let defaults: *mut AnyObject = msg_send![ud_cls, standardUserDefaults];
            if defaults.is_null() {
                return false;
            }
            let Some(str_cls) = AnyClass::get("NSString") else {
                return false;
            };
            let key: *mut AnyObject = msg_send![
                str_cls,
                stringWithUTF8String: b"AppleInterfaceStyle\0".as_ptr() as *const i8
            ];
            let val: *mut AnyObject = msg_send![defaults, stringForKey: key];
            if val.is_null() {
                return false;
            }
            let cstr: *const i8 = msg_send![val, UTF8String];
            if cstr.is_null() {
                return false;
            }
            std::ffi::CStr::from_ptr(cstr)
                .to_string_lossy()
                .eq_ignore_ascii_case("dark")
        }
    }

    #[link(name = "System")]
    extern "C" {
        fn malloc_zone_pressure_relief(zone: *mut c_void, goal: usize) -> usize;
    }

    pub fn trim_process_memory() {
        unsafe {
            // Return idle dirty malloc magazine pages immediately to the macOS kernel
            let _ = malloc_zone_pressure_relief(std::ptr::null_mut(), 0);
            // Flush shared URL response cache so decoded media doesn't linger in standby
            if let Some(cls) = AnyClass::get("NSURLCache") {
                let cache: *mut AnyObject = msg_send![cls, sharedURLCache];
                if !cache.is_null() {
                    let _: () = msg_send![cache, removeAllCachedResponses];
                }
            }
        }
    }

    extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
        fn proc_name(pid: i32, buffer: *mut c_void, buffersize: u32) -> i32;
    }

    static LAST_GPU_PID: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(0);

    /// Remembers the WebKit GPU helper PID used by `window` (queried from the live WKWebView,
    /// so it can never match another app's GPU process).
    pub fn remember_webkit_gpu_pid(window: &WebviewWindow) {
        let _ = window.with_webview(|pw| unsafe {
            let wv = pw.inner() as *mut AnyObject;
            if responds(wv, objc2::sel!(_gpuProcessIdentifier)) {
                let pid: i32 = msg_send![wv, _gpuProcessIdentifier];
                if pid > 0 {
                    LAST_GPU_PID.store(pid, std::sync::atomic::Ordering::SeqCst);
                }
            }
        });
    }


    unsafe fn responds(obj: *mut AnyObject, sel: objc2::runtime::Sel) -> bool {
        if obj.is_null() {
            return false;
        }
        let r: Bool = msg_send![obj, respondsToSelector: sel];
        r.as_bool()
    }

    unsafe fn pid_name_contains(pid: i32, needle: &str) -> bool {
        let mut buf = [0u8; 256];
        let n = proc_name(pid, buf.as_mut_ptr() as *mut c_void, buf.len() as u32);
        n > 0 && String::from_utf8_lossy(&buf[..n as usize]).contains(needle)
    }

    /// Releases WebKit's shared helper processes once SnapAura has no WebView left
    /// (after the dashboard / capture overlay / previews are all closed). WebKit keeps the
    /// GPU process (~18-60 MB, holding cached IOSurfaces) and the Networking process (~5 MB)
    /// alive indefinitely otherwise. Both are relaunched transparently on next use.
    /// Must be called on the main thread.
    pub fn webkit_idle_teardown() {
        unsafe {
            if let Some(ds_cls) = AnyClass::get("WKWebsiteDataStore") {
                let cls_obj = ds_cls as *const AnyClass as *mut AnyObject;
                if responds(cls_obj, objc2::sel!(_defaultNetworkProcessExists)) {
                    let exists: Bool = msg_send![ds_cls, _defaultNetworkProcessExists];
                    if exists.as_bool() {
                        let ds: *mut AnyObject = msg_send![ds_cls, defaultDataStore];
                        if responds(ds, objc2::sel!(_terminateNetworkProcess)) {
                            let _: () = msg_send![ds, _terminateNetworkProcess];
                        }
                    }
                }
            }
            // WebKit exposes no public way to stop its GPU helper; it relaunches it on demand.
            let pid = LAST_GPU_PID.swap(0, std::sync::atomic::Ordering::SeqCst);
            if pid > 0 && pid_name_contains(pid, "com.apple.WebKit.GPU") {
                let _ = kill(pid, 15); // SIGTERM
            }
        }
    }

    pub fn was_opened_as_hidden_or_login() -> bool {
        // Also check process args (--hidden)
        if std::env::args().any(|a| a == "--hidden") {
            return true;
        }
        false
    }

    // Keep c_void import referenced cleanly
    const _: Option<*const c_void> = None;
}

#[cfg(not(target_os = "macos"))]
mod inner {
    use tauri::{AppHandle, WebviewWindow};

    pub fn set_overlay_window_style(_window: &WebviewWindow) {}
    pub fn set_floating_window_style(_window: &WebviewWindow, _level_offset: isize, _has_shadow: bool) {}
    pub fn set_recording_overlay_style(_window: &WebviewWindow, _level_offset: isize, _has_shadow: bool) {}
    pub fn set_window_opacity(_window: &WebviewWindow, _alpha: f64) {}
    pub fn set_window_shadow(_window: &WebviewWindow, _has_shadow: bool) {}
    pub fn activate_app_steal_focus(_app: &AppHandle) {}
    pub fn set_app_appearance(_app: &AppHandle, _theme: &str) {}
    pub fn set_dock_visible(_app: &AppHandle, _visible: bool) {}
    pub fn preflight_screen_capture() -> bool {
        true
    }
    pub fn request_screen_capture() -> bool {
        true
    }
    pub fn detect_system_dark_mode() -> bool {
        false
    }
    pub fn native_border_show(
        _app: &AppHandle,
        _x: f64,
        _y: f64,
        _w: f64,
        _h: f64,
        _rgb: (f64, f64, f64),
        _countdown: Option<u32>,
    ) -> bool {
        false
    }
    pub fn native_border_update(_app: &AppHandle, _rgb: (f64, f64, f64), _countdown: Option<u32>) {}
    pub fn native_border_close(_app: &AppHandle) {}
    pub fn trim_process_memory() {}
    pub fn webkit_idle_teardown() {}
    pub fn remember_webkit_gpu_pid(_window: &WebviewWindow) {}
    pub fn was_opened_as_hidden_or_login() -> bool {
        std::env::args().any(|a| a == "--hidden")
    }
}

pub use inner::*;
