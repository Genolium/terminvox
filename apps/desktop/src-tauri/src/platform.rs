use serde::Serialize;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use std::path::PathBuf;

#[derive(Serialize)]
pub struct PlatformInfo {
    pub os: &'static str,
    pub arch: &'static str,
    pub gateway_url: String,
}

pub(crate) fn resolve_gateway_url_value(env_val: Option<&str>) -> String {
    env_val
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("http://127.0.0.1:47821")
        .to_string()
}

#[tauri::command]
pub(crate) fn get_platform_info() -> PlatformInfo {
    PlatformInfo {
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        gateway_url: resolve_gateway_url_value(
            std::env::var("TERMINVOX_GATEWAY_URL").ok().as_deref(),
        ),
    }
}

#[tauri::command]
pub(crate) fn get_gateway_url() -> String {
    resolve_gateway_url_value(std::env::var("TERMINVOX_GATEWAY_URL").ok().as_deref())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub(crate) fn check_local_ssh_config_path() -> Option<String> {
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
pub(crate) fn check_local_ssh_config_path() -> Option<String> {
    None
}
