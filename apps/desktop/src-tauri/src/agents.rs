//! Which maps the person lets agents change directly (ADR-0032, ADR-0033).
//!
//! The same list `mapora agents` keeps, read and written here, so the switch
//! in the Suggestions pane and the command line say the same thing. A list
//! in the person's profile, never in a map: a permission kept inside a
//! `.mapora` folder would arrive with any map someone sent.
//!
//! Three rules, as in `apps/cli/src/grants.ts`:
//!
//! - An entry names a folder AND the id of the map in it. The id is read
//!   here, from the map on disk, never taken from the page: the page names
//!   only a folder it opened.
//! - A list that cannot be understood allows nothing, and is not written
//!   over.
//! - Allowing takes a click in a dialog of Windows' own, which nothing drawn
//!   in the page can stand in for. Taking it back needs nobody's say.
//!
//! Where the list is: `%USERPROFILE%\.mapora\agents.json` - not AppData,
//! because the Store package's writes to AppData land in a folder of its own
//! that the command line never sees (ADR-0030). Found from the operating
//! system's record of the user, not from the environment.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::store::{root_of, Grants};

#[derive(Serialize, Deserialize, Clone)]
struct Grant {
    map: String,
    id: String,
    since: String,
}

#[derive(Serialize)]
struct List<'a> {
    version: u32,
    direct: &'a [Grant],
}

/// What the page is told about one map.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectStatus {
    /// Agents may change this map directly.
    allowed: bool,
    /// When the person allowed it.
    since: Option<String>,
    /// Why the list could not be read, when it could not. Nothing is allowed then.
    problem: Option<String>,
}

fn list_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let home = app.path().home_dir().map_err(|e| format!("no home folder: {}", e))?;
    Ok(if cfg!(windows) {
        home.join(".mapora").join("agents.json")
    } else {
        home.join(".config").join("mapora").join("agents.json")
    })
}

/// A folder as the file system names it, without Windows' `\\?\` - the
/// spelling Node's `realpathSync.native` gives the command line.
fn canonical(path: &Path) -> String {
    let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let text = resolved.to_string_lossy().to_string();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", rest)
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        text
    }
}

fn same_path(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.to_lowercase() == b.to_lowercase()
    } else {
        a == b
    }
}

/// The id of the map in `root`, as it is on disk.
fn map_id(root: &Path) -> Result<String, String> {
    let bytes = fs::read(root.join("document.json")).map_err(|e| format!("read document.json: {}", e))?;
    let doc: Value = serde_json::from_slice(&bytes).map_err(|_| "document.json is not JSON".to_string())?;
    doc.get("id")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "document.json names no map id".to_string())
}

/// The list, or nothing when there is no file yet. An error when there is one that is not a list.
fn read_list(file: &Path) -> Result<Vec<Grant>, String> {
    let text = match fs::read_to_string(file) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("{} could not be read: {}", file.display(), error)),
    };
    let raw: Value = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|_| format!("{} is not JSON", file.display()))?;
    let direct = match (raw.get("version").and_then(Value::as_f64), raw.get("direct")) {
        (Some(v), Some(Value::Array(direct))) if v == 1.0 => direct,
        _ => {
            return Err(format!(
                "{} is not a list of maps this version of Mapora understands",
                file.display()
            ))
        }
    };
    direct
        .iter()
        .map(|entry| {
            let field = |name: &str| entry.get(name).and_then(Value::as_str).map(str::to_string);
            match (field("map"), field("id"), field("since")) {
                (Some(map), Some(id), Some(since)) => Ok(Grant { map, id, since }),
                _ => Err(format!(
                    "{} has an entry that is not a map, its id and a date",
                    file.display()
                )),
            }
        })
        .collect()
}

/// Whole, then into place: a reader never sees half a list.
fn write_list(file: &Path, grants: &[Grant]) -> Result<(), String> {
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir {}: {}", parent.display(), e))?;
    }
    let text = serde_json::to_string_pretty(&List { version: 1, direct: grants })
        .map_err(|e| e.to_string())?;
    let partial = file.with_extension(format!("json.{}.tmp", std::process::id()));
    fs::write(&partial, format!("{}\n", text)).map_err(|e| format!("write {}: {}", partial.display(), e))?;
    fs::rename(&partial, file).map_err(|e| format!("rename {}: {}", file.display(), e))
}

fn status(grants: &Result<Vec<Grant>, String>, folder: &str, id: &str) -> DirectStatus {
    match grants {
        Ok(list) => {
            let grant = list.iter().find(|g| same_path(&g.map, folder) && g.id == id);
            DirectStatus {
                allowed: grant.is_some(),
                since: grant.map(|g| g.since.clone()),
                problem: None,
            }
        }
        Err(problem) => DirectStatus { allowed: false, since: None, problem: Some(problem.clone()) },
    }
}

/// Now, as JavaScript's `toISOString` writes it - `2026-12-19T09:30:00.000Z`.
fn now_iso() -> String {
    let elapsed = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let secs = elapsed.as_secs() as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Howard Hinnant's days-to-civil.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + if month <= 2 { 1 } else { 0 };
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        year,
        month,
        day,
        rem / 3600,
        rem % 3600 / 60,
        rem % 60,
        elapsed.subsec_millis()
    )
}

