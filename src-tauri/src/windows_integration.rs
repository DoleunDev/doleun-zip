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

const CREATE_ZIP_VERB: &str = "Classes\\AllFilesystemObjects\\shell\\DoleunZipCreateZip";
pub const CREATE_ZIP_APPLIES_TO: &str = "NOT System.FileExtension:=.zip AND NOT System.FileExtension:=.7z AND NOT System.FileExtension:=.rar AND NOT System.FileExtension:=.tar AND NOT System.FileExtension:=.gz AND NOT System.FileExtension:=.z01 AND NOT System.FileExtension:=.001";
const EXTRACT_HERE_VERB: &str = "DoleunZipExtractHere";
const EXTRACT_TO_NAME_FOLDER_VERB: &str = "DoleunZipExtractToNameFolder";
const LEGACY_EXTRACT_EACH_VERB: &str = "DoleunZipExtractEach";
const APP_REGISTRY_KEY: &str = "Doleun_Zip";
const CAPABILITIES_KEY: &str = "Doleun_Zip\\Capabilities";
const REGISTERED_APPLICATION_NAME: &str = "Doleun_Zip";
const REGISTERED_CAPABILITIES_PATH: &str = "Software\\Doleun_Zip\\Capabilities";

fn integration_error() -> AppError {
    AppError {
        code: ErrorCode::IoError,
        message: "파일 연결 설정을 변경하지 못했습니다.".to_string(),
    }
}

fn registry_result<T>(result: std::io::Result<T>) -> Result<T, AppError> {
    result.map_err(|_| integration_error())
}

fn user_software_root() -> Result<RegKey, AppError> {
    RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey("Software")
        .map(|(key, _)| key)
        .map_err(|_| integration_error())
}

fn write_context_verb(
    software: &RegKey,
    path: &str,
    label: &str,
    model: &str,
    icon: &str,
    command: &str,
) -> Result<(), AppError> {
    let (verb, _) = registry_result(software.create_subkey(path))?;
    registry_result(verb.set_value("", &label))?;
    registry_result(verb.set_value("MultiSelectModel", &model))?;
    registry_result(verb.set_value("Icon", &icon))?;
    let (command_key, _) = registry_result(verb.create_subkey("command"))?;
    registry_result(command_key.set_value("", &command))?;
    Ok(())
}

fn delete_key_if_present(software: &RegKey, path: &str) {
    let _ = software.delete_subkey_all(path);
}

fn delete_empty_key(software: &RegKey, path: &str) {
    let _ = software.delete_subkey(path);
}

pub fn register_context_menus_at(software: &RegKey, exe_path: &str) -> Result<(), AppError> {
    let icon = format!("\"{exe_path}\",0");
    write_context_verb(
        software,
        CREATE_ZIP_VERB,
        "ZIP으로 압축하기",
        "Player",
        &icon,
        &format!("\"{exe_path}\" --create-zip \"%1\""),
    )?;
    if let Ok(create_key) = software.open_subkey_with_flags(CREATE_ZIP_VERB, KEY_READ | KEY_WRITE) {
        let _ = create_key.set_value("AppliesTo", &CREATE_ZIP_APPLIES_TO);
    }

    for spec in ARCHIVE_ASSOCIATIONS {
        let shell = format!("Classes\\SystemFileAssociations\\.{}\\shell", spec.ext);
        write_context_verb(
            software,
            &format!("{shell}\\{EXTRACT_HERE_VERB}"),
            "여기에 풀기",
            "Single",
            &icon,
            &format!("\"{exe_path}\" --extract-here \"%1\""),
        )?;
        write_context_verb(
            software,
            &format!("{shell}\\{EXTRACT_TO_NAME_FOLDER_VERB}"),
            "파일명 폴더에 풀기",
            "Player",
            &icon,
            &format!("\"{exe_path}\" --extract-each \"%1\""),
        )?;
    }
    Ok(())
}

