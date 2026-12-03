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
use std::time::UNIX_EPOCH;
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
#[serde(rename_all = "camelCase")]
pub struct LocalFsEntry {
    pub name: String,
    pub path: String,
    pub is_directory: bool,
    pub is_symlink: bool,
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
const MAX_LOCAL_BASE64_INPUT_BYTES: usize = ((MAX_LOCAL_TRANSFER_BYTES as usize + 2) / 3) * 4 + 1024;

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
fn validate_local_fs_path(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 4096 || trimmed.contains('\0') {
        return Err("Некорректный локальный путь".to_string());
    }
    Ok(trimmed)
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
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
    if cleaned.len() % 4 != 0 {
        return Err("Invalid base64 length".to_string());
    }
    let total_chunks = cleaned.len() / 4;
    let mut out = Vec::with_capacity(total_chunks * 3);
    for (idx, chunk) in cleaned.chunks_exact(4).enumerate() {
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
#[tauri::command]
fn list_local_fs(path: Option<String>) -> Result<LocalFsListResult, String> {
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
        let sym_meta = std::fs::symlink_metadata(&full_path);
        let is_symlink = sym_meta.as_ref().map(|m| m.file_type().is_symlink()).unwrap_or(false);
        let meta = match std::fs::metadata(&full_path).or(sym_meta) {
            Ok(m) => m,
            Err(_) => continue,
        };
        let is_directory = meta.is_dir();
        let size = if is_directory { 0 } else { meta.len() };
        #[cfg(unix)]
        let mode = {
            use std::os::unix::fs::PermissionsExt;
            meta.permissions().mode()
        };
        #[cfg(not(unix))]
        let mode: u32 = if is_directory { 0o040755 } else { 0o100644 };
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
            size,
            mode,
            mode_octal,
            uid: 0,
            gid: 0,
            mtime_ms,
        });
    }

    entries.sort_by(|a, b| {
        b.is_directory
            .cmp(&a.is_directory)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(LocalFsListResult {
        path: strip_windows_verbatim_prefix(&resolved),
        entries,
    })
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[allow(unused_variables)]
#[tauri::command]
fn list_local_fs(path: Option<String>) -> Result<LocalFsListResult, String> {
    Err("Локальная ФС недоступна в мобильной песочнице ОС".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn read_local_file_base64(path: String) -> Result<String, String> {
    let valid_path = validate_local_fs_path(&path)?;
    let meta = std::fs::metadata(valid_path).map_err(|e| format!("Не удалось прочитать файл: {e}"))?;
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
    let file = std::fs::File::open(valid_path).map_err(|e| format!("Не удалось открыть файл: {e}"))?;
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

#[cfg(any(target_os = "android", target_os = "ios"))]
#[allow(unused_variables)]
#[tauri::command]
fn read_local_file_base64(path: String) -> Result<String, String> {
    Err("Локальная ФС недоступна в мобильной песочнице ОС".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn write_local_file_base64(path: String, content_base64: String) -> Result<usize, String> {
    let valid_path = validate_local_fs_path(&path)?;
    if content_base64.len() > MAX_LOCAL_BASE64_INPUT_BYTES {
        return Err(format!(
            "Переданный файл превышает допустимый размер ({MAX_LOCAL_TRANSFER_BYTES} байт)"
        ));
    }
    let bytes = base64_decode(&content_base64)?;
    if bytes.len() > MAX_LOCAL_TRANSFER_BYTES as usize {
        return Err(format!(
            "Декодированный файл превышает допустимый размер ({MAX_LOCAL_TRANSFER_BYTES} байт)"
        ));
    }
    std::fs::write(valid_path, &bytes).map_err(|e| format!("Не удалось сохранить локальный файл: {e}"))?;
    Ok(bytes.len())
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

#[cfg(all(test, not(any(target_os = "android", target_os = "ios"))))]
mod tests {
    use super::{base64_decode, base64_encode, strip_windows_verbatim_prefix_str, validate_local_fs_path};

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
}
