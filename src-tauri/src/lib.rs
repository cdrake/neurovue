// niimath (a native sidecar) and the integrated terminal (a PTY/shell) both
// spawn subprocesses, which iOS/Android forbid, so both modules are desktop-only.
mod background;
#[cfg(any(target_os = "macos", target_os = "ios"))]
mod bonjour;
#[cfg(target_os = "macos")]
mod bookmarks;
#[cfg(desktop)]
mod clipboard;
#[cfg(windows)]
mod ctrl_w;
mod dataset;
pub mod headless;
#[cfg(desktop)]
// Without `agents` (Mac App Store) the agent server never starts; the status
// and window commands stay for the UI and file drops.
#[cfg_attr(not(feature = "agents"), allow(dead_code))]
mod mcp;
#[cfg(all(desktop, feature = "agents"))]
mod mcp_server;
#[cfg(all(desktop, feature = "pipelines"))]
mod neuroflow;
#[cfg(all(desktop, feature = "pipelines"))]
mod neuroflow_core;
#[cfg(desktop)]
mod niimath;
mod opened;
mod receive;
mod send;
mod share;
#[cfg(all(desktop, feature = "terminal"))]
mod terminal;
#[cfg(any(target_os = "macos", target_os = "ios"))]
mod tls;
mod volumetric_server;

use dataset::*;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;
// The app menu bar is a desktop-only concept; iOS/Android have no `tauri::menu`.
#[cfg(desktop)]
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
#[cfg(desktop)]
use tauri::{Emitter, EventTarget};

// File, View and Help menu item ids. Each click is forwarded to the frontend
// as a `neurovue-menu` event whose payload is the id minus its `file-`,
// `view-` or `help-` prefix (see `src/hooks/useNativeMenu.ts`).
#[cfg(desktop)]
const MENU_EVENT: &str = "neurovue-menu";
#[cfg(desktop)]
const MENU_OPEN_FILE: &str = "file-open-file";
#[cfg(desktop)]
const MENU_OPEN_FOLDER: &str = "file-open-folder";
#[cfg(desktop)]
const MENU_OPEN_RECENT: &str = "file-open-recent";
// A recent entry's id carries its path, so the click needs no lookup.
#[cfg(desktop)]
const MENU_RECENT_PREFIX: &str = "file-recent:";
#[cfg(desktop)]
const MENU_CLEAR_RECENT: &str = "file-clear-recent";
#[cfg(desktop)]
const MENU_OPEN_MESH: &str = "file-open-mesh";
#[cfg(desktop)]
const MENU_OPEN_BUNDLE: &str = "file-open-bundle";
#[cfg(desktop)]
const MENU_OPEN_SAMPLE: &str = "file-open-sample";
#[cfg(desktop)]
const MENU_EXPORT_BUNDLE: &str = "file-export-bundle";
#[cfg(target_os = "macos")]
const MENU_SHARE: &str = "file-share";
// muda's predefined Close Window and Quit are unsupported on Linux.
#[cfg(target_os = "linux")]
const MENU_CLOSE_WINDOW: &str = "app-close-window";
#[cfg(target_os = "linux")]
const MENU_QUIT: &str = "app-quit";
#[cfg(desktop)]
const MENU_EXPRESS_VIEW: &str = "view-express-view";
#[cfg(all(desktop, feature = "pipelines"))]
const MENU_PIPELINES: &str = "view-pipelines";
#[cfg(desktop)]
const MENU_CLEAR_ALL: &str = "view-clear-all";
#[cfg(desktop)]
const MENU_CONTROLS: &str = "help-controls";
#[cfg(desktop)]
#[cfg(feature = "agents")]
const MENU_AGENT_SETUP: &str = "help-agent-setup";
#[cfg(desktop)]
const MENU_NOTICES: &str = "help-notices";
#[cfg(desktop)]
const MENU_PRIVACY: &str = "privacy-policy";
const PRIVACY_POLICY_URL: &str = "https://cdrake.github.io/neurovue/privacy";

/// App Review 5.1.1(i) wants the policy reachable in the app, not just the store.
#[tauri::command]
fn open_privacy_policy(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(PRIVACY_POLICY_URL, None::<&str>)
        .map_err(|error| error.to_string())
}

/// The label of the window NeuroVue opens at launch.
const MAIN_WINDOW: &str = "main";

pub(crate) struct NeuroVueState {
    /// Each window's dataset server, by window label: windows opened after
    /// launch show datasets of their own.
    servers: Mutex<HashMap<String, volumetric_server::ServerHandle>>,
    pub(crate) sample_path: Option<PathBuf>,
}

impl NeuroVueState {
    /// The dataset server for the window labelled `label`, started empty the
    /// first time a window other than the launch window asks.
    pub(crate) fn server(&self, label: &str) -> volumetric_server::ServerHandle {
        let mut servers = self
            .servers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let server = servers
            .entry(label.to_string())
            .or_insert_with(volumetric_server::spawn_empty);
        #[cfg(target_os = "ios")]
        if let Some(revived) = volumetric_server::revive(server) {
            *server = revived;
        }
        server.clone()
    }

