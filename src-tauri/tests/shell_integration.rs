use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

use doleun_zip_lib::launch::{parse_launch_args, LaunchAction, LaunchRequest};
use doleun_zip_lib::windows_integration::{
    file_associations_enabled_at, first_missing_association_extension_at,
    register_context_menus_at, register_file_associations_at, unregister_context_menus_at,
    unregister_file_associations_at, CREATE_ZIP_APPLIES_TO,
};
use winreg::enums::HKEY_CURRENT_USER;
use winreg::RegKey;

static TEST_COUNTER: AtomicUsize = AtomicUsize::new(0);

struct TestRoot {
    parent_path: String,
    key: RegKey,
}

impl TestRoot {
    fn new(name: &str) -> Self {
        let index = TEST_COUNTER.fetch_add(1, Ordering::SeqCst);
        let parent_path = format!(
            "Software\\DoleunZipTests\\{}_{}_{}",
            std::process::id(),
            name,
            index
        );
        let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
            .create_subkey(&parent_path)
            .unwrap();
        Self { parent_path, key }
    }
}

impl Drop for TestRoot {
    fn drop(&mut self) {
        let _ = RegKey::predef(HKEY_CURRENT_USER).delete_subkey_all(&self.parent_path);
    }
}

fn request(action: LaunchAction, paths: &[&str]) -> LaunchRequest {
    LaunchRequest {
        action,
        paths: paths.iter().map(|path| path.to_string()).collect(),
    }
}

#[test]
fn returns_none_when_only_the_executable_is_present() {
    assert_eq!(parse_launch_args(&["Doleun_Zip.exe".to_string()]), None);
}

#[test]
fn parses_archive_paths_as_an_open_request() {
    let args = vec![
        r"C:\Program Files\Doleun_Zip\Doleun_Zip.exe".to_string(),
        r"C:\Users\tester\Downloads\만화 1.zip".to_string(),
    ];
    assert_eq!(
        parse_launch_args(&args),
        Some(request(
            LaunchAction::Open,
            &[r"C:\Users\tester\Downloads\만화 1.zip"]
        ))
    );
}

#[test]
fn parses_extract_here_argument() {
    let args = vec![
        "Doleun_Zip.exe".to_string(),
        "--extract-here".to_string(),
        r"C:\Users\tester\Downloads\만화.zip".to_string(),
    ];
    assert_eq!(
        parse_launch_args(&args),
        Some(request(
            LaunchAction::ExtractHere,
            &[r"C:\Users\tester\Downloads\만화.zip"]
        ))
    );
}

#[test]
fn parses_extract_to_name_folder_argument_for_single_or_multiple_files() {
    let args = vec![
        "Doleun_Zip.exe".to_string(),
        "--extract-to-name-folder".to_string(),
        r"C:\Users\tester\Downloads\만화.zip".to_string(),
    ];
    assert_eq!(
        parse_launch_args(&args),
        Some(request(
            LaunchAction::ExtractEach,
            &[r"C:\Users\tester\Downloads\만화.zip"]
        ))
    );
}

#[test]
fn parses_multiple_extract_each_paths() {
    let args = vec![
        "Doleun_Zip.exe".to_string(),
        "--extract-each".to_string(),
        r"C:\Users\tester\Downloads\첫.zip".to_string(),
        r"C:\Users\tester\Downloads\둘.7z".to_string(),
    ];
    assert_eq!(
        parse_launch_args(&args),
        Some(request(
            LaunchAction::ExtractEach,
            &[
                r"C:\Users\tester\Downloads\첫.zip",
                r"C:\Users\tester\Downloads\둘.7z"
            ]
        ))
    );
}

#[test]
fn parses_create_zip_paths() {
    let args = vec![
        "Doleun_Zip.exe".to_string(),
        "--create-zip".to_string(),
        r"C:\Users\tester\Downloads\folder".to_string(),
        r"C:\Users\tester\Downloads\note.txt".to_string(),
    ];
    assert_eq!(
        parse_launch_args(&args),
        Some(request(
            LaunchAction::CreateZip,
            &[
                r"C:\Users\tester\Downloads\folder",
                r"C:\Users\tester\Downloads\note.txt"
            ]
        ))
    );
}

#[test]
fn ignores_unknown_flags_without_arguments() {
    let args = vec!["Doleun_Zip.exe".to_string(), "--unknown-flag".to_string()];
    assert_eq!(parse_launch_args(&args), None);
}

const ARCHIVE_EXTS: [&str; 7] = ["zip", "7z", "rar", "tar", "gz", "z01", "001"];

