#[cfg(not(any(target_os = "android", target_os = "ios")))]
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use serde::Serialize;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use std::collections::HashMap;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use std::io::{Read, Write};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use std::path::PathBuf;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex,
};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::{AppHandle, Emitter, State};
#[cfg(any(target_os = "android", target_os = "ios"))]
use tauri::{AppHandle, State};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
static NEXT_PTY_GEN: AtomicU64 = AtomicU64::new(1);

#[cfg(not(any(target_os = "android", target_os = "ios")))]
const MAX_NATIVE_PTYS: usize = 32;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
struct PtyHandle {
    generation: u64,
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[derive(Default)]
pub struct NativePtyRegistry {
    sessions: Arc<Mutex<HashMap<String, PtyHandle>>>,
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
impl NativePtyRegistry {
    pub(crate) fn kill_all(&self) {
        let drained: Vec<PtyHandle> = if let Ok(mut map) = self.sessions.lock() {
            map.drain().map(|(_, h)| h).collect()
        } else {
            Vec::new()
        };
        for mut handle in drained {
            let _ = handle.killer.kill();
            drop(handle);
        }
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[derive(Default)]
pub struct NativePtyRegistry;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[derive(Serialize, Clone)]
pub struct NativePtyDataPayload {
    pub session_id: String,
    pub data: String,
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) fn decode_utf8_streaming(pending: &mut Vec<u8>) -> String {
    let mut out = String::new();
    loop {
        match std::str::from_utf8(pending) {
            Ok(s) => {
                out.push_str(s);
                pending.clear();
                break;
            }
            Err(err) => {
                let valid_len = err.valid_up_to();
                if valid_len > 0 {
                    if let Ok(valid_str) = std::str::from_utf8(&pending[..valid_len]) {
                        out.push_str(valid_str);
                    }
                }
                if let Some(bad_len) = err.error_len() {
                    out.push('\u{FFFD}');
                    pending.drain(..valid_len + bad_len);
                } else {
                    if valid_len > 0 {
                        pending.drain(..valid_len);
                    }
                    break;
                }
            }
        }
    }
    out
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) fn validate_allowed_shell(shell: Option<String>) -> Result<String, String> {
    let req = shell.unwrap_or_else(|| "auto".to_string());
    if cfg!(windows) {
        match req.as_str() {
            "auto" | "powershell" => Ok("powershell.exe".to_string()),
            "pwsh" => Ok("pwsh.exe".to_string()),
            "cmd" => Ok("cmd.exe".to_string()),
            "wsl" => Ok("wsl.exe".to_string()),
            other => Err(format!("Disallowed shell profile: {other}")),
        }
    } else {
        match req.as_str() {
            "auto" => Ok(std::env::var("SHELL")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "/bin/bash".to_string())),
            "bash" | "zsh" | "sh" | "fish" => Ok(req),
            other => Err(format!("Disallowed shell profile: {other}")),
        }
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) fn validate_session_id(session_id: &str) -> Result<(), String> {
    if session_id.trim().is_empty() || session_id.len() > 128 {
        return Err("Некорректный идентификатор PTY-сессии".to_string());
    }
    if session_id.chars().any(|c| c.is_control()) {
        return Err("Идентификатор PTY-сессии содержит управляющие символы".to_string());
    }
    Ok(())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn resolve_pty_cwd(requested: Option<String>) -> Option<PathBuf> {
    if let Some(raw) = requested {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && !trimmed.contains('\0') {
            let candidate = PathBuf::from(trimmed);
            if candidate.is_dir() {
                return Some(candidate);
            }
        }
    }
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub(crate) async fn open_native_pty(
    app: AppHandle,
    state: State<'_, NativePtyRegistry>,
    session_id: String,
    shell: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
    cwd: Option<String>,
) -> Result<(), String> {
    let sessions_arc = state.sessions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        validate_session_id(&session_id)?;
        let resolved_shell = validate_allowed_shell(shell)?;
        {
            let map = sessions_arc.lock().map_err(|e| e.to_string())?;
            if !map.contains_key(&session_id) && map.len() >= MAX_NATIVE_PTYS {
                return Err(format!(
                    "Превышен лимит локальных PTY-сессий ({MAX_NATIVE_PTYS})"
                ));
            }
        }
        let safe_cols = cols.unwrap_or(110).clamp(1, 500);
        let safe_rows = rows.unwrap_or(32).clamp(1, 200);
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: safe_rows,
                cols: safe_cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())?;

        let mut cmd = CommandBuilder::new(resolved_shell);
        if let Some(dir) = resolve_pty_cwd(cwd) {
            cmd.cwd(dir);
        }
        cmd.env("TERM", "xterm-256color");
        for (k, _) in std::env::vars() {
            if k.starts_with("TERMINVOX_") {
                cmd.env_remove(&k);
            }
        }
        let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
        let killer = child.clone_killer();

        let mut reader = match pair.master.try_clone_reader() {
            Ok(r) => r,
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e.to_string());
            }
        };
        let writer = match pair.master.take_writer() {
            Ok(w) => Arc::new(Mutex::new(w)),
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e.to_string());
            }
        };
        let generation = NEXT_PTY_GEN.fetch_add(1, Ordering::Relaxed);