    /// Stops the server of a window that has closed.
    fn close(&self, label: &str) {
        let removed = self
            .servers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(label);
        if let Some(server) = removed {
            volumetric_server::shutdown(&server);
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportBundleResult {
    bundle_path: String,
    volume_count: usize,
    total_bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeCapabilities {
    terminal_available: bool,
    native_niimath_available: bool,
    airdrop_available: bool,
    file_dialogs_available: bool,
    app_store_edition: bool,
}

#[tauri::command]
fn neurovue_runtime_capabilities() -> RuntimeCapabilities {
    RuntimeCapabilities {
        terminal_available: cfg!(all(desktop, feature = "terminal")),
        native_niimath_available: cfg!(desktop),
        airdrop_available: cfg!(target_os = "macos") || cfg!(target_os = "ios"),
        // Mobile tauri-plugin-dialog has no folder picker, and its save dialog
        // hands back an empty placeholder outside the sandbox (#81).
        file_dialogs_available: cfg!(desktop),
        // scripts/build-mas.sh builds with --no-default-features.
        app_store_edition: cfg!(all(
            target_os = "macos",
            not(feature = "terminal"),
            not(feature = "pipelines")
        )),
    }
}

#[tauri::command]
fn neurovue_server_info(
    window: tauri::Window,
    state: tauri::State<'_, NeuroVueState>,
) -> NeuroVueServerInfo {
    server_info(&state.server(window.label()), state.sample_path.as_deref())
}

#[tauri::command]
async fn open_dataset_path(
    window: tauri::Window,
    state: tauri::State<'_, NeuroVueState>,
    path: String,
) -> Result<DatasetOpenResult, String> {
    let path = normalize_local_path(&path);
    let server = state.server(window.label());
    tauri::async_runtime::spawn_blocking(move || {
        with_recent_access(Path::new(&path), |path| open_dataset_at_path(&server, path))
    })
    .await
    .map_err(|error| format!("open_dataset_path: join error: {error}"))?
}

/// Runs `read` on a path recents may reopen: regains Mac App Store sandbox
/// access from its bookmark first, and bookmarks it once read, so it reopens
/// after relaunch. Recents keep the original path (an .nvb, an MGZ), not the
/// cache copy that opens as the dataset.
fn with_recent_access<T>(
    path: &Path,
    read: impl FnOnce(&Path) -> Result<T, String>,
) -> Result<T, String> {
    #[cfg(target_os = "macos")]
    bookmarks::reopen(bookmarks::RECENTS, path);
    let result = read(path);
    #[cfg(target_os = "macos")]
    if result.is_ok() {
        bookmarks::remember(bookmarks::RECENTS, path);
    }
    result
}

/// The folder to ask the person for before opening `path`, if the Mac App
/// Store sandbox hides the files beside it (see `bookmarks::folder_to_grant`).
#[tauri::command]
fn folder_to_grant(path: String) -> Option<String> {
    #[cfg(target_os = "macos")]
    return bookmarks::folder_to_grant(Path::new(&normalize_local_path(&path)))
        .map(|folder| folder.display().to_string());
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        None
    }
}

/// Keeps a folder the person just picked readable across launches.
#[tauri::command]
fn grant_folder(path: String) {
    #[cfg(target_os = "macos")]
    bookmarks::remember(
        bookmarks::FOLDERS,
        Path::new(&normalize_local_path(&path)),
    );
    #[cfg(not(target_os = "macos"))]
    let _ = path;
}

/// Drops this window's dataset: its server stops, and the next request gets an empty one.
#[tauri::command]
async fn close_dataset(
    window: tauri::Window,
    state: tauri::State<'_, NeuroVueState>,
) -> Result<(), String> {
    state.close(window.label());
    Ok(())
}

#[tauri::command]
async fn add_overlay_volume_path(
    window: tauri::Window,
    state: tauri::State<'_, NeuroVueState>,
    path: String,
) -> Result<OverlayAddResult, String> {
    let path = normalize_local_path(&path);
    let server = state.server(window.label());
    tauri::async_runtime::spawn_blocking(move || add_overlay(&server, Path::new(&path)))
        .await
        .map_err(|error| format!("add_overlay_volume_path: join error: {error}"))?
}

#[tauri::command]
async fn export_dataset_bundle(
    window: tauri::Window,
    state: tauri::State<'_, NeuroVueState>,
    dest_path: String,
    volume_ids: Vec<String>,
    parts: Vec<volumetric_server::BundlePart>,
    views: Vec<volumetric_server::BundleView>,
    created_at: String,
) -> Result<ExportBundleResult, String> {
    let server = state.server(window.label());
    tauri::async_runtime::spawn_blocking(move || {
        let _background = background::BackgroundTask::begin("Export bundle");
        let result = volumetric_server::export_bundle(
            &server,
            Path::new(&normalize_local_path(&dest_path)),
            &volume_ids,
            &parts,
            &views,
            &created_at,
        )?;
        Ok(ExportBundleResult {
            bundle_path: result.bundle_path,
            volume_count: result.volume_count,
            total_bytes: result.total_bytes,
        })
    })
    .await
    .map_err(|error| format!("export_dataset_bundle: join error: {error}"))?
}

/// Stages the bundle a share sends under the app cache (a share picks no
/// destination, unlike Save). An already-staged bundle whose inputs are
/// unchanged is reused, so re-sharing the same dataset is instant instead of
/// re-zipping. Blocking: run it off the main thread.
fn stage_share_bundle(
    server: &volumetric_server::ServerHandle,
    volume_ids: &[String],
    parts: &[volumetric_server::BundlePart],
    views: &[volumetric_server::BundleView],
    created_at: &str,
    name: &str,
) -> Result<(volumetric_server::BundleExportResult, std::path::PathBuf), String> {
    let shares_dir = volumetric_server::cache_root().join("shares");
    let name = sanitize_share_name(name);
    let dest = shares_dir.join(format!("{name}.nvb"));
    let sig_path = shares_dir.join(format!("{name}.nvb.sig"));
    let key = volumetric_server::share_cache_key(server, volume_ids, parts, views);

    if dest.is_file() && std::fs::read_to_string(&sig_path).is_ok_and(|sig| sig == key) {
        let total_bytes = std::fs::metadata(&dest).map(|meta| meta.len()).unwrap_or(0);
        return Ok((
            volumetric_server::BundleExportResult {
                bundle_path: dest.display().to_string(),
                volume_count: volume_ids.len(),
                total_bytes,
            },
            dest,
        ));
    }

    volumetric_server::prune_share_cache(&shares_dir, 4);
    let result =
        volumetric_server::export_bundle(server, &dest, volume_ids, parts, views, created_at)?;
    let _ = std::fs::write(&sig_path, &key); // export_bundle created shares_dir
    Ok((result, dest))
}

/// Set once someone uses Send to iPad here, so the Local Network prompt follows
/// an action of theirs rather than greeting them at first launch.
fn receive_marker() -> std::path::PathBuf {
    volumetric_server::data_root().join("receive-enabled")
}

fn receiving_enabled() -> bool {
    receive_marker().exists()
}

/// Whether this session's listener is up: receive::start manages the
/// Receiver only once it has bound.
fn receiver_running(app: &tauri::AppHandle) -> bool {
    app.try_state::<std::sync::Arc<receive::Receiver>>()
        .is_some()
}

/// Starts receiving, now and at every later launch; persisted only once it works.
#[tauri::command]
fn enable_receiving(app: tauri::AppHandle) -> Result<(), String> {
    if receiving_enabled() && receiver_running(&app) {
        return Ok(());
    }
    try_start_receiving(&app)?;
    let marker = receive_marker();
    if let Some(dir) = marker.parent() {
        std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    }
    std::fs::write(&marker, b"").map_err(|error| error.to_string())
}

#[tauri::command]
fn is_receiving(app: tauri::AppHandle) -> bool {
    receiver_running(&app)
}

/// Deletes what NeuroVue keeps for itself: the temp cache, copies of opened and
/// received files, extracted bundles, and saved drawings, blocks and derivatives.
/// Never the person's own folders. Returns the cleared dirs so the page can drop
/// recents inside them.
#[tauri::command]
fn clear_stored_data() -> Result<Vec<String>, String> {
    let data = volumetric_server::data_root();
    let mut dirs: Vec<std::path::PathBuf> = [
        "imports",
        "working-derivatives",
        "drawings",
        "blocks",
        "received",
    ]
    .iter()
    .map(|name| data.join(name))
    .collect();
    dirs.push(volumetric_server::cache_root());
    dirs.extend(opened::received_dir().cloned());
    for dir in &dirs {
        match std::fs::remove_dir_all(dir) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                return Err(format!("Couldn't clear {}: {error}", dir.display()));
            }
            _ => {}
        }
    }
    Ok(dirs.iter().map(|dir| dir.display().to_string()).collect())
}

/// Listens for sends and advertises the port (see receive.rs, bonjour.rs).
fn try_start_receiving(app: &tauri::AppHandle) -> Result<(), String> {
    let port = receive::start(app).map_err(|error| format!("Can't receive sends ({error})."))?;
    eprintln!("NeuroVue: receiving sends on port {port}");
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    bonjour::advertise(port)?;
    Ok(())
}

fn start_receiving(app: &tauri::AppHandle) {
    if let Err(error) = try_start_receiving(app) {
        eprintln!("NeuroVue: {error}");
    }
}

/// Devices on the network that can take a Send to iPad (or, from an iPad, a
/// drawing sent back). Looking for devices means using Send to iPad, so this device starts
/// listening too: a Mac for drawings sent back, an iPad for sends.
#[tauri::command]
async fn list_send_targets(app: tauri::AppHandle) -> Result<Vec<send::SendTarget>, String> {
    if let Err(error) = enable_receiving(app) {
        eprintln!("NeuroVue: {error}");
    }
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    return tauri::async_runtime::spawn_blocking(|| {
        bonjour::browse(std::time::Duration::from_millis(1500))
    })
    .await
    .map_err(|error| format!("list_send_targets: join error: {error}"))?;
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    Ok(Vec::new())
}

/// Stages the dataset as a bundle, like a share, and sends it to `target`,
/// returning once the person there has accepted it and it has arrived.
/// `on_offered` hears the code both ends show, once staging (slow for a big
/// dataset) is done and the person there is being asked.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn send_view_to_device(
    window: tauri::Window,
    state: tauri::State<'_, NeuroVueState>,
    target: send::SendTarget,
    volume_ids: Vec<String>,
    parts: Vec<volumetric_server::BundlePart>,
    views: Vec<volumetric_server::BundleView>,
    created_at: String,
    name: String,
    on_offered: tauri::ipc::Channel<String>,
) -> Result<ExportBundleResult, String> {
    let server = state.server(window.label());
    tauri::async_runtime::spawn_blocking(move || {
        let (result, dest) =
            stage_share_bundle(&server, &volume_ids, &parts, &views, &created_at, &name)?;
        let addresses = target.addresses();
        if addresses.is_empty() {
            return Err(format!("Couldn't find {} on the network.", target.name));
        }
        send::send_file(
            &addresses,
            &target.name,
            &dest,
            &send::device_name(),
            |code| {
                let _ = on_offered.send(code.to_string());
                send::confirm_code(window.app_handle(), &target.name, code)
            },
        )?;
        Ok(ExportBundleResult {
            bundle_path: result.bundle_path,
            volume_count: result.volume_count,
            total_bytes: result.total_bytes,
        })
    })
    .await
    .map_err(|error| format!("send_view_to_device: join error: {error}"))?
}

