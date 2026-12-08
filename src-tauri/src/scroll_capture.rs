use image::{ImageFormat, RgbaImage};
use std::fs;
use std::io::Cursor;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::macos_ext;
use crate::platform::{
    apply_low_memory_webview_flags, capture_region_to_file, copy_image_bytes_to_clipboard,
    generate_id, play_shutter_sound,
};
use crate::state::{emit_history_updated, SharedState};
use crate::types::{Rect, ScrollCaptureLiveState, StartScrollCaptureOptions};
use crate::windows_mgr::{create_image_pin, maybe_auto_save_image};

pub const SCROLL_BORDER_LABEL: &str = "scroll-border";
pub const SCROLL_HUD_LABEL: &str = "scroll-hud";
const MAX_STITCH_HEIGHT: u32 = 20_000;

pub struct ActiveScrollSession {
    pub stop_flag: Arc<AtomicBool>,
    pub options: StartScrollCaptureOptions,
    pub border_label: String,
    pub hud_label: String,
    pub stitched: Arc<Mutex<Option<RgbaImage>>>,
    pub live_state: ScrollCaptureLiveState,
}

fn emit_scroll_state(app: &AppHandle) {
    let snapshot = app
        .state::<SharedState>()
        .lock()
        .unwrap()
        .scroll_capture
        .as_ref()
        .map(|s| s.live_state.clone());
    let _ = app.emit("scroll:state-changed", &snapshot);
    if let Some(ref st) = snapshot {
        crate::native_hud::update_scroll(app, st.status == "max_reached", st.width, st.height);
    }
}

/// Extract a fast downsampled grayscale row table (64 columns across central 80% of width,
/// automatically ignoring right-side scrollbar movement and outer edges).
fn row_signatures(img: &RgbaImage) -> Vec<[u8; 64]> {
    let w = img.width();
    let h = img.height();
    let x_start = ((w as f64) * 0.08).round() as u32;
    let x_end = ((w as f64) * 0.88).round().max((x_start + 1) as f64) as u32;
    let span = (x_end - x_start).max(1);
    let raw = img.as_raw();
    let stride = (w as usize) * 4;

    let mut rows = Vec::with_capacity(h as usize);
    for y in 0..h {
        let mut sig = [0u8; 64];
        let row_off = (y as usize) * stride;
        for (i, slot) in sig.iter_mut().enumerate() {
            let x = (x_start + ((i as u32) * span) / 64).min(w - 1) as usize;
            let idx = row_off + x * 4;
            let r = raw[idx] as u32;
            let g = raw[idx + 1] as u32;
            let b = raw[idx + 2] as u32;
            *slot = ((r * 77 + g * 150 + b * 29) >> 8) as u8;
        }
        rows.push(sig);
    }
    rows
}

#[inline]
fn row_mad(a: &[u8; 64], b: &[u8; 64]) -> f32 {
    let mut sum: u32 = 0;
    for i in 0..64 {
        sum += a[i].abs_diff(b[i]) as u32;
    }
    (sum as f32) / 64.0
}