#[test]
fn tauri_config_and_installer_hooks_stay_in_sync_with_registry_specs() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let config: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(root.join("tauri.conf.json")).unwrap()).unwrap();
    let associations = config["bundle"]["fileAssociations"].as_array().unwrap();
    let expected = [
        ("zip", "ZIP 압축 파일"),
        ("7z", "7Z 압축 파일"),
        ("rar", "RAR 압축 파일"),
        ("tar", "TAR 압축 파일"),
        ("gz", "GZ 압축 파일"),
        ("z01", "분할 ZIP 조각"),
        ("001", "분할 압축 조각"),
    ];
    assert_eq!(associations.len(), expected.len());
    for (association, (ext, description)) in associations.iter().zip(expected) {
        assert_eq!(association["ext"][0], ext);
        assert_eq!(association["name"], format!("DoleunZip.{ext}"));
        assert_eq!(association["description"], description);
    }

    let hooks = fs::read_to_string(root.join("windows/installer-hooks.nsh")).unwrap();
    assert!(hooks.contains(CREATE_ZIP_APPLIES_TO));
    for label in [
        "여기에 풀기",
        "파일명 폴더에 풀기",
        "ZIP으로 압축하기",
        "Doleun_Zip으로 열기",
    ] {
        assert!(
            hooks.contains(label),
            "installer hooks missing label: {label}"
        );
    }
    assert!(!hooks.contains("각자 파일명 폴더에 풀기"));
    for ext in ARCHIVE_EXTS {
        assert!(hooks.contains(&format!("DoleunZipInstallArchiveMenus \"{ext}\"")));
        assert!(hooks.contains(&format!("DoleunZipRemoveArchiveMenus \"{ext}\"")));
        assert!(hooks.contains(&format!("DoleunZipStashAssociationBackup \"{ext}\"")));
        assert!(hooks.contains(&format!("DoleunZipRestoreAssociationBackup \"{ext}\"")));
        assert!(hooks.contains(&format!("DoleunZipSetAssociationLabel \"{ext}\"")));
        assert!(hooks.contains(&format!("DoleunZipCleanupAssociation \"{ext}\"")));
        assert!(hooks.contains(&format!("DoleunZipCapabilityAssociation \"{ext}\"")));
    }
    assert!(hooks.contains("OpenWithProgids"));
    assert!(hooks.contains("RegisteredApplications"));
}

#[test]
fn registers_all_explorer_context_menus_and_cleans_them_up() {
    let root = TestRoot::new("menus");
    let exe = r"C:\Apps\Doleun_Zip\Doleun_Zip.exe";

    register_context_menus_at(&root.key, exe).unwrap();

    for ext in ARCHIVE_EXTS {
        let shell = root
            .key
            .open_subkey(format!("Classes\\SystemFileAssociations\\.{ext}\\shell"))
            .unwrap();

        let here = shell.open_subkey("DoleunZipExtractHere").unwrap();
        assert_eq!(here.get_value::<String, _>("").unwrap(), "여기에 풀기");
        assert_eq!(
            here.get_value::<String, _>("MultiSelectModel").unwrap(),
            "Single"
        );
        assert_eq!(
            here.open_subkey("command")
                .unwrap()
                .get_value::<String, _>("")
                .unwrap(),
            format!("\"{exe}\" --extract-here \"%1\"")
        );

        let folder = shell.open_subkey("DoleunZipExtractToNameFolder").unwrap();
        assert_eq!(
            folder.get_value::<String, _>("").unwrap(),
            "파일명 폴더에 풀기"
        );
        assert_eq!(
            folder.get_value::<String, _>("MultiSelectModel").unwrap(),
            "Player"
        );
        assert_eq!(
            folder
                .open_subkey("command")
                .unwrap()
                .get_value::<String, _>("")
                .unwrap(),
            format!("\"{exe}\" --extract-each \"%1\"")
        );
        assert!(shell.open_subkey("DoleunZipExtractEach").is_err());
    }

    let create = root
        .key
        .open_subkey("Classes\\AllFilesystemObjects\\shell\\DoleunZipCreateZip")
        .unwrap();
    assert_eq!(
        create.get_value::<String, _>("").unwrap(),
        "ZIP으로 압축하기"
    );
    assert_eq!(
        create.get_value::<String, _>("MultiSelectModel").unwrap(),
        "Player"
    );
    assert_eq!(
        create.get_value::<String, _>("AppliesTo").unwrap(),
        CREATE_ZIP_APPLIES_TO
    );
    assert_eq!(
        create.get_value::<String, _>("Icon").unwrap(),
        format!("\"{exe}\",0")
    );
    assert_eq!(
        create
            .open_subkey("command")
            .unwrap()
            .get_value::<String, _>("")
            .unwrap(),
        format!("\"{exe}\" --create-zip \"%1\"")
    );

    unregister_context_menus_at(&root.key).unwrap();
    for ext in ARCHIVE_EXTS {
        assert!(root
            .key
            .open_subkey(format!("Classes\\SystemFileAssociations\\.{ext}\\shell"))
            .is_err());
    }
    assert!(root
        .key
        .open_subkey("Classes\\AllFilesystemObjects\\shell\\DoleunZipCreateZip")
        .is_err());
}

