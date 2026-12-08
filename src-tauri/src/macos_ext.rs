#[cfg(target_os = "macos")]
mod inner {
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::msg_send;
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use std::ffi::c_void;
    use tauri::{ActivationPolicy, AppHandle, WebviewWindow};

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

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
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
    pub fn was_opened_as_hidden_or_login() -> bool {
        std::env::args().any(|a| a == "--hidden")
    }
}

pub use inner::*;