/// May agents change the map in `root` directly?
#[tauri::command]
pub async fn agents_direct(
    app: tauri::AppHandle,
    grants: tauri::State<'_, Grants>,
    root: String,
) -> Result<DirectStatus, String> {
    let root = root_of(&grants, &root)?;
    let folder = canonical(&root);
    let id = map_id(&root)?;
    Ok(status(&read_list(&list_file(&app)?), &folder, &id))
}

/// Let agents change the map in `root` directly - once the person says so,
/// in a dialog of Windows' own.
#[tauri::command]
pub async fn agents_allow_direct(
    app: tauri::AppHandle,
    window: tauri::Window,
    grants: tauri::State<'_, Grants>,
    root: String,
) -> Result<DirectStatus, String> {
    let root = root_of(&grants, &root)?;
    let folder = canonical(&root);
    let id = map_id(&root)?;
    let file = list_file(&app)?;
    // Not taken for "not allowed" and written over.
    let list = read_list(&file)?;
    let current = status(&Ok(list.clone()), &folder, &id);
    if current.allowed {
        return Ok(current);
    }
    let name = Path::new(&folder)
        .file_name()
        .map(|n| n.to_string_lossy().trim_end_matches(".mapora").to_string())
        .unwrap_or_else(|| folder.clone());
    let confirmed = app
        .dialog()
        .message(format!(
            "\u{201c}{}\u{201d}\n{}\n\n\
             Agents working on this map will change it straight away, with nothing \
             held for you to accept first. Each change still carries the agent's name, \
             the app tells you when changes arrive, and an agent can undo its own session.\n\n\
             It holds for this map in this folder on this PC, until you switch it off \
             in Suggestions.",
            name, folder
        ))
        .title("Let agents change this map directly?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Allow".into(), "Cancel".into()))
        .parent(&window)
        .blocking_show();
    if !confirmed {
        return Ok(current);
    }
    // Read again: the command line may have changed it while the dialog was up.
    let others: Vec<Grant> = read_list(&file)?
        .into_iter()
        .filter(|g| !same_path(&g.map, &folder))
        .collect();
    let mut next = others;
    next.push(Grant { map: folder.clone(), id: id.clone(), since: now_iso() });
    write_list(&file, &next)?;
    Ok(status(&Ok(next), &folder, &id))
}

/// Agents may only suggest changes to the map in `root`. Nobody's say is needed for no.
#[tauri::command]
pub async fn agents_suggest_only(
    app: tauri::AppHandle,
    grants: tauri::State<'_, Grants>,
    root: String,
) -> Result<DirectStatus, String> {
    let root = root_of(&grants, &root)?;
    let folder = canonical(&root);
    let id = map_id(&root)?;
    let file = list_file(&app)?;
    let list = read_list(&file)?;
    let others: Vec<Grant> = list.iter().filter(|g| !same_path(&g.map, &folder)).cloned().collect();
    if others.len() != list.len() {
        write_list(&file, &others)?;
    }
    Ok(status(&Ok(others), &folder, &id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_the_command_line_writes_and_refuses_anything_else() {
        let dir = std::env::temp_dir().join(format!("mapora-agents-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("agents.json");
        assert!(read_list(&file).unwrap().is_empty());
        fs::write(&file, "\u{feff}{\n  \"version\": 1,\n  \"direct\": [{\"map\": \"D:\\\\A.mapora\", \"id\": \"doc_1\", \"since\": \"x\"}]\n}\n").unwrap();
        let list = read_list(&file).unwrap();
        assert_eq!(list.len(), 1);
        assert!(status(&Ok(list.clone()), "D:\\A.mapora", "doc_1").allowed);
        assert!(!status(&Ok(list.clone()), "D:\\A.mapora", "doc_2").allowed);
        assert!(!status(&Ok(list), "D:\\B.mapora", "doc_1").allowed);
        for bad in ["not json", "{\"version\":2,\"direct\":[]}", "{\"version\":1,\"direct\":[{\"map\":1}]}", "[]"] {
            fs::write(&file, bad).unwrap();
            let read = read_list(&file);
            assert!(read.is_err(), "{}", bad);
            assert!(!status(&read, "D:\\A.mapora", "doc_1").allowed);
        }
        write_list(&file, &[Grant { map: "D:\\A.mapora".into(), id: "doc_1".into(), since: now_iso() }]).unwrap();
        assert_eq!(read_list(&file).unwrap().len(), 1);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn writes_the_time_as_javascript_does() {
        let now = now_iso();
        assert_eq!(now.len(), 24);
        assert!(now.ends_with('Z') && now.as_bytes()[10] == b'T');
        assert!(now.starts_with("20"));
    }

    #[test]
    fn spells_a_folder_without_the_verbatim_prefix() {
        let here = std::env::current_dir().unwrap();
        assert!(!canonical(&here).starts_with(r"\\?\"));
        if cfg!(windows) {
            assert!(same_path("D:\\Kuća i šupa.mapora", "d:\\KUĆA I ŠUPA.mapora"));
        }
    }
}
