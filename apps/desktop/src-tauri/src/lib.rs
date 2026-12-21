mod local_fs;
mod platform;
mod pty;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::{Manager, RunEvent};

pub use local_fs::{LocalFsEntry, LocalFsListResult};
pub use platform::PlatformInfo;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use pty::NativePtyDataPayload;
pub use pty::NativePtyRegistry;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(NativePtyRegistry::default())
        .invoke_handler(tauri::generate_handler![
            platform::get_platform_info,
            platform::get_gateway_url,
            platform::check_local_ssh_config_path,
            local_fs::read_local_ssh_config,
            local_fs::list_local_fs,
            local_fs::read_local_file_base64,
            local_fs::write_local_file_base64,
            local_fs::mkdir_local_fs,
            pty::open_native_pty,
            pty::write_native_pty,
            pty::resize_native_pty,
            pty::close_native_pty
        ]);

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder
            .build(tauri::generate_context!())
            .expect("error while building Terminvox Tauri shell")
            .run(|app_handle, event| {
                if let RunEvent::Exit = event {
                    app_handle.state::<NativePtyRegistry>().kill_all();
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
    use crate::local_fs::{
        base64_decode, base64_encode, list_local_fs_sync, mkdir_local_fs_sync,
        read_file_base64_bounded, read_local_ssh_config_bounded,
        strip_windows_verbatim_prefix_str, validate_local_fs_path, write_bytes_atomic,
        write_local_file_base64_sync, LocalFsEntry, MAX_LOCAL_BASE64_INPUT_BYTES,
        MAX_LOCAL_TRANSFER_BYTES, MAX_SSH_CONFIG_BYTES,
    };
    use crate::platform::resolve_gateway_url_value;
    use crate::pty::{decode_utf8_streaming, validate_allowed_shell, validate_session_id};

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
        assert_eq!(
            strip_windows_verbatim_prefix_str(r"\\?\C:\Users\Admin"),
            r"C:\Users\Admin"
        );
        assert_eq!(
            strip_windows_verbatim_prefix_str(r"\\?\UNC\server\share"),
            r"\\server\share"
        );
        assert_eq!(
            strip_windows_verbatim_prefix_str("/home/deploy"),
            "/home/deploy"
        );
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
        assert!(read_file_base64_bounded(dir.to_str().unwrap()).is_err());

        let file = dir.join("payload.bin");
        write_bytes_atomic(&file, b"terminvox-bin-test").unwrap();
        let b64 = read_file_base64_bounded(file.to_str().unwrap()).unwrap();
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
                    write_bytes_atomic(&p, &payload)
                        .expect("concurrent atomic write must succeed");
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
        let oversized = vec![0x42u8; (MAX_LOCAL_TRANSFER_BYTES as usize) + 16];
        std::fs::write(&file, &oversized).unwrap();
        let err = read_file_base64_bounded(file.to_str().unwrap()).unwrap_err();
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
        let sym_created =
            std::os::unix::fs::symlink(dir.join("alphaDir"), dir.join("linkDir")).is_ok();
        #[cfg(windows)]
        let sym_created =
            std::os::windows::fs::symlink_dir(dir.join("alphaDir"), dir.join("linkDir")).is_ok();

        let listed = list_local_fs_sync(Some(dir.to_string_lossy().to_string())).unwrap();
        let names: Vec<(&str, bool)> = listed
            .entries
            .iter()
            .map(|e| (e.name.as_str(), e.is_directory))
            .collect();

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
            assert!(
                listed
                    .entries
                    .iter()
                    .find(|e| e.name == "linkDir")
                    .unwrap()
                    .is_symlink
            );
            assert!(
                listed
                    .entries
                    .iter()
                    .find(|e| e.name == "linkDir")
                    .unwrap()
                    .symlink_target
                    .is_some()
            );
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

        let written_len =
            write_local_file_base64_sync(target.to_str().unwrap(), "dGVybWludm94").unwrap();
        assert_eq!(written_len, 9);
        assert_eq!(std::fs::read(&target).unwrap(), b"terminvox");

        let oversized_b64 = "A".repeat(MAX_LOCAL_BASE64_INPUT_BYTES + 4);
        let err = write_local_file_base64_sync(target.to_str().unwrap(), &oversized_b64)
            .unwrap_err();
        assert!(err.contains("превышает"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_local_ssh_config_bounded_enforces_regular_file_and_size_cap() {
        let dir = std::env::temp_dir().join(format!("tvx_sshcfg_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        assert!(read_local_ssh_config_bounded(&dir).is_err());

        let cfg = dir.join("config");
        std::fs::write(&cfg, "Host prod\n  HostName 10.0.0.1\n").unwrap();
        let text = read_local_ssh_config_bounded(&cfg).unwrap();
        assert!(text.contains("Host prod"));

        let big_cfg = dir.join("big_config");
        let big_data = vec![b'#'; (MAX_SSH_CONFIG_BYTES as usize) + 32];
        std::fs::write(&big_cfg, &big_data).unwrap();
        let big_err = read_local_ssh_config_bounded(&big_cfg).unwrap_err();
        assert!(big_err.contains("лимит"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn validate_session_id_and_gateway_url_and_long_atomic_filename() {
        assert!(validate_session_id("").is_err());
        assert!(validate_session_id("sess\nbad").is_err());
        assert!(validate_session_id(&"a".repeat(129)).is_err());
        assert!(validate_session_id("sess_abc-123").is_ok());

        assert_eq!(
            resolve_gateway_url_value(None),
            "http://127.0.0.1:47821"
        );
        assert_eq!(
            resolve_gateway_url_value(Some("  https://vox.example.com  ")),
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
        let link = LocalFsEntry {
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

        let regular = LocalFsEntry {
            symlink_target: None,
            ..link
        };
        let regular_json = serde_json::to_string(&regular).unwrap();
        assert!(!regular_json.contains("symlinkTarget"));
    }

    #[test]
    fn mkdir_local_fs_sync_creates_nested_dirs_and_rejects_invalid_path() {
        assert!(mkdir_local_fs_sync("   ").is_err());
        assert!(mkdir_local_fs_sync("/tmp/bad\0dir").is_err());

        let base = std::env::temp_dir().join(format!("tvx_mkdir_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let nested = base.join("a").join("b").join("c");
        mkdir_local_fs_sync(nested.to_str().unwrap()).expect("nested mkdir must succeed");
        assert!(nested.is_dir());
        let _ = std::fs::remove_dir_all(&base);
    }
}
