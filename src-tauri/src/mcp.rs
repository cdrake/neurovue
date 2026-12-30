// The MCP server for AI agents (mcp-server/main.ts, compiled to the
// `neurovue-mcp` sidecar). Off until the person turns on View > Allow AI
// Agents: while it runs, any process on this machine can drive NeuroVue and
// open files through it. The choice persists in the app config dir, and every
// window learns of a change through the `neurovue-mcp` event.
//
// Agents open files only inside the allowed data roots (NeuroFlow RFC 0009
// §5.4): the `roots` in mcp.json, or the home folder when it names none.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
#[cfg(not(feature = "agents-embedded"))]
use std::process::{Child, Command};
use std::sync::atomic::{AtomicU16, AtomicU64, Ordering};
use std::sync::Mutex;
#[cfg(not(feature = "agents-embedded"))]
use std::time::Duration;
use tauri::menu::{CheckMenuItem, MenuItemKind};
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

pub(crate) const MENU_ALLOW_AGENTS: &str = "mcp-allow-agents";
pub(crate) const MENU_AGENT_FOLDERS: &str = "mcp-agent-folders";
const STATUS_EVENT: &str = "neurovue-mcp";
// Dev builds take the next port, so one can run beside the installed app.
// The embedded server's test build stays clear of both.
const DEFAULT_PORT: u16 = if cfg!(feature = "agents-embedded") {
    4262
} else if cfg!(debug_assertions) {
    4243
} else {
    4242
};
// When the preferred port is taken, try the next ones (4242 → 4251).
const PORT_ATTEMPTS: u16 = 10;
// The sidecar's exit code for "port in use" (mcp-server/main.ts).
#[cfg(not(feature = "agents-embedded"))]
const EXIT_PORT_BUSY: i32 = 98;

/// The running server: the sidecar, or the thread it runs on in the app.
#[cfg(not(feature = "agents-embedded"))]
type Running = Child;
#[cfg(feature = "agents-embedded")]
type Running = crate::mcp_embedded::Server;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct McpStatus {
    enabled: bool,
    port: u16,
    /// The port asked for; `port` differs when that one was taken.
    preferred_port: u16,
    /// Why the server isn't running although enabled.
    error: Option<String>,
}

#[derive(Default)]
pub(crate) struct McpState {
    child: Mutex<Option<Running>>,
    error: Mutex<Option<String>>,
    /// Counts starts, so a watcher left from an earlier start stands down.
    generation: AtomicU64,
    /// The port the server was last started on; 0 before the first start.
    port: AtomicU16,
}

#[derive(Default, Serialize, Deserialize)]
struct McpPrefs {
    enabled: bool,
    /// Folders agents may open files from; the home folder when empty.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    roots: Vec<PathBuf>,
}

fn preferred_port() -> u16 {
    std::env::var("NEUROVUE_MCP_PORT")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(DEFAULT_PORT)
}

fn prefs_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("mcp.json"))
}

fn prefs<R: Runtime>(app: &AppHandle<R>) -> McpPrefs {
    prefs_path(app)
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice::<McpPrefs>(&bytes).ok())
        .unwrap_or_default()
}

fn is_enabled<R: Runtime>(app: &AppHandle<R>) -> bool {
    prefs(app).enabled
}

/// The folders agents may open files from, as configured (not yet resolved).
pub(crate) fn allowed_roots<R: Runtime>(app: &AppHandle<R>) -> Vec<PathBuf> {
    let roots = prefs(app).roots;
    if !roots.is_empty() {
        return roots;
    }
    app.path().home_dir().into_iter().collect()
}

fn save_enabled<R: Runtime>(app: &AppHandle<R>, enabled: bool) {
    save(
        app,
        McpPrefs {
            enabled,
            ..prefs(app)
        },
    );
}

