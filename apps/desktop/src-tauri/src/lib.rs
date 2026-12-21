#[cfg(not(any(target_os = "android", target_os = "ios")))]
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use std::collections::HashMap;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use std::io::{Read, Write};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use std::path::{Path, PathBuf};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use std::time::{SystemTime, UNIX_EPOCH};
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
static NEXT_TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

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
#[serde(rename_all = "camelCase")]
pub struct LocalFsEntry {
    pub name: String,
    pub path: String,
    pub is_directory: bool,
    pub is_symlink: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub symlink_target: Option<String>,
    pub size: u64,
    pub mode: u32,
    pub mode_octal: String,
    pub uid: u32,
    pub gid: u32,
    pub mtime_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFsListResult {
    pub path: String,
    pub entries: Vec<LocalFsEntry>,
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
const MAX_LOCAL_TRANSFER_BYTES: u64 = 7 * 1024 * 1024;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
const MAX_LOCAL_FS_ENTRIES: usize = 5_000;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
const MAX_LOCAL_BASE64_INPUT_BYTES: usize = (MAX_LOCAL_TRANSFER_BYTES as usize).div_ceil(3) * 4 + 1024;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn strip_windows_verbatim_prefix_str(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.to_string()
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn strip_windows_verbatim_prefix(path: &Path) -> String {
    let raw = path.to_string_lossy();
    strip_windows_verbatim_prefix_str(&raw)
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn validate_local_fs_path(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 4096 || trimmed.contains('\0') {
        return Err("Некорректный локальный путь".to_string());
    }
    Ok(trimmed.to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn decode_utf8_streaming(pending: &mut Vec<u8>) -> String {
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
fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((triple >> 6) & 0x3f) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(triple & 0x3f) as usize] as char } else { '=' });
    }
    out
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    fn decode_char(c: u8) -> Result<u8, String> {
        match c {
            b'A'..=b'Z' => Ok(c - b'A'),
            b'a'..=b'z' => Ok(c - b'a' + 26),
            b'0'..=b'9' => Ok(c - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err("Invalid base64 character".to_string()),
        }
    }

    let cleaned: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if !cleaned.len().is_multiple_of(4) {
        return Err("Invalid base64 length".to_string());
    }
    let total_chunks = cleaned.len() / 4;
    let mut out = Vec::with_capacity(total_chunks * 3);
    for (idx, chunk) in cleaned.as_chunks::<4>().0.iter().enumerate() {
        let is_last = idx + 1 == total_chunks;
        if chunk[0] == b'=' || chunk[1] == b'=' {
            return Err("Invalid base64 padding".to_string());
        }
        let has_pad = chunk[2] == b'=' || chunk[3] == b'=';
        if has_pad && !is_last {
            return Err("Invalid base64 mid-stream padding".to_string());
        }
        if chunk[2] == b'=' && chunk[3] != b'=' {
            return Err("Invalid base64 padding sequence".to_string());
        }
        let v0 = decode_char(chunk[0])? as u32;
        let v1 = decode_char(chunk[1])? as u32;
        let v2 = if chunk[2] == b'=' { 0 } else { decode_char(chunk[2])? as u32 };
        let v3 = if chunk[3] == b'=' { 0 } else { decode_char(chunk[3])? as u32 };
        let triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
        out.push(((triple >> 16) & 0xff) as u8);
        if chunk[2] != b'=' {
            out.push(((triple >> 8) & 0xff) as u8);
        }
        if chunk[3] != b'=' {
            out.push((triple & 0xff) as u8);
        }
    }
    Ok(out)
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn list_local_fs_sync(path: Option<String>) -> Result<LocalFsListResult, String> {
    let default_root = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            if cfg!(windows) {
                PathBuf::from("C:\\")
            } else {
                PathBuf::from("/")
            }
        });

    let target = match path {
        Some(ref s) if !s.trim().is_empty() => PathBuf::from(validate_local_fs_path(s)?),
        _ => default_root,
    };

    let resolved = std::fs::canonicalize(&target).unwrap_or_else(|_| target.clone());
    let rd = std::fs::read_dir(&resolved).map_err(|e| format!("Не удалось открыть локальную папку: {e}"))?;
    let mut entries = Vec::new();

    for item in rd.flatten() {
        if entries.len() >= MAX_LOCAL_FS_ENTRIES {
            break;
        }
        let name = item.file_name().to_string_lossy().to_string();
        let full_path = item.path();
        let sym_meta = match std::fs::symlink_metadata(&full_path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        let is_symlink = sym_meta.file_type().is_symlink();
        let symlink_target = if is_symlink {
            std::fs::read_link(&full_path)
                .ok()
                .map(|t| strip_windows_verbatim_prefix(&t))
        } else {
            None
        };
        let meta = if is_symlink {
            std::fs::metadata(&full_path).unwrap_or(sym_meta)
        } else {
            sym_meta
        };
        let is_directory = meta.is_dir();
        let size = if is_directory { 0 } else { meta.len() };
        #[cfg(unix)]
        let (mode, uid, gid) = {
            use std::os::unix::fs::{MetadataExt, PermissionsExt};
            (meta.permissions().mode(), meta.uid(), meta.gid())
        };
        #[cfg(not(unix))]
        let (mode, uid, gid): (u32, u32, u32) = (
            if is_directory { 0o040755 } else { 0o100644 },
            0,
            0,
        );
        let mode_octal = format!("0{:03o}", mode & 0o777);
        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        entries.push(LocalFsEntry {
            name,
            path: strip_windows_verbatim_prefix(&full_path),
            is_directory,
            is_symlink,
            symlink_target,
            size,
            mode,
            mode_octal,
            uid,
            gid,
            mtime_ms,
        });
    }

    entries.sort_by_cached_key(|e| (!e.is_directory, e.name.to_lowercase()));

    Ok(LocalFsListResult {
        path: strip_windows_verbatim_prefix(&resolved),
        entries,
    })
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
async fn list_local_fs(path: Option<String>) -> Result<LocalFsListResult, String> {
    tauri::async_runtime::spawn_blocking(move || list_local_fs_sync(path))
        .await
        .map_err(|e| format!("FS task failed: {e}"))?
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[allow(unused_variables)]
#[tauri::command]
fn list_local_fs(path: Option<String>) -> Result<LocalFsListResult, String> {
    Err("Локальная ФС недоступна в мобильной песочнице ОС".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn read_file_base64_bounded(valid_path: &str) -> Result<String, String> {
    // Check path metadata before opening so special files (FIFOs/sockets/devices) never block on open()
    let pre_meta = std::fs::metadata(valid_path).map_err(|e| format!("Не удалось открыть файл: {e}"))?;
    if !pre_meta.is_file() {
        return Err("Указанный локальный путь не является обычным файлом".to_string());
    }
    let file = std::fs::File::open(valid_path).map_err(|e| format!("Не удалось открыть файл: {e}"))?;
    let meta = file.metadata().map_err(|e| format!("Не удалось прочитать метаданные файла: {e}"))?;
    if !meta.is_file() {
        return Err("Указанный локальный путь не является обычным файлом".to_string());
    }
    if meta.len() > MAX_LOCAL_TRANSFER_BYTES {
        return Err(format!(
            "Файл слишком велик для передачи через шлюз ({} байт; лимит {} байт)",
            meta.len(),
            MAX_LOCAL_TRANSFER_BYTES
        ));
    }
    let mut bytes = Vec::with_capacity(meta.len().min(MAX_LOCAL_TRANSFER_BYTES) as usize);
    file.take(MAX_LOCAL_TRANSFER_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Ошибка чтения файла: {e}"))?;
    if bytes.len() as u64 > MAX_LOCAL_TRANSFER_BYTES {
        return Err(format!(
            "Размер файла превысил лимит передачи ({MAX_LOCAL_TRANSFER_BYTES} байт)"
        ));
    }
    Ok(base64_encode(&bytes))
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
async fn read_local_file_base64(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let valid_path = validate_local_fs_path(&path)?;
        read_file_base64_bounded(&valid_path)
    })
    .await
    .map_err(|e| format!("FS read task failed: {e}"))?
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[allow(unused_variables)]
#[tauri::command]
fn read_local_file_base64(path: String) -> Result<String, String> {
    Err("Локальная ФС недоступна в мобильной песочнице ОС".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn write_bytes_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if target.is_dir() {
        return Err("Нельзя перезаписать директорию файлом".to_string());
    }
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| format!("Не удалось создать папку: {e}"))?;
        }
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = NEXT_TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let stem_prefix: String = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file")
        .chars()
        .take(48)
        .collect();
    let tmp_name = format!(
        ".{}.tvx-{}-{}-{}.tmp",
        stem_prefix,
        std::process::id(),
        stamp,
        seq
    );
    let tmp_path = target.with_file_name(tmp_name);
    let write_res = (|| -> std::io::Result<()> {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp_path)?;
        f.write_all(bytes)?;
        f.sync_all()
    })();
    if let Err(e) = write_res {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("Не удалось записать временный файл: {e}"));
    }
    for attempt in 0..5u64 {
        match std::fs::rename(&tmp_path, target) {
            Ok(()) => return Ok(()),
            Err(e) if attempt < 4 && (e.kind() == std::io::ErrorKind::PermissionDenied || e.raw_os_error() == Some(32)) => {
                std::thread::sleep(std::time::Duration::from_millis(10 * (attempt + 1)));
            }
            Err(e) => {
                let _ = std::fs::remove_file(&tmp_path);
                return Err(format!("Не удалось сохранить локальный файл: {e}"));
            }
        }
    }
    Ok(())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn write_local_file_base64_sync(path: &str, content_base64: &str) -> Result<usize, String> {
    let valid_path = validate_local_fs_path(path)?;
    if content_base64.len() > MAX_LOCAL_BASE64_INPUT_BYTES {
        return Err(format!(
            "Переданный файл превышает допустимый размер ({MAX_LOCAL_TRANSFER_BYTES} байт)"
        ));
    }
    let bytes = base64_decode(content_base64)?;
    if bytes.len() > MAX_LOCAL_TRANSFER_BYTES as usize {
        return Err(format!(
            "Декодированный файл превышает допустимый размер ({MAX_LOCAL_TRANSFER_BYTES} байт)"
        ));
    }
    write_bytes_atomic(Path::new(&valid_path), &bytes)?;
    Ok(bytes.len())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
async fn write_local_file_base64(path: String, content_base64: String) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || write_local_file_base64_sync(&path, &content_base64))
        .await
        .map_err(|e| format!("FS write task failed: {e}"))?
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[allow(unused_variables)]
#[tauri::command]
fn write_local_file_base64(path: String, content_base64: String) -> Result<usize, String> {
    Err("Локальная ФС недоступна в мобильной песочнице ОС".to_string())
}

#[derive(Serialize)]
pub struct PlatformInfo {
    pub os: &'static str,
    pub arch: &'static str,
    pub gateway_url: String,
}

fn resolve_gateway_url_value(env_val: Option<&str>) -> String {
    env_val
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("http://127.0.0.1:47821")
        .to_string()
}

#[tauri::command]
fn get_platform_info() -> PlatformInfo {
    PlatformInfo {
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        gateway_url: resolve_gateway_url_value(std::env::var("TERMINVOX_GATEWAY_URL").ok().as_deref()),
    }
}

#[tauri::command]
fn get_gateway_url() -> String {
    resolve_gateway_url_value(std::env::var("TERMINVOX_GATEWAY_URL").ok().as_deref())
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
const MAX_SSH_CONFIG_BYTES: u64 = 2 * 1024 * 1024;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn read_local_ssh_config_bounded(path: &Path) -> Result<String, String> {
    let pre_meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if !pre_meta.is_file() {
        return Err("Указанный ~/.ssh/config не является обычным файлом".to_string());
    }
    if pre_meta.len() > MAX_SSH_CONFIG_BYTES {
        return Err(format!(
            "Файл ~/.ssh/config превышает допустимый лимит ({MAX_SSH_CONFIG_BYTES} байт)"
        ));
    }
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("Указанный ~/.ssh/config не является обычным файлом".to_string());
    }
    let mut raw = Vec::with_capacity(meta.len().min(MAX_SSH_CONFIG_BYTES) as usize);
    file.take(MAX_SSH_CONFIG_BYTES + 1)
        .read_to_end(&mut raw)
        .map_err(|e| e.to_string())?;
    if raw.len() as u64 > MAX_SSH_CONFIG_BYTES {
        return Err(format!(
            "Файл ~/.ssh/config превысил допустимый лимит ({MAX_SSH_CONFIG_BYTES} байт)"
        ));
    }
    String::from_utf8(raw).map_err(|e| format!("Некорректная кодировка UTF-8 в ~/.ssh/config: {e}"))
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
async fn read_local_ssh_config() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let home = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .ok_or_else(|| "Home directory not found".to_string())?;
        let path = PathBuf::from(home).join(".ssh").join("config");
        read_local_ssh_config_bounded(&path)
    })
    .await
    .map_err(|e| format!("SSH config read failed: {e}"))?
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
const MAX_NATIVE_PTYS: usize = 32;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn validate_session_id(session_id: &str) -> Result<(), String> {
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
async fn open_native_pty(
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
                return Err(format!("Превышен лимит локальных PTY-сессий ({MAX_NATIVE_PTYS})"));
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
fn open_native_pty(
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
async fn write_native_pty(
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
fn write_native_pty(
    state: State<'_, NativePtyRegistry>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    Err("PTY session not found".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
async fn resize_native_pty(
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
async fn close_native_pty(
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
            list_local_fs,
            read_local_file_base64,
            write_local_file_base64,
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
                    let drained: Vec<PtyHandle> = if let Ok(mut map) = sessions.lock() {
                        map.drain().map(|(_, h)| h).collect()
                    } else {
                        Vec::new()
                    };
                    for mut handle in drained {
                        let _ = handle.killer.kill();
                        drop(handle);
                    }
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

#[cfg(all(test, not(any(target_os = "android", target_os = "ios"))))]
mod tests {
    use super::{
        base64_decode, base64_encode, decode_utf8_streaming, strip_windows_verbatim_prefix_str,
        validate_allowed_shell, validate_local_fs_path, write_bytes_atomic,
    };

    #[test]
    fn base64_roundtrip_and_strict_padding() {
        for sample in [b"".as_slice(), b"a", b"ab", b"abc", b"\x00\xff\x80Terminvox!"] {
            let enc = base64_encode(sample);
            let dec = base64_decode(&enc).expect("valid base64 must decode");
            assert_eq!(dec, sample);
        }
        assert!(base64_decode("AA==AAAA").is_err(), "mid-stream padding must fail");
        assert!(base64_decode("AA=A").is_err(), "malformed padding must fail");
        assert!(base64_decode("=AAA").is_err(), "leading padding must fail");
    }

    #[test]
    fn windows_verbatim_prefix_is_stripped_cleanly() {
        assert_eq!(strip_windows_verbatim_prefix_str(r"\\?\C:\Users\Admin"), r"C:\Users\Admin");
        assert_eq!(strip_windows_verbatim_prefix_str(r"\\?\UNC\server\share"), r"\\server\share");
        assert_eq!(strip_windows_verbatim_prefix_str("/home/deploy"), "/home/deploy");
    }

    #[test]
    fn local_fs_path_validation_rejects_empty_and_nul() {
        assert!(validate_local_fs_path("   ").is_err());
        assert!(validate_local_fs_path("/tmp/foo\0bar").is_err());
        assert_eq!(validate_local_fs_path("  /tmp/ok  ").unwrap(), "/tmp/ok");
    }

    #[test]
    fn utf8_streaming_preserves_split_tail_even_after_invalid_bytes() {
        // Invalid byte 0xff followed by valid ASCII + 2 bytes of 4-byte emoji U+1F680 (F0 9F 9A 80)
        let mut pending = vec![b'a', 0xff, b'b', 0xF0, 0x9F];
        let first = decode_utf8_streaming(&mut pending);
        assert_eq!(first, "a\u{FFFD}b");
        assert_eq!(pending, vec![0xF0, 0x9F]);

        pending.extend_from_slice(&[0x9A, 0x80, b'!']);
        let second = decode_utf8_streaming(&mut pending);
        assert_eq!(second, "🚀!");
        assert!(pending.is_empty());
    }

    #[test]
    fn atomic_write_replaces_target_cleanly() {
        let dir = std::env::temp_dir().join(format!("tvx_rust_test_{}", std::process::id()));
        let target = dir.join("sample.bin");
        write_bytes_atomic(&target, b"hello-1").expect("first write succeeds");
        write_bytes_atomic(&target, b"hello-2").expect("overwrite succeeds");
        assert_eq!(std::fs::read(&target).unwrap(), b"hello-2");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn allowed_shell_rejects_arbitrary_binaries() {
        assert!(validate_allowed_shell(Some("/bin/evil".to_string())).is_err());
        assert!(validate_allowed_shell(Some("auto".to_string())).is_ok());
    }

    #[test]
    fn utf8_streaming_handles_four_single_byte_chunks() {
        let mut pending = Vec::new();
        for b in [0xF0u8, 0x9F, 0xA7] {
            pending.push(b);
            assert_eq!(decode_utf8_streaming(&mut pending), "");
        }
        pending.push(0xAA);
        assert_eq!(decode_utf8_streaming(&mut pending), "🧪");
        assert!(pending.is_empty());
    }

    #[test]
    fn base64_decode_rejects_non_base64_characters_and_bad_lengths() {
        assert!(base64_decode("A").is_err());
        assert!(base64_decode("AB!D").is_err());
        assert!(base64_decode("Zm9\n").is_err());
    }

    #[test]
    fn read_file_base64_bounded_rejects_directories_and_roundtrips_files() {
        let dir = std::env::temp_dir().join(format!("tvx_read_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        assert!(super::read_file_base64_bounded(dir.to_str().unwrap()).is_err());

        let file = dir.join("payload.bin");
        write_bytes_atomic(&file, b"terminvox-bin-test").unwrap();
        let b64 = super::read_file_base64_bounded(file.to_str().unwrap()).unwrap();
        assert_eq!(base64_decode(&b64).unwrap(), b"terminvox-bin-test");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn atomic_write_leaves_no_temp_files_behind() {
        let dir = std::env::temp_dir().join(format!("tvx_tmp_clean_{}", std::process::id()));
        let target = dir.join("cfg.json");
        write_bytes_atomic(&target, br#"{"ok":true}"#).unwrap();
        let count = std::fs::read_dir(&dir).unwrap().count();
        assert_eq!(count, 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn atomic_write_concurrent_has_unique_tempfiles() {
        let dir = std::env::temp_dir().join(format!("tvx_conc_test_{}", std::process::id()));
        let target = std::sync::Arc::new(dir.join("shared.bin"));
        let mut handles = Vec::new();
        for idx in 0..8u8 {
            let p = std::sync::Arc::clone(&target);
            handles.push(std::thread::spawn(move || {
                for iter in 0..10u8 {
                    let payload = vec![idx.wrapping_add(iter); 64];
                    write_bytes_atomic(&p, &payload).expect("concurrent atomic write must succeed");
                }
            }));
        }
        for h in handles {
            h.join().unwrap();
        }
        let files: Vec<_> = std::fs::read_dir(&dir).unwrap().collect();
        assert_eq!(files.len(), 1);
        assert_eq!(std::fs::read(target.as_ref()).unwrap().len(), 64);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_file_base64_bounded_rejects_oversized_file() {
        let dir = std::env::temp_dir().join(format!("tvx_oversize_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("too-big.bin");
        let oversized = vec![0x42u8; (super::MAX_LOCAL_TRANSFER_BYTES as usize) + 16];
        std::fs::write(&file, &oversized).unwrap();
        let err = super::read_file_base64_bounded(file.to_str().unwrap()).unwrap_err();
        assert!(err.contains("велик"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn list_local_fs_sync_sorts_directories_before_files() {
        let dir = std::env::temp_dir().join(format!("tvx_list_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("ZedDir")).unwrap();
        std::fs::create_dir_all(dir.join("alphaDir")).unwrap();
        std::fs::write(dir.join("beta.txt"), b"b").unwrap();
        std::fs::write(dir.join("Alpha.txt"), b"a").unwrap();

        #[cfg(unix)]
        let sym_created = std::os::unix::fs::symlink(dir.join("alphaDir"), dir.join("linkDir")).is_ok();
        #[cfg(windows)]
        let sym_created = std::os::windows::fs::symlink_dir(dir.join("alphaDir"), dir.join("linkDir")).is_ok();

        let listed = super::list_local_fs_sync(Some(dir.to_string_lossy().to_string())).unwrap();
        let names: Vec<(&str, bool)> = listed.entries.iter().map(|e| (e.name.as_str(), e.is_directory)).collect();

        if sym_created {
            assert_eq!(
                names,
                vec![
                    ("alphaDir", true),
                    ("linkDir", true),
                    ("ZedDir", true),
                    ("Alpha.txt", false),
                    ("beta.txt", false),
                ]
            );
            assert!(listed.entries.iter().find(|e| e.name == "linkDir").unwrap().is_symlink);
            assert!(listed.entries.iter().find(|e| e.name == "linkDir").unwrap().symlink_target.is_some());
        } else {
            assert_eq!(
                names,
                vec![
                    ("alphaDir", true),
                    ("ZedDir", true),
                    ("Alpha.txt", false),
                    ("beta.txt", false),
                ]
            );
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_local_file_base64_sync_enforces_size_cap_and_writes_atomically() {
        let dir = std::env::temp_dir().join(format!("tvx_write_cap_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("written.txt");

        let written_len = super::write_local_file_base64_sync(target.to_str().unwrap(), "dGVybWludm94").unwrap();
        assert_eq!(written_len, 9);
        assert_eq!(std::fs::read(&target).unwrap(), b"terminvox");

        let oversized_b64 = "A".repeat(super::MAX_LOCAL_BASE64_INPUT_BYTES + 4);
        let err = super::write_local_file_base64_sync(target.to_str().unwrap(), &oversized_b64).unwrap_err();
        assert!(err.contains("превышает"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_local_ssh_config_bounded_enforces_regular_file_and_size_cap() {
        let dir = std::env::temp_dir().join(format!("tvx_sshcfg_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        assert!(super::read_local_ssh_config_bounded(&dir).is_err());

        let cfg = dir.join("config");
        std::fs::write(&cfg, "Host prod\n  HostName 10.0.0.1\n").unwrap();
        let text = super::read_local_ssh_config_bounded(&cfg).unwrap();
        assert!(text.contains("Host prod"));

        let big_cfg = dir.join("big_config");
        let big_data = vec![b'#'; (super::MAX_SSH_CONFIG_BYTES as usize) + 32];
        std::fs::write(&big_cfg, &big_data).unwrap();
        let big_err = super::read_local_ssh_config_bounded(&big_cfg).unwrap_err();
        assert!(big_err.contains("лимит"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn validate_session_id_and_gateway_url_and_long_atomic_filename() {
        assert!(super::validate_session_id("").is_err());
        assert!(super::validate_session_id("sess\nbad").is_err());
        assert!(super::validate_session_id(&"a".repeat(129)).is_err());
        assert!(super::validate_session_id("sess_abc-123").is_ok());

        assert_eq!(
            super::resolve_gateway_url_value(None),
            "http://127.0.0.1:47821"
        );
        assert_eq!(
            super::resolve_gateway_url_value(Some("  https://vox.example.com  ")),
            "https://vox.example.com"
        );

        let dir = std::env::temp_dir().join(format!("tvx_longname_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // Reject writing over an existing directory
        assert!(write_bytes_atomic(&dir, b"nope").is_err());

        // Long filename >220 bytes must not overflow tmp_name (prefix truncated to 48 chars)
        let long_name = format!("{}.txt", "x".repeat(215));
        let long_target = dir.join(long_name);
        write_bytes_atomic(&long_target, b"long-ok").unwrap();
        assert_eq!(std::fs::read(&long_target).unwrap(), b"long-ok");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_fs_entry_serializes_symlink_target_conditionally() {
        let link = super::LocalFsEntry {
            name: "current".to_string(),
            path: "/srv/current".to_string(),
            is_directory: true,
            is_symlink: true,
            symlink_target: Some("/srv/releases/v2".to_string()),
            size: 0,
            mode: 0o120777,
            mode_octal: "0777".to_string(),
            uid: 0,
            gid: 0,
            mtime_ms: 0,
        };
        let link_json = serde_json::to_string(&link).unwrap();
        assert!(link_json.contains("\"symlinkTarget\":\"/srv/releases/v2\""));

        let regular = super::LocalFsEntry {
            symlink_target: None,
            ..link
        };
        let regular_json = serde_json::to_string(&regular).unwrap();
        assert!(!regular_json.contains("symlinkTarget"));
    }
}