const SEND_CODE_EVENT: &str = "neurovue-send-code";

/// Sends a drawing back to the device its volume came from, as a drawing
/// bundle (volumetric_server::export_drawing_bundle). The raw body is a
/// little-endian u32 length, that many bytes of JSON `{ target, base,
/// createdAt }`, then the drawing's NIfTI bytes: a drawing is megabytes, too
/// big to pass as a JSON array of numbers. The code both ends show arrives as
/// SEND_CODE_EVENT, since a raw body leaves no room for a channel.
#[tauri::command]
async fn send_drawing_to_device(
    window: tauri::Window,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else {
        return Err("send_drawing_to_device: expected the drawing's bytes".to_string());
    };
    let (length, rest) = body
        .split_first_chunk::<4>()
        .ok_or("send_drawing_to_device: empty body")?;
    let length = u32::from_le_bytes(*length) as usize;
    if rest.len() < length {
        return Err("send_drawing_to_device: truncated body".to_string());
    }
    let (meta, drawing) = rest.split_at(length);
    let meta: serde_json::Value =
        serde_json::from_slice(meta).map_err(|error| format!("send_drawing_to_device: {error}"))?;
    let target: send::SendTarget = serde_json::from_value(meta["target"].clone())
        .map_err(|error| format!("send_drawing_to_device: target: {error}"))?;
    let base = meta["base"].clone();
    let created_at = meta["createdAt"].as_str().unwrap_or_default().to_string();
    let drawing = drawing.to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        let label = base["label"].as_str().unwrap_or("volume");
        let name: String = format!("Drawing on {label}")
            .chars()
            .map(|c| {
                if matches!(c, '/' | '\\' | ':') {
                    '-'
                } else {
                    c
                }
            })
            .collect();
        let dest = volumetric_server::cache_root()
            .join("drawings")
            .join(format!("{name}.nvb"));
        volumetric_server::export_drawing_bundle(&dest, &drawing, &base, &created_at)?;
        let addresses = target.addresses();
        if addresses.is_empty() {
            return Err(format!("Couldn't find {} on the network.", target.name));
        }
        let sent = send::send_file(
            &addresses,
            &target.name,
            &dest,
            &send::device_name(),
            |code| {
                let _ = tauri::Emitter::emit_to(&window, window.label(), SEND_CODE_EVENT, code);
                send::confirm_code(window.app_handle(), &target.name, code)
            },
        );
        let _ = std::fs::remove_file(&dest);
        sent
    })
    .await
    .map_err(|error| format!("send_drawing_to_device: join error: {error}"))?
}