fn save<R: Runtime>(app: &AppHandle<R>, prefs: McpPrefs) {
    let Some(path) = prefs_path(app) else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(bytes) = serde_json::to_vec_pretty(&prefs) {
        if let Err(error) = std::fs::write(&path, bytes) {
            eprintln!("NeuroVue: couldn't save {}: {error}", path.display());
        }
    }
}

fn status<R: Runtime>(app: &AppHandle<R>) -> McpStatus {
    let state = app.state::<McpState>();
    let preferred_port = preferred_port();
    McpStatus {
        // A Mac App Store update keeps an `enabled` saved by a build that had
        // agents; reporting it would connect every window to whatever is on the port.
        enabled: cfg!(feature = "agents") && is_enabled(app),
        port: match state.port.load(Ordering::SeqCst) {
            0 => preferred_port,
            port => port,
        },
        preferred_port,
        error: state.error.lock().ok().and_then(|error| error.clone()),
    }
}

/// Starts the sidecar when the saved preference says so and checks the menu
/// item to match; called once at launch.
pub(crate) fn start_if_enabled<R: Runtime>(app: &AppHandle<R>) {
    if !is_enabled(app) {
        return;
    }
    if let Some(item) = allow_agents_item(app) {
        let _ = item.set_checked(true);
    }
    start(app);
}

/// The View menu's Allow AI Agents item. `Menu::get` looks only at the top
/// level, so this searches the submenus.
pub(crate) fn allow_agents_item<R: Runtime>(app: &AppHandle<R>) -> Option<CheckMenuItem<R>> {
    fn find<R: Runtime>(items: Vec<MenuItemKind<R>>) -> Option<CheckMenuItem<R>> {
        items.into_iter().find_map(|item| {
            if item.id() == MENU_ALLOW_AGENTS {
                return item.as_check_menuitem().cloned();
            }
            item.as_submenu()
                .and_then(|submenu| find(submenu.items().ok()?))
        })
    }
    find(app.menu()?.items().ok()?)
}

fn start<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<McpState>();
    let Ok(mut child) = state.child.lock() else {
        return;
    };
    if child.is_none() {
        #[cfg(target_os = "macos")]
        for root in &prefs(app).roots {
            crate::bookmarks::reopen(crate::bookmarks::AGENT_FOLDERS, root);
        }
        spawn(app, &mut child, preferred_port());
    }
}

/// Starts the server in the app on the first free port from `port`.
#[cfg(feature = "agents-embedded")]
fn spawn<R: Runtime>(app: &AppHandle<R>, server: &mut Option<Running>, port: u16) {
    let state = app.state::<McpState>();
    let started = (port..port.saturating_add(PORT_ATTEMPTS))
        .find_map(|port| std::net::TcpListener::bind(("127.0.0.1", port)).ok())
        .ok_or_else(|| format!("no free port for the agent server from {port} up"))
        .and_then(|listener| {
            let bound = listener.local_addr().map_err(|error| error.to_string())?;
            state.port.store(bound.port(), Ordering::SeqCst);
            let config = crate::mcp_embedded::Config {
                version: app.package_info().version.to_string(),
                roots: allowed_roots(app)
                    .iter()
                    .map(|root| root.display().to_string())
                    .collect(),
                pipelines: cfg!(feature = "pipelines"),
            };
            crate::mcp_embedded::start(listener, config).map_err(|error| error.to_string())
        });
    let error = match started {
        Ok(running) => {
            *server = Some(running);
            None
        }
        Err(error) => {
            eprintln!("NeuroVue: {error}");
            Some(error)
        }
    };
    if let Ok(mut slot) = state.error.lock() {
        *slot = error;
    };
}

