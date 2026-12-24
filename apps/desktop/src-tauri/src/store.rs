//! The filesystem commands behind `@mapora/persist`'s `FileStore` port.
//!
//! Why these exist at all, rather than Tauri's `fs` plugin: the commit protocol
//! in `persist` is built on `fsync`. It stages, journals, then renames, and
//! every step is flushed - without that, a file's CONTENTS can survive a crash
//! while its NAME does not, which is the hybrid state the protocol exists to
//! prevent. The `fs` plugin offers no way to flush, so using it would mean
//! shipping a crash-safety story that gate 5 proves in tests and the real app
//! does not actually have.
//!
//! # Scope
//!
//! Every command takes a `root` and a path RELATIVE to it, and refuses any root
//! the user has not chosen through a native dialog (or handed us by opening a
//! file with the app). The frontend cannot name an absolute path, and `..` is
//! rejected outright rather than normalised away.
//!
//! That is deliberate and not merely tidy. M2 puts agents on the other side of
//! this boundary, and an agent that can ask the frontend to write anywhere is a
//! hole that would be very hard to close later. Deciding it now costs nothing;
//! see docs/05-agent-interface.md.

use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;

/// Directories the user has granted, each the root of one container.
#[derive(Default)]
pub struct Grants {
    roots: Mutex<HashSet<PathBuf>>,
}

impl Grants {
    pub fn grant(&self, path: &Path) {
        // Canonicalise at grant time, while the directory exists, so later
        // comparisons are against a real path rather than whatever spelling
        // the dialog happened to return.
        let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        if let Ok(mut roots) = self.roots.lock() {
            roots.insert(resolved);
        }
    }

    fn allows(&self, path: &Path) -> bool {
        let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        match self.roots.lock() {
            Ok(roots) => roots.contains(&resolved),
            Err(_) => false,
        }
    }
}

/// A granted root, as an absolute path.
pub(crate) fn root_of(grants: &Grants, root: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(root);
    if !grants.allows(&path) {
        return Err(format!(
            "{} has not been opened in this session - choose it with Open or Save first",
            root
        ));
    }
    Ok(path)
}

/// Join a container-relative path onto its root, refusing anything that leaves.
///
/// Lexical, not `canonicalize`: the path usually does not exist yet, which is
/// the normal case when writing. `..` is refused rather than resolved, because
/// resolving it invites the mistake where `a/../../b` is normalised into a path
/// outside the root and then happily written.
fn resolve(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let mut out = root.to_path_buf();
    for part in relative.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            return Err(format!("{} escapes the container", relative));
        }
        // A backslash or a colon would be a second separator, or a drive
        // letter, on Windows. Container paths use `/` and nothing else.
        if part.contains('\\') || part.contains(':') {
            return Err(format!("{} is not a container-relative path", relative));
        }
        out.push(part);
    }
    Ok(out)
}

fn not_found(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::NotFound
}

#[tauri::command]
pub fn store_read(
    grants: tauri::State<'_, Grants>,
    root: String,
    path: String,
) -> Result<Option<Vec<u8>>, String> {
    let target = resolve(&root_of(&grants, &root)?, &path)?;
    match fs::read(&target) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if not_found(&error) => Ok(None),
        Err(error) => Err(format!("read {}: {}", path, error)),
    }
}

#[tauri::command]
pub fn store_write(
    grants: tauri::State<'_, Grants>,
    root: String,
    path: String,
    bytes: Vec<u8>,
) -> Result<(), String> {
    let target = resolve(&root_of(&grants, &root)?, &path)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir {}: {}", path, e))?;
    }
    let mut file = fs::File::create(&target).map_err(|e| format!("create {}: {}", path, e))?;
    file.write_all(&bytes)
        .map_err(|e| format!("write {}: {}", path, e))?;
    // The whole reason this command exists instead of the fs plugin.
    file.sync_all().map_err(|e| format!("fsync {}: {}", path, e))?;
    Ok(())
}

#[tauri::command]
pub fn store_rename(
    grants: tauri::State<'_, Grants>,
    root: String,
    from: String,
    to: String,
) -> Result<(), String> {
    let base = root_of(&grants, &root)?;
    let source = resolve(&base, &from)?;
    let target = resolve(&base, &to)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir {}: {}", to, e))?;
    }
    fs::rename(&source, &target).map_err(|e| format!("rename {} -> {}: {}", from, to, e))
}

#[tauri::command]
pub fn store_remove(
    grants: tauri::State<'_, Grants>,
    root: String,
    path: String,
) -> Result<(), String> {
    let target = resolve(&root_of(&grants, &root)?, &path)?;
    let outcome = if target.is_dir() {
        fs::remove_dir_all(&target)
    } else {
        fs::remove_file(&target)
    };
    match outcome {
        Ok(()) => Ok(()),
        // The port's `remove` is "make sure this is gone", so an absent file is
        // success, matching NodeFileStore's `force: true`.
        Err(error) if not_found(&error) => Ok(()),
        Err(error) => Err(format!("remove {}: {}", path, error)),
    }
}

