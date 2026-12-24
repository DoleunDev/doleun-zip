use std::path::Path;

use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
use winreg::RegKey;

use crate::error::{AppError, ErrorCode};

struct ArchiveAssociationSpec {
    ext: &'static str,
    prog_id: &'static str,
    description: &'static str,
}

/// `src-tauri/tauri.conf.json`의 파일 연결 정의와 같은 순서와 ProgID를 쓴다.
const ARCHIVE_ASSOCIATIONS: &[ArchiveAssociationSpec] = &[
    ArchiveAssociationSpec {
        ext: "zip",
        prog_id: "DoleunZip.zip",
        description: "ZIP 압축 파일",
    },
    ArchiveAssociationSpec {
        ext: "7z",
        prog_id: "DoleunZip.7z",
        description: "7Z 압축 파일",
    },
    ArchiveAssociationSpec {
        ext: "rar",
        prog_id: "DoleunZip.rar",
        description: "RAR 압축 파일",
    },
    ArchiveAssociationSpec {
        ext: "tar",
        prog_id: "DoleunZip.tar",
        description: "TAR 압축 파일",
    },
    ArchiveAssociationSpec {
        ext: "gz",
        prog_id: "DoleunZip.gz",
        description: "GZ 압축 파일",
    },
    ArchiveAssociationSpec {
        ext: "z01",
        prog_id: "DoleunZip.z01",
        description: "분할 ZIP 조각",
    },
    ArchiveAssociationSpec {
        ext: "001",
        prog_id: "DoleunZip.001",
        description: "분할 압축 조각",
    },
];

const CREATE_ZIP_VERB: &str = "AllFilesystemObjects\\shell\\DoleunZipCreateZip";
const EXTRACT_HERE_VERB: &str = "DoleunZipExtractHere";
const EXTRACT_TO_NAME_FOLDER_VERB: &str = "DoleunZipExtractToNameFolder";
const EXTRACT_EACH_VERB: &str = "DoleunZipExtractEach";

fn integration_error() -> AppError {
    AppError {
        code: ErrorCode::IoError,
        message: "파일 연결 설정을 변경하지 못했습니다.".to_string(),
    }
}

fn registry_result<T>(result: std::io::Result<T>) -> Result<T, AppError> {
    result.map_err(|_| integration_error())
}

fn user_classes_root() -> Result<RegKey, AppError> {
    RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey("Software\\Classes")
        .map(|(key, _)| key)
        .map_err(|_| integration_error())
}

fn write_context_verb(
    classes: &RegKey,
    path: &str,
    label: &str,
    model: &str,
    icon: &str,
    command: &str,
) -> Result<(), AppError> {
    let (verb, _) = registry_result(classes.create_subkey(path))?;
    registry_result(verb.set_value("", &label))?;
    registry_result(verb.set_value("MultiSelectModel", &model))?;
    registry_result(verb.set_value("Icon", &icon))?;
    let (command_key, _) = registry_result(verb.create_subkey("command"))?;
    registry_result(command_key.set_value("", &command))?;
    Ok(())
}

fn delete_key_if_present(classes: &RegKey, path: &str) {
    let _ = classes.delete_subkey_all(path);
}

fn delete_empty_key(classes: &RegKey, path: &str) {
    let _ = classes.delete_subkey(path);
}

pub fn register_context_menus_at(classes: &RegKey, exe_path: &str) -> Result<(), AppError> {
    let icon = format!("\"{exe_path}\",0");
    write_context_verb(
        classes,
        CREATE_ZIP_VERB,
        "ZIP으로 압축하기",
        "Player",
        &icon,
        &format!("\"{exe_path}\" --create-zip \"%1\""),
    )?;

    for spec in ARCHIVE_ASSOCIATIONS {
        let shell = format!("SystemFileAssociations\\.{}\\shell", spec.ext);
        write_context_verb(
            classes,
            &format!("{shell}\\{EXTRACT_HERE_VERB}"),
            "여기에 풀기",
            "Single",
            &icon,
            &format!("\"{exe_path}\" --extract-here \"%1\""),
        )?;
        write_context_verb(
            classes,
            &format!("{shell}\\{EXTRACT_TO_NAME_FOLDER_VERB}"),
            "파일명 폴더에 풀기",
            "Single",
            &icon,
            &format!("\"{exe_path}\" --extract-to-name-folder \"%1\""),
        )?;
        write_context_verb(
            classes,
            &format!("{shell}\\{EXTRACT_EACH_VERB}"),
            "각자 파일명 폴더에 풀기",
            "Player",
            &icon,
            &format!("\"{exe_path}\" --extract-each \"%1\""),
        )?;
    }
    Ok(())
}