/// Starts the sidecar on `port`; the caller holds the child lock, so a
/// concurrent `stop` sees (and kills) whatever this starts.
#[cfg(not(feature = "agents-embedded"))]
fn spawn<R: Runtime>(app: &AppHandle<R>, child: &mut Option<Running>, port: u16) {
    let state = app.state::<McpState>();
    state.port.store(port, Ordering::SeqCst);
    let roots = std::env::join_paths(allowed_roots(app)).unwrap_or_default();
    let spawned = crate::niimath::sidecar_binary("neurovue-mcp").and_then(|program| {
        Command::new(program)
            .env("NEUROVUE_MCP_PORT", port.to_string())
            // Only the preferred port is worth waiting for: a NeuroVue that
            // just quit frees it within seconds; a fallback is either free or not.
            .env(
                "NEUROVUE_MCP_BIND_WAIT_MS",
                if port == preferred_port() {
                    "5000"
                } else {
                    "0"
                },
            )
            .env("NEUROVUE_MCP_ROOTS", roots)
            .env(
                "NEUROVUE_MCP_PIPELINES",
                if cfg!(feature = "pipelines") {
                    "1"
                } else {
                    "0"
                },
            )
            .env("NEUROVUE_PARENT_PID", std::process::id().to_string())
            .env("NEUROVUE_VERSION", app.package_info().version.to_string())
            .spawn()
            .map_err(|error| format!("couldn't start the agent server: {error}"))
    });
    let error = match spawned {
        Ok(process) => {
            *child = Some(process);
            let generation = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
            watch(app.clone(), generation, port);
            None
        }
        Err(error) => {
            eprintln!("NeuroVue: {error}");
            Some(error)
        }
    };
    if let Ok(mut slot) = state.error.lock() {
        *slot = error;
    };
}

/// Notices the server exiting on its own (its port taken, a crash) and tells
/// every window, which then stops trying to reach it.
#[cfg(not(feature = "agents-embedded"))]
fn watch<R: Runtime>(app: AppHandle<R>, generation: u64, port: u16) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(1));
        let state = app.state::<McpState>();
        if state.generation.load(Ordering::SeqCst) != generation {
            return;
        }
        let exited = {
            let Ok(mut child) = state.child.lock() else {
                return;
            };
            let Some(process) = child.as_mut() else {
                return;
            };
            match process.try_wait() {
                Ok(Some(exit)) => {
                    child.take();
                    let busy = exit.code() == Some(EXIT_PORT_BUSY);
                    if busy && port + 1 < preferred_port().saturating_add(PORT_ATTEMPTS) {
                        eprintln!("NeuroVue: agent port {port} is in use; trying {}", port + 1);
                        spawn(&app, &mut child, port + 1);
                        drop(child);
                        let _ = app.emit(STATUS_EVENT, status(&app));
                        return;
                    }
                    Some(exit)
                }
                _ => None,
            }
        };
        if let Some(exit) = exited {
            let message = format!(
                "The agent server stopped ({exit}); port {port} may be in use by another program."
            );
            eprintln!("NeuroVue: {message}");
            if let Ok(mut error) = state.error.lock() {
                *error = Some(message);
            };
            let _ = app.emit(STATUS_EVENT, status(&app));
            return;
        }
    });
}

pub(crate) fn stop<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<McpState>();
    state.generation.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut child) = state.child.lock() {
        // Dropping the server in the app stops it.
        #[cfg(feature = "agents-embedded")]
        drop(child.take());
        #[cfg(not(feature = "agents-embedded"))]
        if let Some(mut process) = child.take() {
            let _ = process.kill();
            let _ = process.wait();
        }
    }
    if let Ok(mut error) = state.error.lock() {
        *error = None;
    };
}

/// The View menu's Allow AI Agents item changed: follow it, save it, tell
/// every window.
pub(crate) fn set_enabled<R: Runtime>(app: &AppHandle<R>, enabled: bool) {
    save_enabled(app, enabled);
    if enabled {
        start(app);
    } else {
        stop(app);
    }
    let _ = app.emit(STATUS_EVENT, status(app));
}