/// Compute exact downward scroll offset `dy` (in pixels) between consecutive frames,
/// returning `(dy, sticky_bottom_rows)` if a confident scroll step was detected.
pub fn detect_scroll_shift(prev: &RgbaImage, curr: &RgbaImage) -> Option<(u32, u32)> {
    let h = prev.height().min(curr.height());
    if h < 48 || prev.width() != curr.width() {
        return None;
    }

    let p_sig = row_signatures(prev);
    let c_sig = row_signatures(curr);

    // Detect sticky fixed top header (identical rows at top) & sticky bottom bar (identical rows at bottom)
    let max_sticky = (h / 4) as usize;
    let mut sticky_top = 0usize;
    while sticky_top < max_sticky && row_mad(&p_sig[sticky_top], &c_sig[sticky_top]) < 1.2 {
        sticky_top += 1;
    }
    let mut sticky_bottom = 0usize;
    while sticky_bottom < max_sticky
        && row_mad(&p_sig[h as usize - 1 - sticky_bottom], &c_sig[h as usize - 1 - sticky_bottom]) < 1.2
    {
        sticky_bottom += 1;
    }

    let body_top = sticky_top;
    let body_bottom = (h as usize).saturating_sub(sticky_bottom);
    if body_bottom <= body_top + 40 {
        return None;
    }
    let body_h = body_bottom - body_top;

    // Quick check: did the scrolling body actually move?
    let mut unchanged_sum = 0.0f32;
    let mut samples = 0u32;
    for y in (body_top..body_bottom).step_by(4) {
        unchanged_sum += row_mad(&p_sig[y], &c_sig[y]);
        samples += 1;
    }
    if samples > 0 && (unchanged_sum / samples as f32) < 1.6 {
        return None;
    }

    // Choose a high-variance anchor band near the lower part of `prev`'s scrolling body
    let anchor_h = (body_h / 3).clamp(24, 72);
    let anchor_start = body_bottom - anchor_h - 4.min(body_h / 10);
    let anchor_end = (anchor_start + anchor_h).min(body_bottom);
    let actual_anchor_h = anchor_end - anchor_start;
    let max_dy = anchor_start.saturating_sub(body_top);
    if max_dy < 4 {
        return None;
    }

    // Exact 1px-step scan using strided anchor rows first, then full-anchor verification
    // (takes <1ms in release and never misses sharp 1px text or odd-pixel scroll offsets)
    let mut best_dy: Option<usize> = None;
    let mut best_mad = f32::MAX;
    let stride_k = (actual_anchor_h / 16).max(1);

    for dy in 4..=max_dy {
        let mut quick_acc = 0.0f32;
        let mut quick_cnt = 0u32;
        for k in (0..actual_anchor_h).step_by(stride_k) {
            quick_acc += row_mad(&p_sig[anchor_start + k], &c_sig[anchor_start + k - dy]);
            quick_cnt += 1;
        }
        let quick_mad = quick_acc / (quick_cnt.max(1) as f32);
        if quick_mad < best_mad + 6.0 {
            let mut acc = 0.0f32;
            for k in 0..actual_anchor_h {
                acc += row_mad(&p_sig[anchor_start + k], &c_sig[anchor_start + k - dy]);
            }
            let mad = acc / (actual_anchor_h as f32);
            if mad < best_mad {
                best_mad = mad;
                best_dy = Some(dy);
            }
        }
    }

    let dy = best_dy?;
    // Verify with a second strip just above the anchor to eliminate periodic pattern false positives
    if best_mad > 11.5 {
        return None;
    }
    if anchor_start >= body_top + dy + 16 {
        let mut check_acc = 0.0f32;
        for k in 0..16 {
            check_acc += row_mad(&p_sig[anchor_start - 16 + k], &c_sig[anchor_start - 16 + k - dy]);
        }
        if (check_acc / 16.0) > 14.0 {
            return None;
        }
    }

    Some((dy as u32, sticky_bottom as u32))
}

/// Append the newly scrolled `dy` rows from `curr` onto the bottom of `canvas`,
/// seamlessly replacing any previously preserved sticky bottom footer with `curr`'s bottom.
pub fn stitch_append(canvas: &RgbaImage, curr: &RgbaImage, dy: u32, sticky_bottom: u32) -> RgbaImage {
    let w = canvas.width();
    let old_h = canvas.height();
    let curr_h = curr.height();
    let clamped_dy = dy.min(curr_h);
    let new_h = (old_h + clamped_dy).min(MAX_STITCH_HEIGHT);
    let actual_add = new_h.saturating_sub(old_h);
    if actual_add == 0 {
        return canvas.clone();
    }

    let mut out = RgbaImage::new(w, new_h);
    let stride = (w as usize) * 4;

    // Copy existing canvas up to where sticky bottom started
    let keep_h = old_h.saturating_sub(sticky_bottom);
    let src_keep_bytes = (keep_h as usize) * stride;
    out.as_mut()[..src_keep_bytes].copy_from_slice(&canvas.as_raw()[..src_keep_bytes]);

    // Copy newly revealed rows + current bottom from `curr`
    let copy_from_curr_h = actual_add + sticky_bottom;
    let curr_start_y = curr_h.saturating_sub(copy_from_curr_h);
    let curr_start_bytes = (curr_start_y as usize) * stride;
    let dst_start_bytes = src_keep_bytes;
    let copy_bytes = ((copy_from_curr_h as usize) * stride)
        .min(curr.as_raw().len().saturating_sub(curr_start_bytes))
        .min(out.as_raw().len().saturating_sub(dst_start_bytes));
    out.as_mut()[dst_start_bytes..dst_start_bytes + copy_bytes]
        .copy_from_slice(&curr.as_raw()[curr_start_bytes..curr_start_bytes + copy_bytes]);

    out
}

