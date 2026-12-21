use serde::Serialize;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use std::io::{Read, Write};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use std::path::{Path, PathBuf};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
static NEXT_TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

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
pub(crate) const MAX_LOCAL_TRANSFER_BYTES: u64 = 7 * 1024 * 1024;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
const MAX_LOCAL_FS_ENTRIES: usize = 5_000;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) const MAX_LOCAL_BASE64_INPUT_BYTES: usize =
    (MAX_LOCAL_TRANSFER_BYTES as usize).div_ceil(3) * 4 + 1024;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) const MAX_SSH_CONFIG_BYTES: u64 = 2 * 1024 * 1024;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) fn strip_windows_verbatim_prefix_str(raw: &str) -> String {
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
pub(crate) fn validate_local_fs_path(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 4096 || trimmed.contains('\0') {
        return Err("Некорректный локальный путь".to_string());
    }
    Ok(trimmed.to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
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
        let v2 = if chunk[2] == b'=' {
            0
        } else {
            decode_char(chunk[2])? as u32
        };
        let v3 = if chunk[3] == b'=' {
            0
        } else {
            decode_char(chunk[3])? as u32
        };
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
pub(crate) fn list_local_fs_sync(path: Option<String>) -> Result<LocalFsListResult, String> {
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
    let rd = std::fs::read_dir(&resolved)
        .map_err(|e| format!("Не удалось открыть локальную папку: {e}"))?;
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
pub(crate) async fn list_local_fs(path: Option<String>) -> Result<LocalFsListResult, String> {
    tauri::async_runtime::spawn_blocking(move || list_local_fs_sync(path))
        .await
        .map_err(|e| format!("FS task failed: {e}"))?
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[allow(unused_variables)]
#[tauri::command]
pub(crate) fn list_local_fs(path: Option<String>) -> Result<LocalFsListResult, String> {
    Err("Локальная ФС недоступна в мобильной песочнице ОС".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) fn read_file_base64_bounded(valid_path: &str) -> Result<String, String> {
    // Check path metadata before opening so special files (FIFOs/sockets/devices) never block on open()
    let pre_meta =
        std::fs::metadata(valid_path).map_err(|e| format!("Не удалось открыть файл: {e}"))?;
    if !pre_meta.is_file() {
        return Err("Указанный локальный путь не является обычным файлом".to_string());
    }
    let file =
        std::fs::File::open(valid_path).map_err(|e| format!("Не удалось открыть файл: {e}"))?;
    let meta = file
        .metadata()
        .map_err(|e| format!("Не удалось прочитать метаданные файла: {e}"))?;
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
pub(crate) async fn read_local_file_base64(path: String) -> Result<String, String> {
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
pub(crate) fn read_local_file_base64(path: String) -> Result<String, String> {
    Err("Локальная ФС недоступна в мобильной песочнице ОС".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) fn write_bytes_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if target.is_dir() {
        return Err("Нельзя перезаписать директорию файлом".to_string());
    }
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Не удалось создать папку: {e}"))?;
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
            Err(e)
                if attempt < 4
                    && (e.kind() == std::io::ErrorKind::PermissionDenied
                        || e.raw_os_error() == Some(32)) =>
            {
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
pub(crate) fn write_local_file_base64_sync(
    path: &str,
    content_base64: &str,
) -> Result<usize, String> {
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
pub(crate) async fn write_local_file_base64(
    path: String,
    content_base64: String,
) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        write_local_file_base64_sync(&path, &content_base64)
    })
    .await
    .map_err(|e| format!("FS write task failed: {e}"))?
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[allow(unused_variables)]
#[tauri::command]
pub(crate) fn write_local_file_base64(
    path: String,
    content_base64: String,
) -> Result<usize, String> {
    Err("Локальная ФС недоступна в мобильной песочнице ОС".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) fn mkdir_local_fs_sync(path: &str) -> Result<(), String> {
    let valid_path = validate_local_fs_path(path)?;
    std::fs::create_dir_all(Path::new(&valid_path))
        .map_err(|e| format!("Не удалось создать папку: {e}"))
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub(crate) async fn mkdir_local_fs(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || mkdir_local_fs_sync(&path))
        .await
        .map_err(|e| format!("FS mkdir task failed: {e}"))?
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[allow(unused_variables)]
#[tauri::command]
pub(crate) fn mkdir_local_fs(path: String) -> Result<(), String> {
    Err("Локальная ФС недоступна в мобильной песочнице ОС".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) fn read_local_ssh_config_bounded(path: &Path) -> Result<String, String> {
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
pub(crate) async fn read_local_ssh_config() -> Result<String, String> {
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
pub(crate) fn read_local_ssh_config() -> Result<String, String> {
    Err("Локальный ~/.ssh/config недоступен в мобильной песочнице".to_string())
}