/// Lays a received drawing over the volume it was drawn on (see
/// volumetric_server::attach_drawing) and returns the new volume's id and focus.
#[tauri::command]
async fn attach_drawing(
    window: tauri::Window,
    state: tauri::State<'_, NeuroVueState>,
    drawing_path: String,
    base_id: String,
    base_sha256: String,
    base_label: String,
) -> Result<volumetric_server::AttachedDrawing, String> {
    let server = state.server(window.label());
    tauri::async_runtime::spawn_blocking(move || {
        volumetric_server::attach_drawing(
            &server,
            Path::new(&drawing_path),
            &base_id,
            &base_sha256,
            &base_label,
        )
    })
    .await
    .map_err(|error| format!("attach_drawing: join error: {error}"))?
}

/// Cuts a block (given by its world-mm corners) out of a volume at full
/// resolution and adds it as a derived volume; returns the new volume's id.
#[tauri::command]
async fn crop_volume_block(
    window: tauri::Window,
    state: tauri::State<'_, NeuroVueState>,
    volume_id: String,
    corners: Vec<[f64; 3]>,
) -> Result<String, String> {
    let server = state.server(window.label());
    tauri::async_runtime::spawn_blocking(move || {
        volumetric_server::crop_block(&server, &volume_id, &corners)
    })
    .await
    .map_err(|error| format!("crop_volume_block: join error: {error}"))?
}

#[tauri::command]
async fn share_view_via_airdrop(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, NeuroVueState>,
    volume_ids: Vec<String>,
    parts: Vec<volumetric_server::BundlePart>,
    views: Vec<volumetric_server::BundleView>,
    created_at: String,
    name: String,
) -> Result<ExportBundleResult, String> {
    let server = state.server(window.label());
    let (result, dest) = tauri::async_runtime::spawn_blocking(move || {
        stage_share_bundle(&server, &volume_ids, &parts, &views, &created_at, &name)
    })
    .await
    .map_err(|error| format!("share_view_via_airdrop: join error: {error}"))??;

    share::share_via_airdrop(&app, vec![dest.display().to_string()])?;

    Ok(ExportBundleResult {
        bundle_path: result.bundle_path,
        volume_count: result.volume_count,
        total_bytes: result.total_bytes,
    })
}

/// Writes to a path the person picked in the save dialog (SVG, mask exports).
#[tauri::command]
async fn write_file(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let (path, bytes) = split_file_body(&request)?;
    let path = normalize_local_path(path);
    std::fs::write(&path, bytes).map_err(|error| format!("{path}: {error}"))
}

/// A drawing's or mesh's bytes for the next bundle export (raw body); returns
/// the SHA-256 the export names it by.
#[tauri::command]
async fn stage_bundle_part(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else {
        return Err("stage_bundle_part: expected the part's bytes".to_string());
    };
    let body = body.clone();
    tauri::async_runtime::spawn_blocking(move || volumetric_server::stage_bundle_part(&body))
        .await
        .map_err(|error| format!("stage_bundle_part: join error: {error}"))?
}

/// Where there is no save dialog (iOS): stages the file in temp and offers the
/// share sheet, whose "Save to Files" is the save. Same body as `write_file`,
/// with a file name for the path.
#[tauri::command]
async fn share_file(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let (name, bytes) = split_file_body(&request)?;
    // shortcut: staged files stay until the OS purges temp; prune if they pile up.
    let dir = std::env::temp_dir().join("exports");
    std::fs::create_dir_all(&dir).map_err(|error| format!("share_file: {error}"))?;
    let path = dir.join(sanitize_share_name(name));
    std::fs::write(&path, bytes).map_err(|error| format!("share_file: {error}"))?;
    share::share_via_airdrop(&app, vec![path.display().to_string()])
}

/// Raw body: u32 LE path length, the UTF-8 path, then the file's bytes.
fn split_file_body<'a>(
    request: &'a tauri::ipc::Request<'_>,
) -> Result<(&'a str, &'a [u8]), String> {
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else {
        return Err("write_file: expected the file's bytes".to_string());
    };
    split_named_bytes(body)
}

#[tauri::command]
async fn read_bundle_manifest(path: String) -> Result<serde_json::Value, String> {
    let path = normalize_local_path(&path);
    tauri::async_runtime::spawn_blocking(move || {
        with_recent_access(Path::new(&path), volumetric_server::read_bundle)
    })
    .await
    .map_err(|error| format!("read_bundle_manifest: join error: {error}"))?
}

/// Open a NiiVue document (`.nvd`): its embedded volumes become `.nii` files,
/// returned in `read_bundle_manifest`'s shape.
#[tauri::command]
async fn read_document_manifest(path: String) -> Result<serde_json::Value, String> {
    let path = normalize_local_path(&path);
    tauri::async_runtime::spawn_blocking(move || {
        with_recent_access(Path::new(&path), volumetric_server::read_document)
    })
    .await
    .map_err(|error| format!("read_document_manifest: join error: {error}"))?
}

