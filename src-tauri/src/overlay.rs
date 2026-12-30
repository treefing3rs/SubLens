use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::Mutex;

#[cfg(target_os = "windows")]
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{HWND, POINT, RECT};
#[cfg(target_os = "windows")]
use windows::Win32::Graphics::Gdi::ClientToScreen;
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{
    GetClientRect, SetWindowLongPtrW, SetWindowPos, ShowWindow, GWLP_HWNDPARENT, HWND_TOP,
    SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE, SW_SHOWNA,
};

pub const OVERLAY_LABEL: &str = "sub-overlay";

#[derive(Debug, Clone, Copy, Default)]
struct OverlayLayout {
    visible: bool,
    bottom_offset_css: f64,
    expanded: bool,
}

pub struct OverlayManager {
    layout: Arc<Mutex<OverlayLayout>>,
    last_state: Arc<Mutex<Option<Value>>>,
}

impl OverlayManager {
    pub fn new() -> Self {
        Self {
            layout: Arc::new(Mutex::new(OverlayLayout::default())),
            last_state: Arc::new(Mutex::new(None)),
        }
    }

    pub fn ensure_window(&self, app: &AppHandle) -> Result<WebviewWindow, String> {
        if let Some(existing) = app.get_webview_window(OVERLAY_LABEL) {
            return Ok(existing);
        }

        let overlay = WebviewWindowBuilder::new(
            app,
            OVERLAY_LABEL,
            WebviewUrl::App("index.html?overlay=1".into()),
        )
        .title("SubLens Subtitle Overlay")
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .skip_taskbar(true)
        .resizable(false)
        .visible(false)
        .focused(false)
        .inner_size(920.0, 156.0)
        .build()
        .map_err(|e| format!("failed to build sub-overlay window: {e}"))?;

        #[cfg(target_os = "windows")]
        attach_owner_on_windows(app, &overlay);

        Ok(overlay)
    }

    pub async fn sync_bounds(
        &self,
        app: &AppHandle,
        visible: bool,
        bottom_offset_css: f64,
        expanded: bool,
    ) -> Result<(), String> {
        {
            let mut guard = self.layout.lock().await;
            *guard = OverlayLayout {
                visible,
                bottom_offset_css: bottom_offset_css.max(0.0),
                expanded,
            };
        }

        if visible {
            let _ = self.ensure_window(app)?;
        }

        self.apply_position(app).await;
        Ok(())
    }

    pub async fn sync_state(&self, app: &AppHandle, state_payload: Value) -> Result<(), String> {
        {
            let mut guard = self.last_state.lock().await;
            *guard = Some(state_payload.clone());
        }
        if let Some(win) = app.get_webview_window(OVERLAY_LABEL) {
            let _ = win.emit("overlay:state", state_payload);
        }
        Ok(())
    }

    pub async fn request_latest_state(&self, app: &AppHandle) -> Result<(), String> {
        let state_opt = self.last_state.lock().await.clone();
        if let (Some(payload), Some(win)) = (state_opt, app.get_webview_window(OVERLAY_LABEL)) {
            let _ = win.emit("overlay:state", payload);
        }
        Ok(())
    }

    pub fn emit_action_to_main(&self, app: &AppHandle, action_payload: Value) -> Result<(), String> {
        if let Some(main_win) = app.get_webview_window("main") {
            main_win
                .emit("overlay:action", action_payload)
                .map_err(|e| format!("emit overlay:action failed: {e}"))?;
        }
        Ok(())
    }

    pub async fn resync(&self, app: &AppHandle) {
        self.apply_position(app).await;
    }

    pub fn close(&self, app: &AppHandle) {
        if let Some(win) = app.get_webview_window(OVERLAY_LABEL) {
            let _ = win.destroy();
        }
    }

    async fn apply_position(&self, app: &AppHandle) {
        let layout = *self.layout.lock().await;
        let Some(overlay_win) = app.get_webview_window(OVERLAY_LABEL) else {
            return;
        };
        let Some(main_win) = app.get_webview_window("main") else {
            return;
        };

        let dpr = main_win.scale_factor().unwrap_or(1.0);
        let is_minimized = main_win.is_minimized().unwrap_or(false);

        #[cfg(target_os = "windows")]
        {
            let main_raw = main_win
                .window_handle()
                .ok()
                .and_then(|h| match h.as_raw() {
                    RawWindowHandle::Win32(w) => Some(w.hwnd.get()),
                    _ => None,
                });
            let overlay_raw = overlay_win
                .window_handle()
                .ok()
                .and_then(|h| match h.as_raw() {
                    RawWindowHandle::Win32(w) => Some(w.hwnd.get()),
                    _ => None,
                });

            if let (Some(main_val), Some(overlay_val)) = (main_raw, overlay_raw) {
                let _ = app.run_on_main_thread(move || unsafe {
                    let main_hwnd = HWND(main_val as *mut std::ffi::c_void);
                    let overlay_hwnd = HWND(overlay_val as *mut std::ffi::c_void);

                    if !layout.visible || is_minimized {
                        let _ = ShowWindow(overlay_hwnd, SW_HIDE);
                        return;
                    }

                    // Ensure owned-window z-order binding remains intact
                    let _ = SetWindowLongPtrW(overlay_hwnd, GWLP_HWNDPARENT, main_val);

                    let mut rect = RECT::default();
                    if GetClientRect(main_hwnd, &mut rect).is_err() {
                        return;
                    }
                    let mut origin = POINT { x: rect.left, y: rect.top };
                    if !ClientToScreen(main_hwnd, &mut origin).as_bool() {
                        return;
                    }

                    let client_w = (rect.right - rect.left).max(1);
                    let client_h = (rect.bottom - rect.top).max(1);

                    let max_w = (client_w as f64 - 48.0 * dpr).max(280.0 * dpr);
                    let target_w = max_w.min(1080.0 * dpr).round() as i32;
                    let target_h = ((if layout.expanded { 386.0 } else { 196.0 }) * dpr)
                        .min((client_h as f64 - 24.0 * dpr).max(140.0 * dpr))
                        .round() as i32;

                    let bottom_pad = (layout.bottom_offset_css.max(4.0) * dpr).round() as i32;
                    let target_x = origin.x + (client_w - target_w) / 2;
                    let target_y = (origin.y + client_h - bottom_pad - target_h)
                        .max(origin.y + (8.0 * dpr) as i32);

                    let _ = SetWindowPos(
                        overlay_hwnd,
                        HWND_TOP,
                        target_x,
                        target_y,
                        target_w,
                        target_h,
                        SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    );
                    let _ = ShowWindow(overlay_hwnd, SW_SHOWNA);
                });
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn attach_owner_on_windows(app: &AppHandle, overlay_win: &WebviewWindow) {
    let Some(main_win) = app.get_webview_window("main") else {
        return;
    };
    let main_raw = main_win
        .window_handle()
        .ok()
        .and_then(|h| match h.as_raw() {
            RawWindowHandle::Win32(w) => Some(w.hwnd.get()),
            _ => None,
        });
    let overlay_raw = overlay_win
        .window_handle()
        .ok()
        .and_then(|h| match h.as_raw() {
            RawWindowHandle::Win32(w) => Some(w.hwnd.get()),
            _ => None,
        });
    if let (Some(main_val), Some(overlay_val)) = (main_raw, overlay_raw) {
        let _ = app.run_on_main_thread(move || unsafe {
            let overlay_hwnd = HWND(overlay_val as *mut std::ffi::c_void);
            let _ = SetWindowLongPtrW(overlay_hwnd, GWLP_HWNDPARENT, main_val);
        });
    }
}