pub fn unregister_context_menus_at(classes: &RegKey) -> Result<(), AppError> {
    delete_key_if_present(classes, CREATE_ZIP_VERB);
    delete_empty_key(classes, "AllFilesystemObjects\\shell");
    for spec in ARCHIVE_ASSOCIATIONS {
        let shell = format!("SystemFileAssociations\\.{}\\shell", spec.ext);
        delete_key_if_present(classes, &format!("{shell}\\{EXTRACT_HERE_VERB}"));
        delete_key_if_present(classes, &format!("{shell}\\{EXTRACT_TO_NAME_FOLDER_VERB}"));
        delete_key_if_present(classes, &format!("{shell}\\{EXTRACT_EACH_VERB}"));
        delete_empty_key(classes, &shell);
        delete_empty_key(classes, &format!("SystemFileAssociations\\.{}", spec.ext));
    }
    delete_empty_key(classes, "SystemFileAssociations");
    delete_empty_key(classes, "AllFilesystemObjects");
    Ok(())
}

pub fn register_file_associations_at(classes: &RegKey, exe_path: &str) -> Result<(), AppError> {
    let icon = format!("\"{exe_path}\",0");
    let command = format!("\"{exe_path}\" \"%1\"");

    for spec in ARCHIVE_ASSOCIATIONS {
        let (extension_key, _) = registry_result(classes.create_subkey(format!(".{}", spec.ext)))?;
        let current: String = extension_key.get_value("").unwrap_or_default();
        let backup_name = format!("{}_backup", spec.prog_id);
        if current != spec.prog_id {
            registry_result(extension_key.set_value(&backup_name, &current))?;
        }
        registry_result(extension_key.set_value("", &spec.prog_id))?;

        let (prog_id_key, _) = registry_result(classes.create_subkey(spec.prog_id))?;
        registry_result(prog_id_key.set_value("", &spec.description))?;
        let (icon_key, _) = registry_result(prog_id_key.create_subkey("DefaultIcon"))?;
        registry_result(icon_key.set_value("", &icon))?;
        let (shell_key, _) = registry_result(prog_id_key.create_subkey("shell"))?;
        registry_result(shell_key.set_value("", &"open"))?;
        let (open_key, _) = registry_result(shell_key.create_subkey("open"))?;
        registry_result(open_key.set_value("", &"Doleun_Zip으로 열기"))?;
        let (command_key, _) = registry_result(open_key.create_subkey("command"))?;
        registry_result(command_key.set_value("", &command))?;
    }
    Ok(())
}

pub fn unregister_file_associations_at(classes: &RegKey) -> Result<(), AppError> {
    for spec in ARCHIVE_ASSOCIATIONS {
        if let Ok(extension_key) =
            classes.open_subkey_with_flags(format!(".{}", spec.ext), KEY_READ | KEY_WRITE)
        {
            let current: String = extension_key.get_value("").unwrap_or_default();
            if current == spec.prog_id {
                let backup_name = format!("{}_backup", spec.prog_id);
                let backup: String = extension_key.get_value(&backup_name).unwrap_or_default();
                let _ = extension_key.set_value("", &backup);
            }
        }
        delete_key_if_present(classes, spec.prog_id);
    }
    Ok(())
}

pub fn file_associations_enabled_at(classes: &RegKey) -> bool {
    // 설치·설정 변경은 모든 형식을 함께 바꾸므로, 하나라도 우리 ProgID를 가리키면 켜짐으로 본다.
    ARCHIVE_ASSOCIATIONS.iter().any(|spec| {
        classes
            .open_subkey(format!(".{}", spec.ext))
            .ok()
            .and_then(|key| key.get_value::<String, _>("").ok())
            .map(|value| value == spec.prog_id)
            .unwrap_or(false)
    })
}

pub fn register_context_menus(exe_path: &Path) -> Result<(), AppError> {
    let classes = user_classes_root()?;
    register_context_menus_at(&classes, &exe_path.to_string_lossy())
}

pub fn unregister_context_menus() -> Result<(), AppError> {
    let classes = user_classes_root()?;
    unregister_context_menus_at(&classes)
}

pub fn file_associations_enabled() -> bool {
    user_classes_root()
        .map(|classes| file_associations_enabled_at(&classes))
        .unwrap_or(false)
}

pub fn set_file_associations(enabled: bool, exe_path: &Path) -> Result<(), AppError> {
    let classes = user_classes_root()?;
    if enabled {
        register_file_associations_at(&classes, &exe_path.to_string_lossy())?;
    } else {
        unregister_file_associations_at(&classes)?;
    }
    notify_shell_associations_changed();
    Ok(())
}

pub fn apply_file_association_setting(enabled: bool) -> Result<(), AppError> {
    let exe_path = std::env::current_exe().map_err(|_| integration_error())?;
    set_file_associations(enabled, &exe_path)
}

#[cfg(target_os = "windows")]
fn notify_shell_associations_changed() {
    const SHCNE_ASSOCCHANGED: i32 = 0x0800_0000;
    const SHCNF_IDLIST: u32 = 0;

    #[link(name = "shell32")]
    extern "system" {
        fn SHChangeNotify(
            event_id: i32,
            flags: u32,
            item1: *const std::ffi::c_void,
            item2: *const std::ffi::c_void,
        );
    }

    unsafe {
        SHChangeNotify(
            SHCNE_ASSOCCHANGED,
            SHCNF_IDLIST,
            std::ptr::null(),
            std::ptr::null(),
        );
    }
}

#[cfg(not(target_os = "windows"))]
fn notify_shell_associations_changed() {}