/// The raw bytes of a saved mask, to paint over again.
#[tauri::command]
async fn read_mask_file(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        read_mask_bytes(&path).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|error| format!("read_mask_file: join error: {error}"))?
}

#[tauri::command]
async fn read_svg_file(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || read_svg_text(&path))
        .await
        .map_err(|error| format!("read_svg_file: join error: {error}"))?
}

/// The raw bytes of a surface mesh. Meshes skip the volume server: the viewer
/// hands the bytes straight to NiiVue, which parses the format itself.
#[tauri::command]
async fn read_mesh_file(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        read_mesh_bytes(&path).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|error| format!("read_mesh_file: join error: {error}"))?
}

/// The raw bytes of a volume in a format the server doesn't read (MGZ, NRRD,
/// ...): NiiVue on the page knows the formats, converts it to NIfTI, and
/// writes it back with `write_converted_volume`.
#[tauri::command]
async fn read_volume_file(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = normalize_local_path(&path);
        with_recent_access(Path::new(&path), |path| {
            read_volume_bytes(path).map(tauri::ipc::Response::new)
        })
    })
    .await
    .map_err(|error| format!("read_volume_file: join error: {error}"))?
}

/// The DICOM files in a folder, for dcm2niix on the page to convert.
#[tauri::command]
async fn read_dicom_files(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = normalize_local_path(&path);
        with_recent_access(Path::new(&path), |path| {
            read_dicom_bytes(path).map(tauri::ipc::Response::new)
        })
    })
    .await
    .map_err(|error| format!("read_dicom_files: join error: {error}"))?
}

/// Saves a volume NiiVue converted to NIfTI in the cache (cleared with it) and
/// returns where. Same body as `write_file`, with a file name for the path; a
/// folder in front of the name only picks the cache folder.
#[tauri::command]
async fn write_converted_volume(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let (name, bytes) = split_file_body(&request)?;
    save_converted_volume(name, bytes)
}

#[cfg(desktop)]
fn neurovue_menu<R: tauri::Runtime>(handle: &tauri::AppHandle<R>) -> tauri::Result<Menu<R>> {
    // Start from Tauri's default bar so the app, Edit (copy/paste in text
    // fields), View and Window menus keep working, then fill in File.
    let menu = Menu::default(handle)?;
    let open_file = MenuItem::with_id(
        handle,
        MENU_OPEN_FILE,
        "Open File\u{2026}",
        true,
        Some("CmdOrCtrl+O"),
    )?;
    let open_folder = MenuItem::with_id(
        handle,
        MENU_OPEN_FOLDER,
        "Open Folder\u{2026}",
        true,
        Some("CmdOrCtrl+Shift+O"),
    )?;
    // Filled by the frontend (set_recent_menu), which owns the recents list.
    let open_recent = Submenu::with_id_and_items(
        handle,
        MENU_OPEN_RECENT,
        "Open Recent",
        true,
        &[&MenuItem::with_id(
            handle,
            MENU_CLEAR_RECENT,
            "Clear Menu",
            false,
            None::<&str>,
        )?],
    )?;
    let open_mesh = MenuItem::with_id(
        handle,
        MENU_OPEN_MESH,
        "Open Mesh\u{2026}",
        true,
        Some("CmdOrCtrl+Shift+M"),
    )?;
    let open_bundle = MenuItem::with_id(
        handle,
        MENU_OPEN_BUNDLE,
        "Open Bundle\u{2026}",
        true,
        Some("CmdOrCtrl+Alt+O"),
    )?;
    let open_sample = MenuItem::with_id(
        handle,
        MENU_OPEN_SAMPLE,
        "Open Sample Dataset",
        true,
        None::<&str>,
    )?;
    let export_bundle = MenuItem::with_id(
        handle,
        MENU_EXPORT_BUNDLE,
        "Export Bundle\u{2026}",
        true,
        Some("CmdOrCtrl+E"),
    )?;
    // AirDrop exists only on Apple platforms, and of those only macOS has a
    // menu bar.
    #[cfg(target_os = "macos")]
    let share = MenuItem::with_id(
        handle,
        MENU_SHARE,
        "Share via AirDrop\u{2026}",
        true,
        None::<&str>,
    )?;
    let open_separator = PredefinedMenuItem::separator(handle)?;
    let close_separator = PredefinedMenuItem::separator(handle)?;
    let items: Vec<&dyn tauri::menu::IsMenuItem<R>> = vec![
        &open_file,
        &open_folder,
        &open_recent,
        &open_mesh,
        &open_bundle,
        &open_sample,
        &open_separator,
        &export_bundle,
        #[cfg(target_os = "macos")]
        &share,
        // Keeps the default File items (Close Window, Quit off macOS) apart.
        &close_separator,
    ];

    // The default bar already has a File menu on macOS and Windows; extend it
    // so Close Window stays at the bottom. Linux's default has none, so add one.
    let existing_file = menu.items()?.into_iter().find_map(|item| {
        item.as_submenu()
            .filter(|submenu| submenu.text().is_ok_and(|text| text == "File"))
            .cloned()
    });
    match existing_file {
        Some(file_menu) => file_menu.prepend_items(&items)?,
        None => {
            #[cfg(target_os = "linux")]
            let close_window = MenuItem::with_id(
                handle,
                MENU_CLOSE_WINDOW,
                "Close Window",
                true,
                Some("CmdOrCtrl+W"),
            )?;
            #[cfg(target_os = "linux")]
            let quit = MenuItem::with_id(handle, MENU_QUIT, "Quit", true, Some("CmdOrCtrl+Q"))?;
            #[cfg(target_os = "linux")]
            let items = [&items[..], &[&close_window, &quit]].concat();
            #[cfg(not(target_os = "linux"))]
            let items = items[..items.len() - 1].to_vec();
            let file_menu = Submenu::with_items(handle, "File", true, &items)?;
            menu.insert(&file_menu, 0)?;
        }
    }

    // Same for View: macOS's default has one (Enter Full Screen), others may not.
    let express_view = MenuItem::with_id(
        handle,
        MENU_EXPRESS_VIEW,
        // Names the view the item switches to; the window in front sets it.
        "Express View",
        true,
        Some("CmdOrCtrl+Alt+V"),
    )?;
    #[cfg(feature = "pipelines")]
    let pipelines = MenuItem::with_id(handle, MENU_PIPELINES, "Pipelines", true, None::<&str>)?;
    let clear_all = MenuItem::with_id(
        handle,
        MENU_CLEAR_ALL,
        "Clear All",
        true,
        Some("CmdOrCtrl+Shift+K"),
    )?;
    #[cfg(feature = "agents")]
    let allow_agents = tauri::menu::CheckMenuItem::with_id(
        handle,
        mcp::MENU_ALLOW_AGENTS,
        "Allow AI Agents",
        true,
        // Checked in setup: the saved choice lives in the config dir, which
        // isn't resolvable while the menu is built.
        false,
        None::<&str>,
    )?;
    #[cfg(feature = "agents")]
    let agent_folders = MenuItem::with_id(
        handle,
        mcp::MENU_AGENT_FOLDERS,
        "Agent Folders…",
        true,
        None::<&str>,
    )?;
    let view_items: Vec<&dyn tauri::menu::IsMenuItem<_>> = vec![
        &express_view,
        #[cfg(feature = "pipelines")]
        &pipelines,
        &clear_all,
        #[cfg(feature = "agents")]
        &allow_agents,
        #[cfg(feature = "agents")]
        &agent_folders,
    ];
    let existing_view = menu.items()?.into_iter().find_map(|item| {
        item.as_submenu()
            .filter(|submenu| submenu.text().is_ok_and(|text| text == "View"))
            .cloned()
    });
    match existing_view {
        Some(view_menu) => {
            let separator = PredefinedMenuItem::separator(handle)?;
            let mut items = view_items;
            items.push(&separator);
            view_menu.prepend_items(&items)?
        }
        None => {
            let view_menu = Submenu::with_items(handle, "View", true, &view_items)?;
            menu.append(&view_menu)?;
        }
    }
    // Help: macOS's default has one (with the search field); others may not.
    let controls = MenuItem::with_id(
        handle,
        MENU_CONTROLS,
        "Controls",
        true,
        None::<&str>,
    )?;
    #[cfg(feature = "agents")]
    let agent_setup = MenuItem::with_id(
        handle,
        MENU_AGENT_SETUP,
        "Connect AI Agents…",
        true,
        None::<&str>,
    )?;
    let privacy = MenuItem::with_id(handle, MENU_PRIVACY, "Privacy Policy", true, None::<&str>)?;
    let notices = MenuItem::with_id(
        handle,
        MENU_NOTICES,
        "Acknowledgements",
        true,
        None::<&str>,
    )?;
    let existing_help = menu.items()?.into_iter().find_map(|item| {
        item.as_submenu()
            .filter(|submenu| submenu.text().is_ok_and(|text| text == "Help"))
            .cloned()
    });
    match existing_help {
        Some(help_menu) => {
            help_menu.prepend_items(&[
                &controls,
                #[cfg(feature = "agents")]
                &agent_setup,
            ])?;
            help_menu.append_items(&[&notices, &privacy])?;
        }
        None => menu.append(&Submenu::with_items(
            handle,
            "Help",
            true,
            &[
                &controls,
                #[cfg(feature = "agents")]
                &agent_setup,
                &notices,
                &privacy,
            ],
        )?)?,
    }
    Ok(menu)
}

