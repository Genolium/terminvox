#[cfg(not(any(target_os = "android", target_os = "ios")))]
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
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
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
#[cfg(any(target_os = "android", target_os = "ios"))]
use tauri::{AppHandle, State};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
static NEXT_PTY_GEN: AtomicU64 = AtomicU64::new(1);

#[cfg(not(any(target_os = "android", target_os = "ios")))]
struct PtyHandle {
    generation: u64,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[derive(Default)]
pub struct NativePtyRegistry {
    sessions: Arc<Mutex<HashMap<String, PtyHandle>>>,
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

#[derive(Serialize)]
pub struct PlatformInfo {
    pub os: &'static str,
    pub arch: &'static str,
    pub gateway_url: String,
}

#[tauri::command]
fn get_platform_info() -> PlatformInfo {
    PlatformInfo {
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        gateway_url: std::env::var("TERMINVOX_GATEWAY_URL")
            .unwrap_or_else(|_| "http://127.0.0.1:47821".to_string()),
    }
}

#[tauri::command]
fn get_gateway_url() -> String {
    std::env::var("TERMINVOX_GATEWAY_URL")
        .unwrap_or_else(|_| "http://127.0.0.1:47821".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn check_local_ssh_config_path() -> Option<String> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    let path = PathBuf::from(home).join(".ssh").join("config");
    if path.exists() {
        Some(path.to_string_lossy().to_string())
    } else {
        None
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
fn check_local_ssh_config_path() -> Option<String> {
    None
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn read_local_ssh_config() -> Result<String, String> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .ok_or_else(|| "Home directory not found".to_string())?;
    let path = PathBuf::from(home).join(".ssh").join("config");
    std::fs::read_to_string(path).map_err(|e| e.to_string())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
fn read_local_ssh_config() -> Result<String, String> {
    Err("Локальный ~/.ssh/config недоступен в мобильной песочнице".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn validate_allowed_shell(shell: Option<String>) -> Result<String, String> {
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
            "auto" => Ok(std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string())),
            "bash" | "zsh" | "sh" | "fish" => Ok(req),
            other => Err(format!("Disallowed shell profile: {other}")),
        }
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn open_native_pty(
    app: AppHandle,
    state: State<'_, NativePtyRegistry>,
    session_id: String,
    shell: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
) -> Result<(), String> {
    let resolved_shell = validate_allowed_shell(shell)?;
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

    let cmd = CommandBuilder::new(resolved_shell);
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    let killer = child.clone_killer();
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let generation = NEXT_PTY_GEN.fetch_add(1, Ordering::Relaxed);

    {
        let mut map = state.sessions.lock().map_err(|e| e.to_string())?;
        if let Some(mut old) = map.insert(
            session_id.clone(),
            PtyHandle {
                generation,
                master: pair.master,
                writer,
                killer,
            },
        ) {
            let _ = old.killer.kill();
        }
    }

    let sid_clone = session_id.clone();
    let registry_ref = state.sessions.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut pending: Vec<u8> = Vec::with_capacity(4);
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    pending.extend_from_slice(&buf[..n]);
                    // Emit valid UTF-8 prefix and carry incomplete trailing sequence to next chunk
                    let mut valid_up_to = pending.len();
                    match std::str::from_utf8(&pending) {
                        Ok(s) => {
                            let _ = app.emit(
                                "native-pty-data",
                                NativePtyDataPayload {
                                    session_id: sid_clone.clone(),
                                    data: s.to_string(),
                                },
                            );
                            pending.clear();
                            continue;
                        }
                        Err(err) => {
                            if err.error_len().is_none() {
                                valid_up_to = err.valid_up_to();
                            }
                        }
                    }
                    if valid_up_to > 0 {
                        let chunk = String::from_utf8_lossy(&pending[..valid_up_to]).to_string();
                        let _ = app.emit(
                            "native-pty-data",
                            NativePtyDataPayload {
                                session_id: sid_clone.clone(),
                                data: chunk,
                            },
                        );
                        pending.drain(..valid_up_to);
                    }
                }
            }
        }
        if !pending.is_empty() {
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
        if let Ok(mut map) = registry_ref.lock() {
            if map.get(&sid_clone).map(|h| h.generation) == Some(generation) {
                map.remove(&sid_clone);
            }
        }
        let _ = app.emit("native-pty-exit", sid_clone);
    });

    Ok(())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[allow(unused_variables)]
#[tauri::command]
fn open_native_pty(
    app: AppHandle,
    state: State<'_, NativePtyRegistry>,
    session_id: String,
    shell: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
) -> Result<(), String> {
    Err("Локальный системный PTY недоступен в мобильной песочнице ОС; подключитесь к SSH-хосту или шлюзу VoxSync".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn write_native_pty(
    state: State<'_, NativePtyRegistry>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    let mut map = state.sessions.lock().map_err(|e| e.to_string())?;
    let handle = map
        .get_mut(&session_id)
        .ok_or_else(|| "PTY session not found".to_string())?;
    handle
        .writer
        .write_all(data.as_bytes())
        .map_err(|e| e.to_string())?;
    handle.writer.flush().map_err(|e| e.to_string())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[allow(unused_variables)]
#[tauri::command]
fn write_native_pty(
    state: State<'_, NativePtyRegistry>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    Err("PTY session not found".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn resize_native_pty(
    state: State<'_, NativePtyRegistry>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let map = state.sessions.lock().map_err(|e| e.to_string())?;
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
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[allow(unused_variables)]
#[tauri::command]
fn resize_native_pty(
    state: State<'_, NativePtyRegistry>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn close_native_pty(
    state: State<'_, NativePtyRegistry>,
    session_id: String,
) -> Result<(), String> {
    let mut map = state.sessions.lock().map_err(|e| e.to_string())?;
    if let Some(mut handle) = map.remove(&session_id) {
        let _ = handle.killer.kill();
    }
    Ok(())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[allow(unused_variables)]
#[tauri::command]
fn close_native_pty(
    state: State<'_, NativePtyRegistry>,
    session_id: String,
) -> Result<(), String> {
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(NativePtyRegistry::default())
        .invoke_handler(tauri::generate_handler![
            get_platform_info,
            get_gateway_url,
            check_local_ssh_config_path,
            read_local_ssh_config,
            open_native_pty,
            write_native_pty,
            resize_native_pty,
            close_native_pty
        ]);

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder
            .build(tauri::generate_context!())
            .expect("error while building Terminvox Tauri shell")
            .run(|app_handle, event| {
                if let RunEvent::Exit = event {
                    let sessions = app_handle.state::<NativePtyRegistry>().sessions.clone();
                    if let Ok(mut map) = sessions.lock() {
                        for (_, mut handle) in map.drain() {
                            let _ = handle.killer.kill();
                        }
                    };
                }
            });
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        builder
            .run(tauri::generate_context!())
            .expect("error while running Terminvox Tauri shell");
    }
}