fn spawn_scroll_overlays(
    app: &AppHandle,
    opts: &StartScrollCaptureOptions,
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

    let native_ok = macos_ext::native_border_show(
        app,
        bx,
        by,
        bw,
        bh,
        (14.0 / 255.0, 165.0 / 255.0, 233.0 / 255.0), // Sky #0EA5E9
        None,
    );

    if !native_ok {
        let border_builder = apply_low_memory_webview_flags(
            WebviewWindowBuilder::new(
                app,
                border_label,
                WebviewUrl::App("index.html#/record-border?mode=scroll".into()),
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

    let hud_w = 340.0;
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

    if crate::native_hud::show_scroll(app, hud_x, hud_y, 0, 0) {
        return;
    }

    let hud_builder = apply_low_memory_webview_flags(
        WebviewWindowBuilder::new(
            app,
            hud_label,
            WebviewUrl::App("index.html#/scroll-hud".into()),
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

fn destroy_stale_scroll_windows(app: &AppHandle, keep_border: Option<&str>, keep_hud: Option<&str>) {
    for (label, win) in app.webview_windows() {
        let is_scroll_win = label == SCROLL_BORDER_LABEL
            || label == SCROLL_HUD_LABEL
            || label.starts_with("scroll-border-")
            || label.starts_with("scroll-hud-");
        if is_scroll_win && Some(label.as_str()) != keep_border && Some(label.as_str()) != keep_hud {
            let _ = win.destroy();
        }
    }
}

pub fn start_scroll_capture(app: &AppHandle, opts: StartScrollCaptureOptions) -> Result<bool, String> {
    if is_scroll_capturing(app) {
        cancel_scroll_capture(app);
    }

    let abs_region = Rect {
        x: opts.display_bounds.x + opts.region.x,
        y: opts.display_bounds.y + opts.region.y,
        width: opts.region.width,
        height: opts.region.height,
    };

    // Wait briefly so capture overlay is completely closed before grabbing frame 0
    std::thread::sleep(Duration::from_millis(80));
    let first_tmp = capture_region_to_file(&abs_region, opts.scale_factor)?;
    let first_img = image::open(&first_tmp)
        .map_err(|e| format!("读取首帧失败: {e}"))?
        .to_rgba8();
    let _ = fs::remove_file(&first_tmp);

    let init_w = first_img.width();
    let init_h = first_img.height();

    let stop_flag = Arc::new(AtomicBool::new(false));
    let stitched = Arc::new(Mutex::new(Some(first_img.clone())));
    let scroll_id = generate_id("scr");
    let border_label = format!("scroll-border-{scroll_id}");
    let hud_label = format!("scroll-hud-{scroll_id}");

    let live = ScrollCaptureLiveState {
        status: "capturing".into(),
        width: init_w,
        height: init_h,
        frame_count: 1,
    };

    {
        let st = app.state::<SharedState>();
        let mut g = st.lock().unwrap();
        g.scroll_capture = Some(ActiveScrollSession {
            stop_flag: stop_flag.clone(),
            options: opts.clone(),
            border_label: border_label.clone(),
            hud_label: hud_label.clone(),
            stitched: stitched.clone(),
            live_state: live,
        });
    }

    spawn_scroll_overlays(app, &opts, &border_label, &hud_label);
    destroy_stale_scroll_windows(app, Some(&border_label), Some(&hud_label));
    emit_scroll_state(app);

    let app_bg = app.clone();
    let scale = opts.scale_factor;
    std::thread::spawn(move || {
        let mut prev_frame = first_img;
        while !stop_flag.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(180));
            if stop_flag.load(Ordering::Relaxed) {
                break;
            }
            let Ok(tmp) = capture_region_to_file(&abs_region, scale) else {
                continue;
            };
            let decoded = image::open(&tmp).ok().map(|i| i.to_rgba8());
            let _ = fs::remove_file(&tmp);
            let Some(curr_frame) = decoded else {
                continue;
            };

            if let Some((dy, sticky_bottom)) = detect_scroll_shift(&prev_frame, &curr_frame) {
                let mut new_h = 0u32;
                let mut reached_cap = false;
                {
                    let mut guard = stitched.lock().unwrap();
                    if let Some(ref cur_canvas) = *guard {
                        let next_canvas = stitch_append(cur_canvas, &curr_frame, dy, sticky_bottom);
                        new_h = next_canvas.height();
                        reached_cap = new_h >= MAX_STITCH_HEIGHT;
                        *guard = Some(next_canvas);
                    }
                }
                prev_frame = curr_frame;

                if new_h > 0 {
                    let st = app_bg.state::<SharedState>();
                    {
                        let mut g = st.lock().unwrap();
                        if let Some(ref mut sess) = g.scroll_capture {
                            sess.live_state.height = new_h;
                            sess.live_state.frame_count += 1;
                            if reached_cap {
                                sess.live_state.status = "max_reached".into();
                            }
                        }
                    }
                    emit_scroll_state(&app_bg);
                    if reached_cap {
                        break;
                    }
                }
            }
        }
    });

    Ok(true)
}

pub fn is_scroll_capturing(app: &AppHandle) -> bool {
    app.state::<SharedState>()
        .lock()
        .unwrap()
        .scroll_capture
        .is_some()
}

pub fn move_scroll_hud_by(app: &AppHandle, dx: f64, dy: f64) {
    let hud_label = app
        .state::<SharedState>()
        .lock()
        .unwrap()
        .scroll_capture
        .as_ref()
        .map(|s| s.hud_label.clone())
        .unwrap_or_else(|| SCROLL_HUD_LABEL.to_string());
    if let Some(hud) = app.get_webview_window(&hud_label) {
        if let (Ok(pos), Ok(scale)) = (hud.outer_position(), hud.scale_factor()) {
            let lx = (pos.x as f64) / scale + dx;
            let ly = (pos.y as f64) / scale + dy;
            let _ = hud.set_position(LogicalPosition::new(lx, ly));
        }
    }
}

pub fn finish_scroll_capture(app: &AppHandle, action: &str) -> Result<bool, String> {
    let taken = {
        let st = app.state::<SharedState>();
        let mut g = st.lock().unwrap();
        g.scroll_capture.take()
    };
    let Some(sess) = taken else {
        return Ok(false);
    };

    sess.stop_flag.store(true, Ordering::Relaxed);
    macos_ext::native_border_close(app);
    crate::native_hud::close(app);
    if let Some(w) = app.get_webview_window(&sess.border_label) {
        let _ = w.hide();
    }
    if let Some(w) = app.get_webview_window(&sess.hud_label) {
        let _ = w.hide();
    }
    emit_scroll_state(app);

    let img_opt = sess.stitched.lock().unwrap().take();
    let Some(final_img) = img_opt else {
        destroy_stale_scroll_windows(app, None, None);
        return Ok(false);
    };

    let w = final_img.width();
    let h = final_img.height();
    let mut png_buf = Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(final_img)
        .write_to(&mut png_buf, ImageFormat::Png)
        .map_err(|e| format!("PNG 编码失败: {e}"))?;
    let bytes = png_buf.into_inner();

    let state = app.state::<SharedState>();
    let settings = state.lock().unwrap().settings.clone();

    if settings.play_sound {
        play_shutter_sound();
    }
    maybe_auto_save_image(&settings, &bytes);

    let hist_action = if action == "pin" { "pin" } else { "copy" };
    {
        let mut g = state.lock().unwrap();
        g.add_image_history(&bytes, hist_action, sess.options.source_app.clone(), None);
    }
    emit_history_updated(app, &state);

    if action == "pin" {
        let data_url = crate::platform::bytes_to_data_url(&bytes, "image/png");
        let _ = create_image_pin(
            app,
            data_url,
            w,
            h,
            sess.options.scale_factor,
            Some(sess.options.display_bounds.x + sess.options.region.x),
            Some(sess.options.display_bounds.y + sess.options.region.y),
            sess.options.source_app,
        );
    } else {
        let _ = copy_image_bytes_to_clipboard(
            app,
            &bytes,
            sess.options.scale_factor,
            settings.retina_export,
        );
    }
    destroy_stale_scroll_windows(app, None, None);
    crate::platform::schedule_memory_trim();

    Ok(true)
}

pub fn cancel_scroll_capture(app: &AppHandle) {
    let taken = {
        let st = app.state::<SharedState>();
        let mut g = st.lock().unwrap();
        g.scroll_capture.take()
    };
    if let Some(sess) = taken {
        sess.stop_flag.store(true, Ordering::Relaxed);
    }
    macos_ext::native_border_close(app);
    crate::native_hud::close(app);
    destroy_stale_scroll_windows(app, None, None);
    emit_scroll_state(app);
    crate::platform::schedule_memory_trim();
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn stitches_exact_scroll_shift_with_sticky_header() {
        // Synthesize a 240x500 scrolling page with distinct non-repeating row patterns
        let mut full = RgbaImage::new(240, 500);
        for y in 0..500u32 {
            for x in 0..240u32 {
                let r = ((y * 7 + x * 3) % 251) as u8;
                let g = ((y * 13 + (x / 4) * 19) % 241) as u8;
                let b = ((y * 29 + (x * x) % 199) % 233) as u8;
                full.put_pixel(x, y, Rgba([r, g, b, 255]));
            }
        }
        // Frame 0: viewport y=[0..240] with 20px sticky top header
        let mut f0 = RgbaImage::new(240, 240);
        let mut f1 = RgbaImage::new(240, 240);
        for y in 0..240u32 {
            for x in 0..240u32 {
                if y < 20 {
                    f0.put_pixel(x, y, Rgba([30, 30, 30, 255]));
                    f1.put_pixel(x, y, Rgba([30, 30, 30, 255]));
                } else {
                    f0.put_pixel(x, y, *full.get_pixel(x, y));
                    f1.put_pixel(x, y, *full.get_pixel(x, y + 65));
                }
            }
        }
        let detected = detect_scroll_shift(&f0, &f1);
        assert_eq!(detected, Some((65, 0)));
        let stitched = stitch_append(&f0, &f1, 65, 0);
        assert_eq!(stitched.height(), 305);
        assert_eq!(stitched.get_pixel(100, 304), full.get_pixel(100, 304));
    }
}