/// Names the View menu's switch after the view it leads to from `window`'s
/// mode. The menu bar is shared, so only the window in front sets it.
#[cfg(desktop)]
#[tauri::command]
fn set_express_menu_label(window: tauri::WebviewWindow, express: bool) {
    if !window.is_focused().unwrap_or(false) {
        return;
    }
    fn find<R: tauri::Runtime>(items: Vec<tauri::menu::MenuItemKind<R>>) -> Option<MenuItem<R>> {
        items.into_iter().find_map(|item| {
            if item.id() == MENU_EXPRESS_VIEW {
                return item.as_menuitem().cloned();
            }
            item.as_submenu()
                .and_then(|submenu| find(submenu.items().ok()?))
        })
    }
    let item = window
        .app_handle()
        .menu()
        .and_then(|menu| find(menu.items().ok()?));
    if let Some(item) = item {
        let _ = item.set_text(if express {
            "Dataset View"
        } else {
            "Express View"
        });
    }
}

/// Lists `paths` (newest first) under File > Open Recent. The menu bar is
/// shared, so only the window in front sets it.
#[cfg(desktop)]
#[tauri::command]
fn set_recent_menu(window: tauri::WebviewWindow, paths: Vec<String>) -> tauri::Result<()> {
    if !window.is_focused().unwrap_or(false) {
        return Ok(());
    }
    fn find<R: tauri::Runtime>(items: Vec<tauri::menu::MenuItemKind<R>>) -> Option<Submenu<R>> {
        items.into_iter().find_map(|item| {
            let submenu = item.as_submenu()?;
            if item.id() == MENU_OPEN_RECENT {
                return Some(submenu.clone());
            }
            find(submenu.items().ok()?)
        })
    }
    let handle = window.app_handle();
    let Some(submenu) = handle.menu().and_then(|menu| find(menu.items().ok()?)) else {
        return Ok(());
    };
    for item in submenu.items()? {
        submenu.remove(&item)?;
    }
    for path in &paths {
        let name = Path::new(path)
            .file_name()
            .map_or(path.clone(), |name| name.to_string_lossy().into_owned());
        let id = format!("{MENU_RECENT_PREFIX}{path}");
        submenu.append(&MenuItem::with_id(handle, id, name, true, None::<&str>)?)?;
    }
    if !paths.is_empty() {
        submenu.append(&PredefinedMenuItem::separator(handle)?)?;
    }
    let clear = MenuItem::with_id(
        handle,
        MENU_CLEAR_RECENT,
        "Clear Menu",
        !paths.is_empty(),
        None::<&str>,
    )?;
    submenu.append(&clear)
}

