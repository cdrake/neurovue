//! Paste on Linux. WebKitGTK hides a copied file's path from the page
//! (text/uri-list reads as "") and a copied image entirely, so the page asks
//! here for what the clipboard holds and opens the paths like a drop.

/// Paths of the files on the clipboard, or of a copied image saved to the
/// cache; empty when it holds neither (and always off Linux).
#[tauri::command]
pub(crate) async fn read_clipboard_files(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    #[cfg(target_os = "linux")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        // GTK's clipboard lives on the main thread.
        app.run_on_main_thread(move || {
            let _ = tx.send(read());
        })
        .map_err(|error| format!("read_clipboard_files: {error}"))?;
        rx.await
            .map_err(|error| format!("read_clipboard_files: {error}"))?
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
        Ok(Vec::new())
    }
}

#[cfg(target_os = "linux")]
fn read() -> Result<Vec<String>, String> {
    use gtk::{gdk, glib};
    let clipboard = gtk::Clipboard::get(&gdk::SELECTION_CLIPBOARD);
    let paths: Vec<String> = clipboard
        .wait_for_uris()
        .iter()
        .filter_map(|uri| glib::filename_from_uri(uri).ok())
        .map(|(path, _)| path.display().to_string())
        .collect();
    if !paths.is_empty() {
        return Ok(paths);
    }
    let Some(image) = clipboard.wait_for_image() else {
        return Ok(Vec::new());
    };
    let png = image
        .save_to_bufferv("png", &[])
        .map_err(|error| format!("read_clipboard_files: {error}"))?;
    let dir = crate::volumetric_server::cache_root().join("converted");
    std::fs::create_dir_all(&dir).map_err(|error| format!("read_clipboard_files: {error}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis());
    let path = dir.join(format!("{stamp}-image.png"));
    std::fs::write(&path, png).map_err(|error| format!("read_clipboard_files: {error}"))?;
    Ok(vec![path.display().to_string()])
}
