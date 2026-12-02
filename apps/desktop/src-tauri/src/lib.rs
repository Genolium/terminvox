use std::path::PathBuf;
use serde::Serialize;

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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_platform_info,
            get_gateway_url,
            check_local_ssh_config_path
        ])
        .run(tauri::generate_context!())
        .expect("error while running Terminvox Tauri shell");
}
