use std::fs;
use std::path::PathBuf;
use std::thread;
use std::time::Duration;

use doleun_zip_lib::reading::{
    load_reading_position, reading_positions_file, save_reading_position, ReadingPosition,
};

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "doleun_zip_reading_{}_{}",
        name,
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn saves_and_loads_reading_position_per_archive() {
    let dir = temp_dir("roundtrip");
    let store = reading_positions_file(&dir);
    let first = dir.join("first.zip");
    let second = dir.join("second.zip");
    fs::write(&first, b"first archive").unwrap();
    fs::write(&second, b"second archive").unwrap();

    assert_eq!(load_reading_position(&store, &first), None);

    let first_position = ReadingPosition {
        entry_path: "pages/002.png".to_string(),
        page: 2,
    };
    let second_position = ReadingPosition {
        entry_path: "001.png".to_string(),
        page: 1,
    };
    save_reading_position(&store, &first, &first_position).unwrap();
    save_reading_position(&store, &second, &second_position).unwrap();

    assert_eq!(load_reading_position(&store, &first), Some(first_position));
    assert_eq!(
        load_reading_position(&store, &second),
        Some(second_position)
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn ignores_reading_position_when_archive_size_changes() {
    let dir = temp_dir("size");
    let store = reading_positions_file(&dir);
    let archive = dir.join("book.zip");
    fs::write(&archive, b"small").unwrap();
    save_reading_position(
        &store,
        &archive,
        &ReadingPosition {
            entry_path: "1.png".to_string(),
            page: 1,
        },
    )
    .unwrap();
    assert!(load_reading_position(&store, &archive).is_some());

    fs::write(&archive, b"much larger archive").unwrap();
    assert_eq!(load_reading_position(&store, &archive), None);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn ignores_reading_position_when_archive_modification_time_changes() {
    let dir = temp_dir("mtime");
    let store = reading_positions_file(&dir);
    let archive = dir.join("book.zip");
    fs::write(&archive, b"same").unwrap();
    save_reading_position(
        &store,
        &archive,
        &ReadingPosition {
            entry_path: "1.png".to_string(),
            page: 1,
        },
    )
    .unwrap();
    assert!(load_reading_position(&store, &archive).is_some());

    thread::sleep(Duration::from_millis(40));
    fs::write(&archive, b"diff").unwrap();
    assert_eq!(load_reading_position(&store, &archive), None);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn handles_missing_or_corrupt_reading_position_file() {
    let dir = temp_dir("corrupt");
    let store = reading_positions_file(&dir);
    let archive = dir.join("book.zip");
    fs::write(&archive, b"archive").unwrap();

    assert_eq!(load_reading_position(&store, &archive), None);
    fs::write(&store, b"not json").unwrap();
    assert_eq!(load_reading_position(&store, &archive), None);

    save_reading_position(
        &store,
        &archive,
        &ReadingPosition {
            entry_path: "pages/1.png".to_string(),
            page: 3,
        },
    )
    .unwrap();
    let value: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&store).unwrap()).unwrap();
    let key = archive.to_string_lossy().to_lowercase();
    assert_eq!(value[&key]["entryPath"], "pages/1.png");
    assert_eq!(value[&key]["page"], 3);

    let _ = fs::remove_dir_all(&dir);
}
