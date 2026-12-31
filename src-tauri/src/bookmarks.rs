//! Mac App Store sandbox: a picked file or folder is readable only until quit.
//! A security-scoped bookmark lets it reopen after relaunch without picking it
//! again: opened datasets (recents) and agent folders. Outside the sandbox
//! this is a no-op.
use objc2::runtime::Bool;
use objc2_foundation::{
    NSData, NSFileManager, NSSearchPathDirectory, NSSearchPathDomainMask, NSString,
    NSURLBookmarkCreationOptions, NSURLBookmarkResolutionOptions, NSURL,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAX_BOOKMARKS: usize = 32;
/// Opened datasets, so recents reopen.
pub const RECENTS: &str = "bookmarks.json";
/// Folders granted to agents; kept apart so recents never evict them.
pub const AGENT_FOLDERS: &str = "agent-folders.json";
/// Folders picked so a lone file's neighbours (its JSON sidecars) are readable.
pub const FOLDERS: &str = "folders.json";

/// Paths whose access this run already started. Each start is held until quit,
/// and unbalanced repeats leak sandbox extensions until none can be added.
static STARTED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// Serializes the stores' load, update and write: reads run concurrently (an
/// AFNI .HEAD and .BRIK pair), and an unlocked update loses one bookmark.
static STORE_UPDATE: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize)]
struct Bookmark {
    path: String,
    data: String,
}

pub(crate) fn sandboxed() -> bool {
    std::env::var_os("APP_SANDBOX_CONTAINER_ID").is_some()
}

fn store(name: &str) -> PathBuf {
    crate::volumetric_server::data_root().join(name)
}

fn load(name: &str) -> Vec<Bookmark> {
    std::fs::read(store(name))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// Most recent first, one per path, capped.
fn upsert(mut bookmarks: Vec<Bookmark>, path: String, data: String) -> Vec<Bookmark> {
    bookmarks.retain(|b| b.path != path);
    bookmarks.insert(0, Bookmark { path, data });
    bookmarks.truncate(MAX_BOOKMARKS);
    bookmarks
}

fn file_url(path: &Path) -> objc2::rc::Retained<NSURL> {
    NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()))
}

/// Regains sandbox access to `path` from its bookmark, if it has one. Access
/// is held until quit: datasets are read lazily for as long as they're open.
pub fn reopen(name: &str, path: &Path) {
    use base64::Engine;
    if !sandboxed() {
        return;
    }
    let key = path.to_string_lossy();
    let mut started = STARTED
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if started.contains(key.as_ref()) {
        return;
    }
    let Some(bookmark) = load(name).into_iter().find(|b| b.path == key) else {
        return;
    };
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&bookmark.data) else {
        return;
    };
    let mut stale = Bool::NO;
    // SAFETY: `stale` outlives the call.
    let resolved = unsafe {
        NSURL::URLByResolvingBookmarkData_options_relativeToURL_bookmarkDataIsStale_error(
            &NSData::with_bytes(&bytes),
            NSURLBookmarkResolutionOptions::WithSecurityScope,
            None,
            &mut stale,
        )
    };
    let Ok(url) = resolved else { return };
    // SAFETY: a plain message send on a valid URL.
    if !unsafe { url.startAccessingSecurityScopedResource() } {
        return;
    }
    started.insert(key.into_owned());
    drop(started);
    if stale.as_bool() {
        remember(name, path);
    }
}

/// The folder to ask for when `path` is a file the sandbox grants alone, so
/// the files beside it (BIDS sidecars) are hidden. Regains an earlier grant first.
pub fn folder_to_grant(path: &Path) -> Option<PathBuf> {
    if !sandboxed() || !path.is_file() {
        return None;
    }
    let folder = path.parent()?;
    reopen(FOLDERS, folder);
    std::fs::read_dir(folder)
        .is_err()
        .then(|| folder.to_path_buf())
}

/// A new folder on `dest`'s disk to build its replacement in, which the sandbox
/// lets us rename over a picked file. The caller removes it.
pub fn replacement_dir(dest: &Path) -> Option<PathBuf> {
    NSFileManager::defaultManager()
        .URLForDirectory_inDomain_appropriateForURL_create_error(
            NSSearchPathDirectory::ItemReplacementDirectory,
            NSSearchPathDomainMask::UserDomainMask,
            Some(&file_url(dest)),
            true,
        )
        .ok()?
        .path()
        .map(|path| PathBuf::from(path.to_string()))
}

/// Bookmarks `path` after it opened, while the sandbox still grants it.
pub fn remember(name: &str, path: &Path) {
    use base64::Engine;
    if !sandboxed() {
        return;
    }
    let Ok(data) = file_url(path)
        .bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
            NSURLBookmarkCreationOptions::WithSecurityScope,
            None,
            None,
        )
    else {
        return;
    };
    let data = base64::engine::general_purpose::STANDARD.encode(data.to_vec());
    let _update = STORE_UPDATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let bookmarks = upsert(load(name), path.to_string_lossy().into_owned(), data);
    if let Ok(json) = serde_json::to_vec(&bookmarks) {
        let _ = std::fs::write(store(name), json);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upsert_moves_to_front_and_caps() {
        let mut bookmarks = Vec::new();
        for i in 0..MAX_BOOKMARKS + 2 {
            bookmarks = upsert(bookmarks, format!("/p{i}"), String::new());
        }
        bookmarks = upsert(bookmarks, "/p5".into(), "new".into());
        assert_eq!(bookmarks.len(), MAX_BOOKMARKS);
        assert_eq!(
            (bookmarks[0].path.as_str(), bookmarks[0].data.as_str()),
            ("/p5", "new")
        );
        assert_eq!(bookmarks.iter().filter(|b| b.path == "/p5").count(), 1);
    }
}