/// Explain what an agent can reach before turning it on (App Review 5.1.2).
/// Non-blocking: menu events run on the main thread.
pub(crate) fn confirm_enable<R: Runtime>(app: &AppHandle<R>) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    let app_handle = app.clone();
    app.dialog()
        .message(
            "Local AI agents (MCP clients such as Claude Desktop or Claude Code) will be able to \
             list and open datasets in your allowed folders, read their metadata, change the \
             view, and capture images of it. NeuroVue sends nothing off this Mac itself, but an \
             agent may pass what it reads to its AI provider. Turn this off any time in View.",
        )
        .title("Allow AI Agents?")
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Allow".into(),
            "Cancel".into(),
        ))
        .show(move |allowed| {
            if !allowed {
                if let Some(item) = allow_agents_item(&app_handle) {
                    let _ = item.set_checked(false);
                }
            }
            set_enabled(&app_handle, allowed);
        });
}

/// View → Agent Folders…: shows the folders agents may open files from, and
/// adds one (through the picker, which the sandbox needs) or resets to the home folder.
pub(crate) fn edit_folders<R: Runtime>(app: &AppHandle<R>) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};
    const ADD: &str = "Add Folder…";
    // An empty list means the home folder, so "Remove All" would widen access.
    const REMOVE_ALL: &str = "Reset to Home Folder";
    let configured = !prefs(app).roots.is_empty();
    let listed: Vec<String> = allowed_roots(app)
        .iter()
        .map(|root| root.display().to_string())
        .collect();
    let default_note = if configured { "" } else { "\n\n(the default)" };
    let app_handle = app.clone();
    app.dialog()
        .message(format!(
            "AI agents may open files in:\n\n{}{default_note}",
            listed.join("\n")
        ))
        .title("Agent Folders")
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            ADD.into(),
            REMOVE_ALL.into(),
            "Done".into(),
        ))
        .show_with_result(move |result| match result {
            MessageDialogResult::Custom(label) if label == ADD => {
                let picker_app = app_handle.clone();
                app_handle.dialog().file().pick_folder(move |folder| {
                    if let Some(path) = folder.and_then(|folder| folder.into_path().ok()) {
                        add_root(&picker_app, path);
                    }
                });
            }
            MessageDialogResult::Custom(label) if label == REMOVE_ALL => {
                set_roots(&app_handle, Vec::new())
            }
            _ => {}
        });
}

fn add_root<R: Runtime>(app: &AppHandle<R>, path: PathBuf) {
    #[cfg(target_os = "macos")]
    crate::bookmarks::remember(crate::bookmarks::AGENT_FOLDERS, &path);
    let mut roots = prefs(app).roots;
    if !roots.contains(&path) {
        roots.push(path);
    }
    set_roots(app, roots);
}

/// Saves `roots` and restarts a running server, which lists them to agents.
fn set_roots<R: Runtime>(app: &AppHandle<R>, roots: Vec<PathBuf>) {
    let enabled = is_enabled(app);
    save(app, McpPrefs { enabled, roots });
    if enabled {
        stop(app);
        start(app);
        let _ = app.emit(STATUS_EVENT, status(app));
    }
}

#[tauri::command]
pub(crate) fn mcp_status(app: AppHandle) -> McpStatus {
    status(&app)
}

/// The real path an agent may open, or why not: `path` must be absolute and
/// resolve, after following symlinks, inside an allowed root. The native
/// pickers skip this; only paths that come from an agent go through it.
#[tauri::command]
pub(crate) fn agent_resolve_path(app: AppHandle, path: String) -> Result<String, String> {
    let path = PathBuf::from(crate::normalize_local_path(&path));
    resolve_in_roots(&path, &allowed_roots(&app)).map(|path| path.display().to_string())
}

