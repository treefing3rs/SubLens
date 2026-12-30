use serde::{Deserialize, Serialize};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::task::JoinHandle;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const KEEP_AWAKE_IDLE_SECS: u64 = 120;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerStatus {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scheduled_action: Option<String>, // "shutdown" | "sleep"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub execute_at_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remaining_sec: Option<i64>,
    pub after_episode: bool,
    pub keep_awake_active: bool,
}

struct PowerInner {
    scheduled_action: Option<String>,
    execute_at_ms: Option<i64>,
    after_episode: bool,
    last_activity: Option<Instant>,
    active_stream: bool,
    pending_task: Option<JoinHandle<()>>,
}

pub struct PowerManager {
    inner: Arc<Mutex<PowerInner>>,
    wake_cv: Arc<Condvar>,
    keep_awake_flag: Arc<AtomicBool>,
}

impl PowerManager {
    pub fn new() -> Self {
        let inner = Arc::new(Mutex::new(PowerInner {
            scheduled_action: None,
            execute_at_ms: None,
            after_episode: false,
            last_activity: None,
            active_stream: false,
            pending_task: None,
        }));
        let wake_cv = Arc::new(Condvar::new());
        let keep_awake_flag = Arc::new(AtomicBool::new(false));

        // Dedicated OS thread for Win32 SetThreadExecutionState (thread-local on Windows).
        // Uses Condvar so sleep_now / shutdown releases keep-awake IMMEDIATELY on the owning thread.
        let inner_bg = inner.clone();
        let cv_bg = wake_cv.clone();
        let flag_bg = keep_awake_flag.clone();
        std::thread::spawn(move || {
            let mut applied = false;
            loop {
                let should_keep = {
                    let Ok(guard) = inner_bg.lock() else {
                        std::thread::sleep(Duration::from_secs(5));
                        continue;
                    };
                    let (g, _) = cv_bg
                        .wait_timeout(guard, Duration::from_secs(10))
                        .unwrap_or_else(|e| e.into_inner());
                    // Release keep-awake immediately if a power-off is imminent (<= 65s)
                    let imminent_power = g
                        .execute_at_ms
                        .map(|t| t - now_ms() <= 65_000)
                        .unwrap_or(false);
                    if imminent_power {
                        false
                    } else if g.active_stream {
                        true
                    } else if let Some(last) = g.last_activity {
                        last.elapsed().as_secs() < KEEP_AWAKE_IDLE_SECS
                    } else {
                        false
                    }
                };

                if should_keep != applied {
                    set_windows_keep_awake(should_keep);
                    applied = should_keep;
                    flag_bg.store(should_keep, Ordering::Relaxed);
                } else if should_keep {
                    // Refresh periodically while active
                    set_windows_keep_awake(true);
                }
            }
        });

        Self {
            inner,
            wake_cv,
            keep_awake_flag,
        }
    }

    pub fn touch_activity(&self) {
        if let Ok(mut g) = self.inner.lock() {
            g.last_activity = Some(Instant::now());
        }
        self.wake_cv.notify_all();
    }

    pub fn set_active_stream(&self, active: bool) {
        if let Ok(mut g) = self.inner.lock() {
            g.active_stream = active;
            if active {
                g.last_activity = Some(Instant::now());
            }
        }
        self.wake_cv.notify_all();
    }