        let replaced_old = {
            let mut map = match sessions_arc.lock() {
                Ok(m) => m,
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(e.to_string());
                }
            };
            map.insert(
                session_id.clone(),
                PtyHandle {
                    generation,
                    master: pair.master,
                    writer,
                    killer,
                },
            )
        };
        // Release global registry lock before killing/dropping previous ConPTY handle
        if let Some(mut old) = replaced_old {
            let _ = old.killer.kill();
            drop(old);
        }

        let sid_clone = session_id.clone();
        let registry_ref = sessions_arc.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 16384];
            let mut pending: Vec<u8> = Vec::with_capacity(4);
            let is_current = || -> bool {
                registry_ref
                    .lock()
                    .ok()
                    .and_then(|map| map.get(&sid_clone).map(|h| h.generation))
                    == Some(generation)
            };
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        pending.extend_from_slice(&buf[..n]);
                        let text = decode_utf8_streaming(&mut pending);
                        if !text.is_empty() && is_current() {
                            let _ = app.emit(
                                "native-pty-data",
                                NativePtyDataPayload {
                                    session_id: sid_clone.clone(),
                                    data: text,
                                },
                            );
                        }
                    }
                }
            }
            if !pending.is_empty() && is_current() {
                let chunk = String::from_utf8_lossy(&pending).to_string();
                let _ = app.emit(
                    "native-pty-data",
                    NativePtyDataPayload {
                        session_id: sid_clone.clone(),
                        data: chunk,
                    },
                );
            }
            let _ = child.wait();
            let removed_matching = if let Ok(mut map) = registry_ref.lock() {
                if map.get(&sid_clone).map(|h| h.generation) == Some(generation) {
                    map.remove(&sid_clone);
                    true
                } else {
                    false
                }
            } else {
                false
            };
            if removed_matching {
                let _ = app.emit("native-pty-exit", sid_clone);
            }
        });

        Ok(())
    })
    .await
    .map_err(|e| format!("PTY open task failed: {e}"))?
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[allow(unused_variables)]
#[tauri::command]
pub(crate) fn open_native_pty(
    app: AppHandle,
    state: State<'_, NativePtyRegistry>,
    session_id: String,
    shell: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
    cwd: Option<String>,
) -> Result<(), String> {
    Err("Локальный системный PTY недоступен в мобильной песочнице ОС; подключитесь к SSH-хосту или шлюзу VoxSync".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub(crate) async fn write_native_pty(
    state: State<'_, NativePtyRegistry>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    let sessions_arc = state.sessions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Release global session registry lock before performing blocking PTY pipe I/O
        let writer_arc = {
            let map = sessions_arc.lock().map_err(|e| e.to_string())?;
            map.get(&session_id)
                .map(|h| h.writer.clone())
                .ok_or_else(|| "PTY session not found".to_string())?
        };
        let mut writer = writer_arc.lock().map_err(|e| e.to_string())?;
        writer
            .write_all(data.as_bytes())
            .map_err(|e| e.to_string())?;
        writer.flush().map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("PTY write task failed: {e}"))?
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[allow(unused_variables)]
#[tauri::command]
pub(crate) fn write_native_pty(
    state: State<'_, NativePtyRegistry>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    Err("PTY session not found".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub(crate) async fn resize_native_pty(
    state: State<'_, NativePtyRegistry>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let sessions_arc = state.sessions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let map = sessions_arc.lock().map_err(|e| e.to_string())?;
        if let Some(handle) = map.get(&session_id) {
            handle
                .master
                .resize(PtySize {
                    rows: rows.clamp(1, 200),
                    cols: cols.clamp(1, 500),
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("PTY resize task failed: {e}"))?
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[allow(unused_variables)]
#[tauri::command]
pub(crate) fn resize_native_pty(
    state: State<'_, NativePtyRegistry>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub(crate) async fn close_native_pty(
    state: State<'_, NativePtyRegistry>,
    session_id: String,
) -> Result<(), String> {
    let sessions_arc = state.sessions.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let removed = {
            let mut map = sessions_arc.lock().map_err(|e| e.to_string())?;
            map.remove(&session_id)
        };
        if let Some(mut handle) = removed {
            let _ = handle.killer.kill();
            drop(handle);
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("PTY close task failed: {e}"))?
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[allow(unused_variables)]
#[tauri::command]
pub(crate) fn close_native_pty(
    state: State<'_, NativePtyRegistry>,
    session_id: String,
) -> Result<(), String> {
    Ok(())
}