/// The existing files among a launch's arguments (after the program),
/// resolved against the directory it was launched from.
#[cfg(any(windows, target_os = "linux"))]
fn launch_files(args: impl IntoIterator<Item = String>, cwd: &str) -> Vec<String> {
    args.into_iter()
        .skip(1)
        .map(|arg| std::path::Path::new(cwd).join(arg))
        .filter(|path| path.is_file())
        .map(|path| path.display().to_string())
        .collect()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Registered first, as the plugin requires.
    #[cfg(any(windows, target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        opened::receive_paths(app, launch_files(args, &cwd));
        if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }));
    #[cfg(windows)]
    let builder = builder.plugin(ctrl_w::init());
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_pencil::init())
        .manage(opened::OpenedFiles::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                if let Some(state) = window.try_state::<NeuroVueState>() {
                    state.close(window.label());
                }
            }
        })
        .setup(|app| {
            // The bundled MNI152 is not opened at launch: the app starts on the
            // Welcome screen (or reopens the last dataset), which offers it as a
            // sample through `open_dataset_path`.
            let sample_path = app
                .path()
                .resolve(
                    "resources/mni152.nii.gz",
                    tauri::path::BaseDirectory::Resource,
                )
                .ok()
                .filter(|path| path.is_file());
            // niimath derivatives and extracted bundles are user work, so they
            // live in the app's local data dir rather than the OS temp dir,
            // which macOS purges. Set before the server spawns: discovery
            // restores working derivatives from there.
            let data_dir = app.path().app_local_data_dir();
            // A snap's own data dir is copied and renamed at each update, which
            // duplicates user work and breaks saved paths. The name check is for
            // a NeuroVue started from another snap's terminal.
            #[cfg(target_os = "linux")]
            let data_dir = match std::env::var_os("SNAP_USER_COMMON") {
                Some(dir)
                    if std::env::var_os("SNAP_NAME").is_some_and(|name| name == "neurovue") =>
                {
                    Ok(dir.into())
                }
                _ => data_dir,
            };
            match data_dir {
                Ok(dir) => volumetric_server::init_data_root(dir),
                Err(error) => eprintln!(
                    "NeuroVue: no app data dir ({error}); keeping user work in the temp cache"
                ),
            }
            // Files handed over on iOS arrive in the purged Inbox; keep them
            // where the person can find them and recents can reopen them.
            #[cfg(target_os = "ios")]
            if let Ok(dir) = app.path().document_dir() {
                opened::init_received_dir(dir.join("Received"));
            }
            app.manage(NeuroVueState {
                servers: Mutex::new(HashMap::from([(
                    MAIN_WINDOW.to_string(),
                    volumetric_server::spawn_default(),
                )])),
                sample_path,
            });
            // Windows and Linux open an associated file (a double-clicked .nvb)
            // by launching the app with its path; macOS sends RunEvent::Opened.
            #[cfg(any(windows, target_os = "linux"))]
            opened::receive_paths(app.handle(), launch_files(std::env::args(), ""));
            #[cfg(all(desktop, feature = "agents"))]
            mcp::start_if_enabled(app.handle());
            // The iPad listens for Send to iPad from a Mac, and the Mac for
            // drawings sent back. Elsewhere nothing advertises the port, so
            // only listen when asked.
            if (cfg!(any(target_os = "ios", target_os = "macos")) && receiving_enabled())
                || std::env::var_os("NEUROVUE_RECEIVE").is_some()
            {
                start_receiving(app.handle());
            }
            Ok(())
        });

    // The menu bar (and its File menu) is desktop-only; on mobile the frontend
    // opens datasets through on-screen controls instead.
    #[cfg(desktop)]
    let builder = builder.menu(neurovue_menu).on_menu_event(|app, event| {
        let id = event.id().as_ref();
        #[cfg(target_os = "linux")]
        if id == MENU_QUIT {
            app.exit(0);
            return;
        }
        #[cfg(target_os = "linux")]
        if id == MENU_CLOSE_WINDOW {
            if let Some(window) = app
                .webview_windows()
                .into_values()
                .find(|window| window.is_focused().unwrap_or(false))
            {
                let _ = window.close();
            }
            return;
        }
        if id == MENU_PRIVACY {
            let _ = open_privacy_policy(app.clone());
            return;
        }
        #[cfg(feature = "agents")]
        if id == mcp::MENU_AGENT_FOLDERS {
            mcp::edit_folders(app);
            return;
        }
        #[cfg(feature = "agents")]
        if id == mcp::MENU_ALLOW_AGENTS {
            let checked = mcp::allow_agents_item(app).and_then(|item| item.is_checked().ok());
            match checked {
                Some(true) => mcp::confirm_enable(app),
                Some(false) => mcp::set_enabled(app, false),
                None => {}
            }
            return;
        }
        if let Some(action) = id
            .strip_prefix("file-")
            .or_else(|| id.strip_prefix("view-"))
            .or_else(|| id.strip_prefix("help-"))
        {
            // To the window in front only: each window has its own dataset.
            let focused = app
                .webview_windows()
                .into_values()
                .find(|window| window.is_focused().unwrap_or(false));
            let label =
                focused.map_or(MAIN_WINDOW.to_string(), |window| window.label().to_string());
            let _ = app.emit_to(EventTarget::webview_window(label), MENU_EVENT, action);
        }
    });

    // niimath (sidecar) and terminal (PTY) commands are desktop-only; mobile
    // registers only the portable commands.
    #[cfg(all(desktop, feature = "terminal"))]
    let builder = builder.manage(terminal::TerminalState::default());
    #[cfg(all(desktop, feature = "pipelines"))]
    let builder = builder.manage(neuroflow::NeuroflowState::default());
    #[cfg(desktop)]
    let builder = builder
        .manage(mcp::McpState::default())
        .invoke_handler(tauri::generate_handler![
            neurovue_runtime_capabilities,
            neurovue_server_info,
            open_dataset_path,
            folder_to_grant,
            grant_folder,
            close_dataset,
            add_overlay_volume_path,
            read_mesh_file,
            read_volume_file,
            read_dicom_files,
            write_converted_volume,
            clipboard::read_clipboard_files,
            read_mask_file,
            read_svg_file,
            export_dataset_bundle,
            write_file,
            stage_bundle_part,
            share_file,
            open_privacy_policy,
            read_bundle_manifest,
            read_document_manifest,
            share_view_via_airdrop,
            opened::take_opened_files,
            opened::keep_picked_file,
            receive::answer_send_offer,
            list_send_targets,
            enable_receiving,
            is_receiving,
            clear_stored_data,
            send_view_to_device,
            send_drawing_to_device,
            attach_drawing,
            crop_volume_block,
            niimath::validate_niimath_mask_path,
            niimath::run_niimath_task,
            #[cfg(feature = "terminal")]
            terminal::terminal_start,
            #[cfg(feature = "terminal")]
            terminal::terminal_write,
            #[cfg(feature = "terminal")]
            terminal::terminal_resize,
            #[cfg(feature = "terminal")]
            terminal::terminal_kill,
            #[cfg(feature = "terminal")]
            terminal::discover_python_interpreters,
            #[cfg(feature = "terminal")]
            terminal::inspect_python_interpreter,
            mcp::mcp_status,
            mcp::agent_resolve_path,
            mcp::open_viewer_window,
            mcp::focus_window,
            #[cfg(feature = "pipelines")]
            neuroflow::neuroflow_status,
            #[cfg(feature = "pipelines")]
            neuroflow::neuroflow_request,
            #[cfg(feature = "pipelines")]
            neuroflow::neuroflow_cancel,
            #[cfg(feature = "pipelines")]
            neuroflow::neuroflow_restart,
            #[cfg(feature = "pipelines")]
            neuroflow::neuroflow_read_run,
            #[cfg(feature = "pipelines")]
            neuroflow::neuroflow_check_path,
            #[cfg(feature = "pipelines")]
            neuroflow::neuroflow_reveal,
            set_express_menu_label,
            set_recent_menu
        ]);
    // WebKit kills the page's process under memory pressure (large volumes on
    // iPad), leaving a blank window; reloading brings the Welcome screen back.
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let builder = builder.on_web_content_process_terminate(|webview| {
        let _ = webview.reload();
    });
    #[cfg(not(desktop))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        neurovue_runtime_capabilities,
        neurovue_server_info,
        open_dataset_path,
        folder_to_grant,
        grant_folder,
        close_dataset,
        add_overlay_volume_path,
        read_mesh_file,
        read_volume_file,
        read_dicom_files,
        write_converted_volume,
        read_mask_file,
        read_svg_file,
        export_dataset_bundle,
        write_file,
        stage_bundle_part,
        read_bundle_manifest,
        read_document_manifest,
        share_view_via_airdrop,
        share_file,
        open_privacy_policy,
        opened::take_opened_files,
        opened::keep_picked_file,
        receive::answer_send_offer,
        list_send_targets,
        enable_receiving,
        is_receiving,
        clear_stored_data,
        send_view_to_device,
        send_drawing_to_device,
        attach_drawing,
        crop_volume_block
    ]);

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building NeuroVue");
    app.run(|_app, event| match event {
        // Don't leave the agent server holding its port, or neuroflow-mcp
        // running, after we quit.
        #[cfg(desktop)]
        tauri::RunEvent::Exit => {
            mcp::stop(_app);
            #[cfg(feature = "pipelines")]
            neuroflow::stop(_app);
        }
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        tauri::RunEvent::Opened { urls } => opened::receive(_app, urls),
        // A suspended iOS app can lose its listening socket and its Bonjour
        // registration, so the iPad would no longer show up to send to.
        // In UIScene mode coming back is Focused(true) (sceneDidBecomeActive).
        #[cfg(target_os = "ios")]
        tauri::RunEvent::WindowEvent {
            event: tauri::WindowEvent::Resumed | tauri::WindowEvent::Focused(true),
            ..
        } => {
            let app = _app.clone();
            std::thread::spawn(move || match receive::live_port(&app) {
                Some(port) => {
                    if let Err(error) = bonjour::advertise(port) {
                        eprintln!("NeuroVue: {error}");
                    }
                }
                None if receiving_enabled() => start_receiving(&app),
                None => {}
            });
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use crate::dataset::{converted_volume_path, read_dicom_bytes};

    #[test]
    fn dicom_is_found_by_magic_in_subfolders_and_replaces_its_old_copy() {
        let root = std::env::temp_dir().join(format!("nv-dicom-{}", std::process::id()));
        std::fs::create_dir_all(root.join("T1")).unwrap();
        std::fs::write(root.join("notes.txt"), "not DICOM").unwrap();
        assert!(read_dicom_bytes(&root).unwrap().is_empty());

        let mut dicom = vec![0u8; 128];
        dicom.extend(b"DICM");
        std::fs::write(root.join("T1/IM0001"), &dicom).unwrap();
        let old = converted_volume_path(&root.join("9_old.nii").to_string_lossy()).unwrap();
        std::fs::create_dir_all(old.parent().unwrap()).unwrap();
        std::fs::write(&old, "old").unwrap();
        let outside = root.with_extension("outside.dcm");
        std::fs::write(&outside, &dicom).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, root.join("linked.dcm")).unwrap();

        let mut expected = 9u32.to_le_bytes().to_vec();
        expected.extend(b"T1/IM0001");
        expected.extend(132u64.to_le_bytes());
        expected.extend(&dicom);
        assert_eq!(read_dicom_bytes(&root).unwrap(), expected);
        assert!(!old.exists());

        std::fs::remove_file(&outside).unwrap();
        std::fs::remove_dir_all(old.parent().unwrap().parent().unwrap()).unwrap();
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn same_named_sources_convert_into_their_own_folders() {
        let path = |name| converted_volume_path(name).unwrap();
        let a = path("/study/sub-01/brain.mgz/brain.nii");
        let b = path("/study/sub-02/brain.mgz/brain.nii");
        assert_eq!(a.file_name(), b.file_name());
        assert_ne!(a.parent(), b.parent());
        assert_eq!(a, path("/study/sub-01/brain.mgz/brain.nii"));
        assert_eq!(converted_volume_path(".."), None);
    }
}
