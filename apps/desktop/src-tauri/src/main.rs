#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! The Mapora desktop shell.
//!
//! Thin on purpose. Everything about documents - the model, the operations, the
//! CRDT, layout, rendering, the container format - is TypeScript, shared with
//! the CLI and the tests. This crate does only what a browser cannot: native
//! dialogs, file associations, and durable writes with `fsync`.
//!
//! AGPL-3.0-only, like the rest of the app layer. See
//! docs/06-licensing.md.

mod agents;
mod store;

use std::path::PathBuf;
use std::sync::Mutex;

use store::{container_for, opened_from, Grants, Opened};
use tauri_plugin_dialog::DialogExt;

/// The file the app was launched with, if any. Taken once, by the frontend.
#[derive(Default)]
struct Startup(Mutex<Option<PathBuf>>);

/// What Windows handed us when a `.mmap` was double-clicked.
#[tauri::command]
fn startup_file(
    grants: tauri::State<'_, Grants>,
    startup: tauri::State<'_, Startup>,
) -> Result<Option<Opened>, String> {
    let taken = startup
        .0
        .lock()
        .map_err(|_| "startup state is poisoned".to_string())?
        .take();
    match taken {
        None => Ok(None),
        Some(path) => opened_from(&path, &grants).map(Some),
    }
}

#[tauri::command]
fn pick_map(
    app: tauri::AppHandle,
    grants: tauri::State<'_, Grants>,
) -> Result<Option<Opened>, String> {
    let picked = app
        .dialog()
        .file()
        .set_title("Open a MindManager map")
        .add_filter("MindManager map", &["mmap"])
        .blocking_pick_file();

    match picked {
        None => Ok(None),
        Some(file) => {
            let path = file.into_path().map_err(|e| e.to_string())?;
            opened_from(&path, &grants).map(Some)
        }
    }
}

/// Open an existing `.mapora`.
///
/// A folder picker rather than a file picker, because the container IS a
/// directory - Q2 settled that, and ADR-0003 explains why: a directory diffs,
/// merges and syncs with ordinary tools, where a zip does none of those.
#[tauri::command]
fn pick_container(
    app: tauri::AppHandle,
    grants: tauri::State<'_, Grants>,
) -> Result<Option<Opened>, String> {
    let picked = app
        .dialog()
        .file()
        .set_title("Open a Mapora map folder")
        .blocking_pick_folder();

    match picked {
        None => Ok(None),
        Some(folder) => {
            let path = folder.into_path().map_err(|e| e.to_string())?;
            opened_from(&path, &grants).map(Some)
        }
    }
}

/// Choose a map to link a topic to. Only its path comes back: nothing is
/// opened or granted, because linking to a map is not opening it.
#[tauri::command]
fn pick_link_target(app: tauri::AppHandle, folder: bool) -> Result<Option<String>, String> {
    let dialog = app.dialog().file().set_title("Link to a map");
    let picked = if folder {
        dialog.blocking_pick_folder()
    } else {
        dialog.add_filter("MindManager map", &["mmap"]).blocking_pick_file()
    };
    match picked {
        None => Ok(None),
        Some(path) => Ok(Some(path.into_path().map_err(|e| e.to_string())?.to_string_lossy().to_string())),
    }
}

/// Choose where to save, and grant exactly that container.
#[tauri::command]
fn pick_save_target(
    app: tauri::AppHandle,
    grants: tauri::State<'_, Grants>,
    suggested: String,
) -> Result<Option<String>, String> {
    let picked = app
        .dialog()
        .file()
        .set_title("Save map as")
        .set_file_name(&suggested)
        .blocking_save_file();

    let Some(chosen) = picked else {
        return Ok(None);
    };
    let chosen = chosen.into_path().map_err(|e| e.to_string())?;

    // Whatever the user typed, the result is a `<name>.mapora` directory.
    let target = PathBuf::from(container_for(chosen.to_string_lossy().to_string()));
    std::fs::create_dir_all(&target).map_err(|e| format!("mkdir {}: {}", target.display(), e))?;
    grants.grant(&target);
    Ok(Some(target.to_string_lossy().to_string()))
}

fn main() {
    // argv[1] is the file when Windows opens a `.mmap` with this app. Checked
    // for existence here so a stray flag cannot become a path later on.
    let launched_with = std::env::args_os()
        .nth(1)
        .map(PathBuf::from)
        .filter(|path| path.exists());

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Grants::default())
        .manage(Startup(Mutex::new(launched_with)))
        .invoke_handler(tauri::generate_handler![
            startup_file,
            pick_map,
            pick_container,
            pick_save_target,
            pick_link_target,
            store::container_for,
            store::follow_link,
            store::reopen_map,
            store::store_read,
            store::store_write,
            store::store_rename,
            store::store_remove,
            store::store_list,
            store::store_sync_dir,
            agents::agents_direct,
            agents::agents_allow_direct,
            agents::agents_suggest_only,
        ])
        .run(tauri::generate_context!())
        .expect("Mapora failed to start");
}