    pub fn status(&self) -> PowerStatus {
        let now = now_ms();
        let g = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => {
                return PowerStatus {
                    scheduled_action: None,
                    execute_at_ms: None,
                    remaining_sec: None,
                    after_episode: false,
                    keep_awake_active: false,
                };
            }
        };
        let (scheduled_action, execute_at_ms, remaining_sec) = match (&g.scheduled_action, g.execute_at_ms) {
            (Some(act), Some(target)) if target > now => {
                (Some(act.clone()), Some(target), Some((target - now + 999) / 1000))
            }
            _ => (None, None, None),
        };
        PowerStatus {
            scheduled_action,
            execute_at_ms,
            remaining_sec,
            after_episode: g.after_episode,
            keep_awake_active: self.keep_awake_flag.load(Ordering::Relaxed),
        }
    }

    pub fn set_after_episode(&self, enabled: bool) -> PowerStatus {
        if let Ok(mut g) = self.inner.lock() {
            g.after_episode = enabled;
        }
        crate::diag_log::info("power", &format!("after_episode={enabled}"));
        self.status()
    }

    pub fn schedule_shutdown(&self, delay_sec: u64) -> Result<PowerStatus, String> {
        let clamped = delay_sec.clamp(15, 6 * 3600);
        self.cancel_internal();

        let target_ms = now_ms() + (clamped as i64) * 1000;
        let inner_ref = self.inner.clone();

        if clamped <= 60 {
            // Issue native Windows cancellable shutdown right away
            run_windows_shutdown(clamped)?;
            if let Ok(mut g) = self.inner.lock() {
                g.scheduled_action = Some("shutdown".to_string());
                g.execute_at_ms = Some(target_ms);
            }
        } else {
            // Host-side timer so iPhone screen-lock cannot stop scheduled bedtime shutdown.
            // Triggers native Windows 30-second cancellable shutdown near the end.
            let wait_secs = clamped.saturating_sub(30);
            let handle = tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(wait_secs)).await;
                let still_scheduled = inner_ref
                    .lock()
                    .map(|g| g.scheduled_action.as_deref() == Some("shutdown"))
                    .unwrap_or(false);
                if still_scheduled {
                    crate::diag_log::info("power", "scheduled timer elapsed, triggering 30s Windows shutdown");
                    if let Err(e) = run_windows_shutdown(30) {
                        crate::diag_log::error("power", &format!("scheduled shutdown failed: {e}"));
                    }
                }
            });
            if let Ok(mut g) = self.inner.lock() {
                g.scheduled_action = Some("shutdown".to_string());
                g.execute_at_ms = Some(target_ms);
                g.pending_task = Some(handle);
            }
        }

        crate::diag_log::info("power", &format!("scheduled shutdown in {clamped}s"));
        Ok(self.status())
    }

    pub fn trigger_episode_ended(&self) -> Result<PowerStatus, String> {
        let should_trigger = self
            .inner
            .lock()
            .map(|mut g| {
                let flag = g.after_episode;
                g.after_episode = false;
                flag
            })
            .unwrap_or(false);

        if should_trigger {
            crate::diag_log::info("power", "episode ended with after_episode=true, scheduling 45s shutdown");
            return self.schedule_shutdown(45);
        }
        Ok(self.status())
    }

    pub fn sleep_now(&self) -> Result<PowerStatus, String> {
        self.cancel_internal();
        if let Ok(mut g) = self.inner.lock() {
            g.active_stream = false;
            g.last_activity = None;
        }
        // Wake the dedicated Keep-Awake thread so it releases ES_CONTINUOUS on its own thread immediately
        self.wake_cv.notify_all();
        self.keep_awake_flag.store(false, Ordering::Relaxed);

        crate::diag_log::info("power", "remote sleep requested, suspending PC in 1s");
        // Delay slightly so HTTP 200 reaches iPhone before Wi-Fi drops
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(1200)).await;
            if let Err(e) = run_windows_sleep() {
                crate::diag_log::error("power", &format!("sleep failed: {e}"));
            }
        });
        Ok(self.status())
    }

    pub fn cancel(&self) -> PowerStatus {
        self.cancel_internal();
        crate::diag_log::info("power", "power action cancelled");
        self.status()
    }

    fn cancel_internal(&self) {
        if let Ok(mut g) = self.inner.lock() {
            if let Some(h) = g.pending_task.take() {
                h.abort();
            }
            g.scheduled_action = None;
            g.execute_at_ms = None;
            g.after_episode = false;
        }
        cancel_windows_shutdown();
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(target_os = "windows")]
fn set_windows_keep_awake(enable: bool) {
    use windows::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED,
    };
    unsafe {
        if enable {
            // Prevents automatic Windows Sleep while allowing the monitor to turn off.
            let _ = SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
        } else {
            let _ = SetThreadExecutionState(ES_CONTINUOUS);
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn set_windows_keep_awake(_enable: bool) {}

#[cfg(target_os = "windows")]
fn run_windows_shutdown(delay_sec: u64) -> Result<(), String> {
    let mut cmd = Command::new("shutdown");
    cmd.args([
        "/s",
        "/t",
        &delay_sec.to_string(),
        "/c",
        "SubLens 手机伴看已安排关机，可在手机端或命令行 shutdown /a 取消",
    ]);
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd
        .output()
        .map_err(|e| format!("无法执行系统关机命令: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "系统关机命令返回失败".to_string()
        } else {
            stderr
        });
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn run_windows_shutdown(_delay_sec: u64) -> Result<(), String> {
    Err("当前系统暂不支持远程关机".to_string())
}

#[cfg(target_os = "windows")]
fn cancel_windows_shutdown() {
    let mut cmd = Command::new("shutdown");
    cmd.arg("/a");
    cmd.creation_flags(CREATE_NO_WINDOW);
    let _ = cmd.output();
}

#[cfg(not(target_os = "windows"))]
fn cancel_windows_shutdown() {}

#[cfg(target_os = "windows")]
fn run_windows_sleep() -> Result<(), String> {
    let mut cmd = Command::new("powershell");
    cmd.args([
        "-NoProfile",
        "-WindowStyle",
        "Hidden",
        "-Command",
        "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false) | Out-Null",
    ]);
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd
        .output()
        .map_err(|e| format!("无法执行系统睡眠命令: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn run_windows_sleep() -> Result<(), String> {
    Err("当前系统暂不支持远程睡眠".to_string())
}