#[tauri::command]
pub fn store_list(
    grants: tauri::State<'_, Grants>,
    root: String,
    dir: String,
) -> Result<Vec<String>, String> {
    let target = resolve(&root_of(&grants, &root)?, &dir)?;
    let entries = match fs::read_dir(&target) {
        Ok(entries) => entries,
        Err(error) if not_found(&error) => return Ok(Vec::new()),
        Err(error) => return Err(format!("list {}: {}", dir, error)),
    };
    let mut names = Vec::new();
    for entry in entries.flatten() {
        if let Some(name) = entry.file_name().to_str() {
            names.push(name.to_string());
        }
    }
    Ok(names)
}

#[tauri::command]
pub fn store_sync_dir(
    grants: tauri::State<'_, Grants>,
    root: String,
    dir: String,
) -> Result<(), String> {
    let target = resolve(&root_of(&grants, &root)?, &dir)?;
    fs::create_dir_all(&target).map_err(|e| format!("mkdir {}: {}", dir, e))?;

    // Windows cannot flush a directory handle, and there is no equivalent call.
    // NodeFileStore documents exactly the same limitation, and gate 5 covers
    // OUR protocol rather than the operating system's durability guarantees.
    // See docs/08-quality-gates.md. A failure here is therefore not fatal.
    #[cfg(not(windows))]
    {
        if let Ok(handle) = fs::File::open(&target) {
            let _ = handle.sync_all();
        }
    }
    Ok(())
}

/// What the app opened: either a `.mmap` to import, or an existing container.
#[derive(Serialize)]
pub struct Opened {
    pub path: String,
    /// `"mmap"` or `"container"`.
    pub kind: String,
    /// The file's bytes, for `"mmap"` only. A container is read through the store.
    pub bytes: Option<Vec<u8>>,
}

pub fn opened_from(path: &Path, grants: &Grants) -> Result<Opened, String> {
    let display = path.to_string_lossy().to_string();
    let is_container = path.is_dir()
        || path
            .extension()
            .map(|e| e.eq_ignore_ascii_case("d"))
            .unwrap_or(false);

    if is_container {
        grants.grant(path);
        return Ok(Opened {
            path: display,
            kind: "container".to_string(),
            bytes: None,
        });
    }

    let bytes = fs::read(path).map_err(|e| format!("read {}: {}", display, e))?;
    // Opening a .mmap grants ONLY the container it will be saved into, not the
    // folder it came from. The frontend therefore cannot read its neighbours.
    let mut container = path.to_path_buf();
    container.set_extension("");
    let container = PathBuf::from(format!("{}.mapora", container.to_string_lossy()));
    fs::create_dir_all(&container).map_err(|e| format!("mkdir {}: {}", container.display(), e))?;
    grants.grant(&container);

    Ok(Opened {
        path: display,
        kind: "mmap".to_string(),
        bytes: Some(bytes),
    })
}

/// Where a `.mmap` at `path` gets saved: `<name>.mapora` beside it.
#[tauri::command]
pub fn container_for(path: String) -> String {
    let mut base = PathBuf::from(&path);
    base.set_extension("");
    format!("{}.mapora", base.to_string_lossy())
}

/// Where a map link leads: `base` - the folder the linking map is in - joined
/// with the link's path. The same rule as `linkKind` and `resolveMapLink` in
/// packages/core/src/links.ts: forward slashes, `..` allowed, no drive, no
/// root, no backslash, and the last name a `.mapora` folder or a `.mmap`.
///
/// Lexical, like `resolve`, because the frontend must not be able to name an
/// arbitrary path. Unlike `resolve`, `..` is allowed: maps that link to each
/// other sit in folders beside each other. What keeps that safe is the end of
/// the path, not its start - see `follow_link`.
pub fn link_target(base: &Path, href: &str) -> Result<PathBuf, String> {
    let lower = href.to_ascii_lowercase();
    if !(lower.ends_with(".mapora") || lower.ends_with(".mmap")) {
        return Err(format!("{} is not a link to a map", href));
    }
    let mut out = base.to_path_buf();
    for part in href.split('/') {
        if part.is_empty() {
            return Err(format!("{} is not a relative path", href));
        }
        if part == "." {
            continue;
        }
        if part == ".." {
            if !out.pop() {
                return Err(format!("{} climbs above the drive", href));
            }
            continue;
        }
        let bad = |c: char| (c as u32) < 0x20 || "\\:*?\"<>|".contains(c);
        if part.chars().any(bad) {
            return Err(format!("{} is not a relative path", href));
        }
        out.push(part);
    }
    Ok(out)
}

/// Whether `path` is a map this session opened: a granted container, or a
/// `.mmap` whose container beside it is granted.
fn opened_before(grants: &Grants, path: &Path) -> bool {
    grants.allows(path) || grants.allows(&PathBuf::from(container_for(path.to_string_lossy().to_string())))
}