pub fn unregister_context_menus_at(software: &RegKey) -> Result<(), AppError> {
    delete_key_if_present(software, CREATE_ZIP_VERB);
    delete_empty_key(software, "Classes\\AllFilesystemObjects\\shell");
    for spec in ARCHIVE_ASSOCIATIONS {
        let shell = format!("Classes\\SystemFileAssociations\\.{}\\shell", spec.ext);
        delete_key_if_present(software, &format!("{shell}\\{EXTRACT_HERE_VERB}"));
        delete_key_if_present(software, &format!("{shell}\\{EXTRACT_TO_NAME_FOLDER_VERB}"));
        delete_key_if_present(software, &format!("{shell}\\{LEGACY_EXTRACT_EACH_VERB}"));
        delete_empty_key(software, &shell);
        delete_empty_key(
            software,
            &format!("Classes\\SystemFileAssociations\\.{}", spec.ext),
        );
    }
    delete_empty_key(software, "Classes\\SystemFileAssociations");
    delete_empty_key(software, "Classes\\AllFilesystemObjects");
    Ok(())
}

pub fn register_file_associations_at(software: &RegKey, exe_path: &str) -> Result<(), AppError> {
    let icon = format!("\"{exe_path}\",0");
    let command = format!("\"{exe_path}\" \"%1\"");
    let (classes, _) = registry_result(software.create_subkey("Classes"))?;

    for spec in ARCHIVE_ASSOCIATIONS {
        let (extension_key, _) = registry_result(classes.create_subkey(format!(".{}", spec.ext)))?;
        let current: String = extension_key.get_value("").unwrap_or_default();
        let backup_name = format!("{}_backup", spec.prog_id);
        if current != spec.prog_id {
            registry_result(extension_key.set_value(&backup_name, &current))?;
        }
        registry_result(extension_key.set_value("", &spec.prog_id))?;
        let (open_with, _) = registry_result(extension_key.create_subkey("OpenWithProgids"))?;
        registry_result(open_with.set_value(spec.prog_id, &""))?;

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

    let (capabilities, _) = registry_result(software.create_subkey(CAPABILITIES_KEY))?;
    registry_result(capabilities.set_value("ApplicationName", &"Doleun_Zip"))?;
    registry_result(
        capabilities.set_value("ApplicationDescription", &"압축 풀기와 ZIP 압축, 만화 뷰어"),
    )?;
    registry_result(capabilities.set_value("ApplicationIcon", &icon))?;
    let (file_associations, _) = registry_result(capabilities.create_subkey("FileAssociations"))?;
    for spec in ARCHIVE_ASSOCIATIONS {
        registry_result(file_associations.set_value(format!(".{}", spec.ext), &spec.prog_id))?;
    }
    let (registered, _) = registry_result(software.create_subkey("RegisteredApplications"))?;
    registry_result(
        registered.set_value(REGISTERED_APPLICATION_NAME, &REGISTERED_CAPABILITIES_PATH),
    )?;
    Ok(())
}

pub fn unregister_file_associations_at(software: &RegKey) -> Result<(), AppError> {
    let classes = software.open_subkey_with_flags("Classes", KEY_READ | KEY_WRITE);
    for spec in ARCHIVE_ASSOCIATIONS {
        if let Ok(classes) = &classes {
            if let Ok(extension_key) =
                classes.open_subkey_with_flags(format!(".{}", spec.ext), KEY_READ | KEY_WRITE)
            {
                let current: String = extension_key.get_value("").unwrap_or_default();
                if current == spec.prog_id {
                    let backup_name = format!("{}_backup", spec.prog_id);
                    let backup: String = extension_key.get_value(&backup_name).unwrap_or_default();
                    let _ = extension_key.set_value("", &backup);
                }
                if let Ok(open_with) =
                    extension_key.open_subkey_with_flags("OpenWithProgids", KEY_READ | KEY_WRITE)
                {
                    let _ = open_with.delete_value(spec.prog_id);
                }
            }
            delete_key_if_present(classes, spec.prog_id);
        }
    }
    delete_key_if_present(software, APP_REGISTRY_KEY);
    if let Ok(registered) =
        software.open_subkey_with_flags("RegisteredApplications", KEY_READ | KEY_WRITE)
    {
        let _ = registered.delete_value(REGISTERED_APPLICATION_NAME);
    }
    Ok(())
}

pub fn file_associations_enabled_at(software: &RegKey) -> bool {
    // 설치·설정 변경은 모든 형식을 함께 바꾸므로, 하나라도 우리 ProgID를 가리키면 켜짐으로 본다.
    ARCHIVE_ASSOCIATIONS.iter().any(|spec| {
        software
            .open_subkey(format!("Classes\\.{}", spec.ext))
            .ok()
            .and_then(|key| key.get_value::<String, _>("").ok())
            .map(|value| value == spec.prog_id)
            .unwrap_or(false)
    })
}

fn read_non_empty_value(key: &RegKey, name: &str) -> Option<String> {
    key.get_value::<String, _>(name)
        .ok()
        .filter(|value| !value.is_empty())
}

fn user_choice_prog_id(software: &RegKey, ext: &str) -> Option<String> {
    let base = format!("Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.{ext}");
    for (path, value_names) in [
        (
            format!("{base}\\UserChoiceLatest\\ProgId"),
            &["ProgId", ""][..],
        ),
        (format!("{base}\\UserChoiceLatest"), &["ProgId"][..]),
        (format!("{base}\\UserChoice"), &["ProgId"][..]),
    ] {
        if let Ok(key) = software.open_subkey(path) {
            for name in value_names {
                if let Some(prog_id) = read_non_empty_value(&key, name) {
                    return Some(prog_id);
                }
            }
        }
    }
    None
}

fn effective_prog_id(software: &RegKey, ext: &str) -> Option<String> {
    user_choice_prog_id(software, ext).or_else(|| {
        software
            .open_subkey(format!("Classes\\.{ext}"))
            .ok()
            .and_then(|key| read_non_empty_value(&key, ""))
    })
}

pub fn first_missing_association_extension_at(software: &RegKey) -> Option<String> {
    ARCHIVE_ASSOCIATIONS
        .iter()
        .find(|spec| effective_prog_id(software, spec.ext).as_deref() != Some(spec.prog_id))
        .map(|spec| spec.ext.to_string())
}

pub fn first_missing_association_extension() -> Option<String> {
    user_software_root()
        .ok()
        .and_then(|software| first_missing_association_extension_at(&software))
}

pub fn register_context_menus(exe_path: &Path) -> Result<(), AppError> {
    let software = user_software_root()?;
    register_context_menus_at(&software, &exe_path.to_string_lossy())
}

pub fn unregister_context_menus() -> Result<(), AppError> {
    let software = user_software_root()?;
    unregister_context_menus_at(&software)
}

pub fn file_associations_enabled() -> bool {
    user_software_root()
        .map(|software| file_associations_enabled_at(&software))
        .unwrap_or(false)
}

pub fn set_file_associations(enabled: bool, exe_path: &Path) -> Result<(), AppError> {
    let software = user_software_root()?;
    if enabled {
        register_file_associations_at(&software, &exe_path.to_string_lossy())?;
    } else {
        unregister_file_associations_at(&software)?;
    }
    notify_shell_associations_changed();
    Ok(())
}

pub fn apply_file_association_setting(enabled: bool) -> Result<(), AppError> {
    let exe_path = std::env::current_exe().map_err(|_| integration_error())?;
    set_file_associations(enabled, &exe_path)
}

pub fn open_default_apps_settings() -> Result<(), AppError> {
    #[cfg(target_os = "windows")]
    {
        let uri: Vec<u16> = "ms-settings:defaultapps?registeredAppUser=Doleun_Zip"
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let operation: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
        let result = unsafe {
            shell32::ShellExecuteW(
                std::ptr::null_mut(),
                operation.as_ptr(),
                uri.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if result > 32 {
            Ok(())
        } else {
            Err(integration_error())
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err(integration_error())
    }
}

pub fn open_with_for_extension(extension: &str) -> Result<(), AppError> {
    let spec = ARCHIVE_ASSOCIATIONS
        .iter()
        .find(|spec| spec.ext.eq_ignore_ascii_case(extension))
        .ok_or_else(integration_error)?;
    let path = std::env::temp_dir().join(format!("doleun-zip-association.{}", spec.ext));
    let contents: &[u8] = if spec.ext == "zip" {
        // 빈 ZIP 파일도 열 앱 선택 대화상자에서 선택 후 정상 처리되도록 최소 ZIP을 넣는다.
        &[
            0x50, 0x4b, 0x05, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        ]
    } else {
        &[]
    };
    std::fs::write(&path, contents).map_err(|_| integration_error())?;

    #[cfg(target_os = "windows")]
    {
        show_open_with_dialog(&path);
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err(integration_error())
    }
}

#[cfg(target_os = "windows")]
fn show_open_with_dialog(path: &Path) {
    use std::os::windows::ffi::OsStrExt;

    const CLSID_OPEN_WITH: Guid = Guid {
        data1: 0xe44e_9428,
        data2: 0xbdbc,
        data3: 0x4987,
        data4: [0xa0, 0x99, 0x40, 0xdc, 0x8f, 0xd2, 0x55, 0xe7],
    };
    const IID_OPEN_WITH_LAUNCHER: Guid = Guid {
        data1: 0x6a28_3fe2,
        data2: 0xecfa,
        data3: 0x4599,
        data4: [0x91, 0xc4, 0xe8, 0x09, 0x57, 0x13, 0x7b, 0x26],
    };
    // 1: 이미 연결된 앱이 있어도 선택 창을 띄운다. 4: 선택 후 파일을 실행하지 않는다.
    const OPEN_WITH_FLAGS: i32 = 1 | 4;

    #[repr(C)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    #[repr(C)]
    struct UnknownVtable {
        query_interface: unsafe extern "system" fn(
            *mut std::ffi::c_void,
            *const Guid,
            *mut *mut std::ffi::c_void,
        ) -> i32,
        add_ref: unsafe extern "system" fn(*mut std::ffi::c_void) -> u32,
        release: unsafe extern "system" fn(*mut std::ffi::c_void) -> u32,
    }

    #[repr(C)]
    struct OpenWithLauncherVtable {
        base: UnknownVtable,
        launch: unsafe extern "system" fn(*mut std::ffi::c_void, isize, *const u16, i32) -> i32,
    }

    #[link(name = "ole32")]
    unsafe extern "system" {
        fn CoInitializeEx(reserved: *mut std::ffi::c_void, co_init: u32) -> i32;
        fn CoUninitialize();
        fn CoCreateInstance(
            clsid: *const Guid,
            outer: *mut std::ffi::c_void,
            context: u32,
            iid: *const Guid,
            instance: *mut *mut std::ffi::c_void,
        ) -> i32;
        fn CoAllowSetForegroundWindow(
            unknown: *mut std::ffi::c_void,
            reserved: *mut std::ffi::c_void,
        ) -> i32;
    }

    let wide_path: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    // 대화상자는 사용자가 닫을 때까지 기다리므로 백그라운드 스레드에서 띄운다.
    std::thread::spawn(move || unsafe {
        let init = CoInitializeEx(std::ptr::null_mut(), 0x2);
        let mut instance: *mut std::ffi::c_void = std::ptr::null_mut();
        let result = CoCreateInstance(
            &CLSID_OPEN_WITH,
            std::ptr::null_mut(),
            4, // CLSCTX_LOCAL_SERVER
            &IID_OPEN_WITH_LAUNCHER,
            &mut instance,
        );
        if result >= 0 && !instance.is_null() {
            let _ = CoAllowSetForegroundWindow(instance, std::ptr::null_mut());
            let object = instance as *mut *const OpenWithLauncherVtable;
            let vtable = *object;
            ((*vtable).launch)(instance, 0, wide_path.as_ptr(), OPEN_WITH_FLAGS);
            ((*vtable).base.release)(instance);
        }
        if init >= 0 {
            CoUninitialize();
        }
    });
}

#[cfg(target_os = "windows")]
mod shell32 {
    use std::ffi::c_void;

    #[link(name = "shell32")]
    unsafe extern "system" {
        pub fn SHChangeNotify(
            event_id: i32,
            flags: u32,
            item1: *const c_void,
            item2: *const c_void,
        );
        pub fn ShellExecuteW(
            hwnd: *mut c_void,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> isize;
    }
}

#[cfg(target_os = "windows")]
fn notify_shell_associations_changed() {
    const SHCNE_ASSOCCHANGED: i32 = 0x0800_0000;
    const SHCNF_IDLIST: u32 = 0;

    unsafe {
        shell32::SHChangeNotify(
            SHCNE_ASSOCCHANGED,
            SHCNF_IDLIST,
            std::ptr::null(),
            std::ptr::null(),
        );
    }
}

#[cfg(not(target_os = "windows"))]
fn notify_shell_associations_changed() {}
