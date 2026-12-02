use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

struct PtyHandle {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
}

#[derive(Default)]
pub struct NativePtyRegistry {
    sessions: Arc<Mutex<HashMap<String, PtyHandle>>>,
}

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

#[tauri::command]
fn read_local_ssh_config() -> Result<String, String> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .ok_or_else(|| "Home directory not found".to_string())?;
    let path = PathBuf::from(home).join(".ssh").join("config");
    std::fs::read_to_string(path).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_native_pty(
    app: AppHandle,
    state: State<'_, NativePtyRegistry>,
    session_id: String,
    shell: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
) -> Result<(), String> {
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: rows.unwrap_or(32),
            cols: cols.unwrap_or(110),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;

    let default_shell = if cfg!(windows) {
        match shell.as_deref() {
            Some("cmd") => "cmd.exe".to_string(),
            Some("wsl") => "wsl.exe".to_string(),
            _ => "powershell.exe".to_string(),
        }
    } else {
        shell.filter(|s| s != "auto").unwrap_or_else(|| {
            std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string())
        })
    };

    let cmd = CommandBuilder::new(default_shell);
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;

    {
        let mut map = state.sessions.lock().map_err(|e| e.to_string())?;
        map.insert(
            session_id.clone(),
            PtyHandle {
                master: pair.master,
                writer,
            },
        );
    }

    let sid_clone = session_id.clone();
    let registry_ref = state.sessions.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let chunk = String::from_utf8_lossy(&buf[..n]).to_string();
                    let _ = app.emit(
                        "native-pty-data",
                        NativePtyDataPayload {
                            session_id: sid_clone.clone(),
                            data: chunk,
                        },
                    );
                }
            }
        }
        let _ = child.wait();
        if let Ok(mut map) = registry_ref.lock() {
            map.remove(&sid_clone);
        }
        let _ = app.emit("native-pty-exit", sid_clone);
    });

    Ok(())
}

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
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn close_native_pty(
    state: State<'_, NativePtyRegistry>,
    session_id: String,
) -> Result<(), String> {
    let mut map = state.sessions.lock().map_err(|e| e.to_string())?;
    map.remove(&session_id);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running Terminvox Tauri shell");
}