pub(crate) fn resolve_in_roots(path: &Path, roots: &[PathBuf]) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err(format!("{} is not an absolute path.", path.display()));
    }
    let real = std::fs::canonicalize(path)
        .map_err(|error| format!("Couldn't open {}: {error}", path.display()))?;
    // Component-wise, so a root /data does not admit /database.
    if roots
        .iter()
        .filter_map(|root| std::fs::canonicalize(root).ok())
        .any(|root| real.starts_with(root))
    {
        return Ok(real);
    }
    let names: Vec<String> = roots
        .iter()
        .map(|root| root.display().to_string())
        .collect();
    Err(format!(
        "{} is outside the folders agents may open ({}); the person can add one in NeuroVue under View > Agent Folders.",
        path.display(),
        names.join(", ")
    ))
}

/// Opens another NeuroVue window that connects to the agent server as tab
/// `tab`. Each window has its own dataset; `open` is a path it opens first
/// (a file dropped on a window that already shows one).
#[tauri::command]
pub(crate) async fn open_viewer_window(
    app: AppHandle,
    tab: String,
    title: Option<String>,
    open: Option<String>,
) -> Result<(), String> {
    if tab.is_empty() || !tab.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("open_viewer_window: the tab id must be letters, digits and dashes".into());
    }
    let label = format!("viewer-{tab}");
    // nv-mcp's client says hello with the id it finds here; the id is checked
    // above, so it needs no escaping.
    let mut init = format!("sessionStorage.setItem('nv-mcp.tab', '{tab}');");
    if let Some(path) = open {
        // A JSON string is a JS string literal, so the path needs no other escaping.
        let path = serde_json::to_string(&path).map_err(|error| error.to_string())?;
        init.push_str(&format!("sessionStorage.setItem('neurovue.open', {path});"));
    }
    WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(PathBuf::from("index.html")))
        .initialization_script(&init)
        .title(title.unwrap_or_else(|| "NeuroVue".into()))
        .inner_size(1280.0, 860.0)
        .min_inner_size(900.0, 640.0)
        // Like the main window (tauri.conf.json): WebKit otherwise suspends a
        // covered or minimized window's JavaScript, and it stops answering.
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .build()
        .map(|_| ())
        .map_err(|error| format!("open_viewer_window: {error}"))
}

/// Brings the calling window to the front, restored if minimized, so the
/// person sees the tab an agent drives; returns its title.
#[tauri::command]
pub(crate) fn focus_window(window: tauri::WebviewWindow) -> Result<String, String> {
    let _ = window.unminimize();
    window
        .show()
        .and_then(|()| window.set_focus())
        .map_err(|error| format!("focus_window: {error}"))?;
    Ok(window.title().unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::resolve_in_roots;
    use std::path::PathBuf;

    #[test]
    fn confines_paths_to_the_roots() {
        let base = std::env::temp_dir().join(format!("neurovue-roots-{}", std::process::id()));
        let root = base.join("data");
        let sibling = base.join("database");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::create_dir_all(&sibling).unwrap();
        std::fs::write(root.join("sub/t1.nii"), b"").unwrap();
        std::fs::write(sibling.join("t1.nii"), b"").unwrap();
        let roots = vec![root.clone()];

        assert!(resolve_in_roots(&root.join("sub/t1.nii"), &roots).is_ok());
        assert!(resolve_in_roots(&root.join("sub/../sub/t1.nii"), &roots).is_ok());
        assert!(resolve_in_roots(&sibling.join("t1.nii"), &roots).is_err());
        assert!(resolve_in_roots(&root.join("../database/t1.nii"), &roots).is_err());
        assert!(resolve_in_roots(&PathBuf::from("data/sub/t1.nii"), &roots).is_err());
        assert!(resolve_in_roots(&root.join("missing.nii"), &roots).is_err());
        #[cfg(unix)]
        {
            let link = root.join("escape");
            std::os::unix::fs::symlink(&sibling, &link).unwrap();
            assert!(resolve_in_roots(&link.join("t1.nii"), &roots).is_err());
        }
        std::fs::remove_dir_all(&base).unwrap();
    }
}