#[test]
fn registers_file_associations_and_restores_the_previous_default_on_unregister() {
    let root = TestRoot::new("associations");
    let exe = r"C:\Apps\Doleun_Zip\Doleun_Zip.exe";
    let (classes, _) = root.key.create_subkey("Classes").unwrap();
    let (zip_ext, _) = classes.create_subkey(".zip").unwrap();
    zip_ext.set_value("", &"OtherArchiver.zip").unwrap();

    register_file_associations_at(&root.key, exe).unwrap();
    assert!(file_associations_enabled_at(&root.key));

    let zip_ext = classes.open_subkey(".zip").unwrap();
    assert_eq!(zip_ext.get_value::<String, _>("").unwrap(), "DoleunZip.zip");
    assert_eq!(
        zip_ext
            .get_value::<String, _>("DoleunZip.zip_backup")
            .unwrap(),
        "OtherArchiver.zip"
    );
    assert_eq!(
        zip_ext
            .open_subkey("OpenWithProgids")
            .unwrap()
            .get_value::<String, _>("DoleunZip.zip")
            .unwrap(),
        ""
    );

    let prog_id = classes.open_subkey("DoleunZip.zip").unwrap();
    assert_eq!(prog_id.get_value::<String, _>("").unwrap(), "ZIP 압축 파일");
    assert_eq!(
        prog_id
            .open_subkey("DefaultIcon")
            .unwrap()
            .get_value::<String, _>("")
            .unwrap(),
        format!("\"{exe}\",0")
    );
    let command = prog_id
        .open_subkey("shell\\open\\command")
        .unwrap()
        .get_value::<String, _>("")
        .unwrap();
    assert_eq!(command, format!("\"{exe}\" \"%1\""));

    let seven_ext = classes.open_subkey(".7z").unwrap();
    assert_eq!(
        seven_ext.get_value::<String, _>("").unwrap(),
        "DoleunZip.7z"
    );
    assert!(classes.open_subkey("DoleunZip.7z").is_ok());

    let capabilities = root.key.open_subkey("Doleun_Zip\\Capabilities").unwrap();
    assert_eq!(
        capabilities
            .get_value::<String, _>("ApplicationName")
            .unwrap(),
        "Doleun_Zip"
    );
    assert_eq!(
        capabilities
            .open_subkey("FileAssociations")
            .unwrap()
            .get_value::<String, _>(".zip")
            .unwrap(),
        "DoleunZip.zip"
    );
    assert_eq!(
        root.key
            .open_subkey("RegisteredApplications")
            .unwrap()
            .get_value::<String, _>("Doleun_Zip")
            .unwrap(),
        "Software\\Doleun_Zip\\Capabilities"
    );
    assert_eq!(first_missing_association_extension_at(&root.key), None);

    let (user_choice, _) = root
        .key
        .create_subkey("Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.zip\\UserChoice")
        .unwrap();
    user_choice.set_value("ProgId", &"Bandizip.zip").unwrap();
    assert_eq!(
        first_missing_association_extension_at(&root.key),
        Some("zip".to_string())
    );
    user_choice.set_value("ProgId", &"DoleunZip.zip").unwrap();
    assert_eq!(first_missing_association_extension_at(&root.key), None);

    // 이미 우리 앱으로 연결된 상태에서 다시 등록해도 원래 백업은 유지한다.
    register_file_associations_at(&root.key, exe).unwrap();
    assert_eq!(
        classes
            .open_subkey(".zip")
            .unwrap()
            .get_value::<String, _>("DoleunZip.zip_backup")
            .unwrap(),
        "OtherArchiver.zip"
    );

    unregister_file_associations_at(&root.key).unwrap();
    assert!(!file_associations_enabled_at(&root.key));
    assert_eq!(
        classes
            .open_subkey(".zip")
            .unwrap()
            .get_value::<String, _>("")
            .unwrap(),
        "OtherArchiver.zip"
    );
    assert!(classes.open_subkey("DoleunZip.zip").is_err());
    assert!(classes.open_subkey("DoleunZip.7z").is_err());
    let open_with_removed = classes
        .open_subkey(".zip\\OpenWithProgids")
        .map(|key| key.get_value::<String, _>("DoleunZip.zip").is_err())
        .unwrap_or(true);
    assert!(open_with_removed);
    assert!(root.key.open_subkey("Doleun_Zip\\Capabilities").is_err());
    assert!(root
        .key
        .open_subkey("RegisteredApplications")
        .and_then(|key| key.get_value::<String, _>("Doleun_Zip"))
        .is_err());
}