/// Open the map a link leads to.
///
/// `from` is the map the link is in - its container, or the `.mmap` it was
/// imported from - and it must be one this session opened: a link starts
/// from a map the user chose, never from a path the frontend makes up. Where
/// it leads must be a MAP - a `.mapora` folder with a `meta.json`, or a
/// `.mmap` file - and is then granted as opening it through a dialog would
/// be, because a click on a link is the user choosing it. Nothing but a map
/// can be reached this way, so a link in a map someone sent cannot open, or
/// hand the frontend, anything else.
#[tauri::command]
pub fn follow_link(
    grants: tauri::State<'_, Grants>,
    from: String,
    href: String,
) -> Result<Opened, String> {
    let from = PathBuf::from(from);
    if !opened_before(&grants, &from) {
        return Err(format!("{} has not been opened in this session", from.display()));
    }
    let base = from
        .parent()
        .ok_or_else(|| format!("{} is in no folder", from.display()))?;
    let target = link_target(base, &href)?;
    let is_container = href.to_ascii_lowercase().ends_with(".mapora");
    let there = if is_container {
        target.join("meta.json").is_file()
    } else {
        target.is_file()
    };
    if !there {
        return Err(format!("there is no map at {}", target.display()));
    }
    opened_from(&target, &grants)
}

/// Open again a map this session opened before - Back, after a link.
#[tauri::command]
pub fn reopen_map(grants: tauri::State<'_, Grants>, path: String) -> Result<Opened, String> {
    let path = PathBuf::from(path);
    if !opened_before(&grants, &path) {
        return Err(format!("{} has not been opened in this session", path.display()));
    }
    opened_from(&path, &grants)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root() -> PathBuf {
        PathBuf::from(if cfg!(windows) { r"C:\maps\my.mapora" } else { "/maps/my.mapora" })
    }

    #[test]
    fn joins_container_relative_paths() {
        let base = root();
        assert_eq!(resolve(&base, "document.json").unwrap(), base.join("document.json"));
        assert_eq!(
            resolve(&base, "journal/commit-1.json").unwrap(),
            base.join("journal").join("commit-1.json"),
        );
        // The port uses "" for the container root itself.
        assert_eq!(resolve(&base, "").unwrap(), base);
    }

    #[test]
    fn skips_empty_and_dot_segments() {
        let base = root();
        assert_eq!(resolve(&base, "./crdt//state.loro").unwrap(), base.join("crdt").join("state.loro"));
    }

    #[test]
    fn refuses_to_climb_out() {
        let base = root();
        for escape in ["../secrets", "a/../../b", "..", "journal/../../../etc/passwd"] {
            assert!(
                resolve(&base, escape).is_err(),
                "{} should have been refused",
                escape
            );
        }
    }

    #[test]
    fn refuses_a_second_separator_or_a_drive() {
        let base = root();
        // On Windows these would be a path separator and a drive letter, so a
        // single component could otherwise carry a whole absolute path.
        assert!(resolve(&base, r"..\..\windows\system32").is_err());
        assert!(resolve(&base, "C:/windows/system32").is_err());
        assert!(resolve(&base, r"sub\file.json").is_err());
    }

    #[test]
    fn an_absolute_looking_path_stays_inside() {
        let base = root();
        // A leading slash produces an empty first segment, which is skipped -
        // so this lands inside the container rather than at the filesystem root.
        let resolved = resolve(&base, "/document.json").unwrap();
        assert_eq!(resolved, base.join("document.json"));
        assert!(resolved.starts_with(&base));
    }

    #[test]
    fn a_link_leads_beside_or_below_the_linking_map() {
        let base = PathBuf::from(if cfg!(windows) { r"C:\maps\home" } else { "/maps/home" });
        assert_eq!(link_target(&base, "Health.mapora").unwrap(), base.join("Health.mapora"));
        assert_eq!(
            link_target(&base, "../work/Plan.mmap").unwrap(),
            base.parent().unwrap().join("work").join("Plan.mmap"),
        );
        assert_eq!(link_target(&base, "./A/B.MAPORA").unwrap(), base.join("A").join("B.MAPORA"));
    }

    #[test]
    fn a_link_reaches_maps_and_nothing_else() {
        let base = PathBuf::from(if cfg!(windows) { r"C:\maps" } else { "/maps" });
        for href in [
            "notes.txt",
            "Plan.mapora/meta.json",
            "/etc/Plan.mmap",
            "C:/Windows/Plan.mmap",
            r"..\Plan.mmap",
            "a//Plan.mmap",
            "Pl*an.mmap",
            "file:///C:/Plan.mmap",
        ] {
            assert!(link_target(&base, href).is_err(), "{} should have been refused", href);
        }
    }

    #[test]
    fn a_root_is_refused_until_granted() {
        let grants = Grants::default();
        let dir = std::env::temp_dir().join("mapora-grant-test");
        std::fs::create_dir_all(&dir).unwrap();

        let as_string = dir.to_string_lossy().to_string();
        assert!(
            root_of(&grants, &as_string).is_err(),
            "an ungranted root must be refused"
        );

        grants.grant(&dir);
        assert!(root_of(&grants, &as_string).is_ok(), "a granted root must be allowed");

        // A sibling the user never chose stays refused.
        let sibling = std::env::temp_dir().join("mapora-grant-test-other");
        std::fs::create_dir_all(&sibling).unwrap();
        assert!(root_of(&grants, &sibling.to_string_lossy()).is_err());

        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&sibling);
    }
}
