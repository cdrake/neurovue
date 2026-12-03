//! Mac App Store sandbox: a picked file or folder is readable only until quit.
//! A security-scoped bookmark per opened dataset lets a recent reopen after
//! relaunch without picking it again. Outside the sandbox this is a no-op.
use objc2::runtime::Bool;
use objc2_foundation::{
    NSData, NSString, NSURLBookmarkCreationOptions, NSURLBookmarkResolutionOptions, NSURL,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const MAX_BOOKMARKS: usize = 32;

#[derive(Serialize, Deserialize)]
struct Bookmark {
    path: String,
    data: String,
}

fn sandboxed() -> bool {
    std::env::var_os("APP_SANDBOX_CONTAINER_ID").is_some()
}

fn store() -> PathBuf {
    crate::volumetric_server::data_root().join("bookmarks.json")
}

fn load() -> Vec<Bookmark> {
    std::fs::read(store())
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
pub fn reopen(path: &Path) {
    use base64::Engine;
    if !sandboxed() {
        return;
    }
    let key = path.to_string_lossy();
    let Some(bookmark) = load().into_iter().find(|b| b.path == key) else {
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
    if let Ok(url) = resolved {
        // SAFETY: a plain message send on a valid URL.
        unsafe { url.startAccessingSecurityScopedResource() };
    }
}

/// Bookmarks `path` after it opened, while the sandbox still grants it.
pub fn remember(path: &Path) {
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
    let bookmarks = upsert(load(), path.to_string_lossy().into_owned(), data);
    if let Ok(json) = serde_json::to_vec(&bookmarks) {
        let _ = std::fs::write(store(), json);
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
