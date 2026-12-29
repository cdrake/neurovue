use axum::{
    extract::{Path, Query, Request, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{hash_map::DefaultHasher, HashMap, HashSet, VecDeque},
    fs::{self, File},
    hash::{Hash, Hasher},
    io::{Read, Write},
    net::TcpListener,
    path::{Path as FsPath, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::UNIX_EPOCH,
};
use tokio::runtime::Builder;
use tower_http::cors::{AllowOrigin, Any, CorsLayer};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

#[derive(Clone)]
pub struct ServerHandle {
    pub url: String,
    pub port: u16,
    pub volume_count: usize,
    /// Per-launch secret every route sits under, so other local accounts that
    /// can reach 127.0.0.1 can't read the open volumes.
    token: String,
    volumes: VolumeStore,
    dataset_root: Arc<Mutex<Option<PathBuf>>>,
    discovery_stats: Arc<Mutex<DiscoveryStats>>,
    preview_cache: Arc<Mutex<PreviewCache>>,
    decoded_level_cache: Arc<Mutex<DecodedLevelCache>>,
    pyramid_locks: PyramidLocks,
    patch: Arc<Mutex<Option<Value>>>,
    warm_generation: Arc<AtomicU64>,
    warm_progress: Arc<Mutex<WarmProgress>>,
    shutdown: Arc<tokio::sync::Notify>,
}

type VolumeStore = Arc<Mutex<Vec<VolumeEntry>>>;
/// Per-volume build locks keyed by source signature, so different volumes can
/// build their pyramids concurrently while same-volume builds stay serialized.
type PyramidLocks = Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>;

/// Total byte budget for the in-memory rendered-preview cache. Cache keys
/// include client-controlled fields (size, version, region), so without a
/// ceiling a client could grow this without bound; evict oldest-first past it.
/// Overridable via NEUROVUE_PREVIEW_CACHE_BYTES. iOS jetsams far below desktop
/// RAM, so its defaults here and below are a quarter.
const DEFAULT_PREVIEW_CACHE_MAX_BYTES: usize =
    if cfg!(target_os = "ios") { 64 } else { 256 } * 1024 * 1024;

fn preview_cache_max_bytes() -> usize {
    static BYTES: OnceLock<usize> = OnceLock::new();
    *BYTES.get_or_init(|| {
        std::env::var("NEUROVUE_PREVIEW_CACHE_BYTES")
            .ok()
            .and_then(|raw| raw.parse::<usize>().ok())
            .filter(|&bytes| bytes > 0)
            .unwrap_or(DEFAULT_PREVIEW_CACHE_MAX_BYTES)
    })
}

/// Byte-bounded, insertion-ordered (FIFO) cache of rendered preview BMPs.
/// Exposes the subset of the HashMap API the call sites use so they stay
/// unchanged: `get` (read), `insert` (evicts past the budget), and `clear`.
#[derive(Default)]
struct PreviewCache {
    entries: HashMap<String, Vec<u8>>,
    order: VecDeque<String>,
    total_bytes: usize,
}

impl PreviewCache {
    fn get(&self, key: &str) -> Option<&Vec<u8>> {
        self.entries.get(key)
    }

    fn insert(&mut self, key: String, bytes: Vec<u8>) {
        if let Some(previous) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(previous.len());
            if let Some(pos) = self.order.iter().position(|existing| existing == &key) {
                self.order.remove(pos);
            }
        }
        // A single entry larger than the whole budget is never worth caching.
        if bytes.len() > preview_cache_max_bytes() {
            return;
        }
        self.total_bytes += bytes.len();
        self.order.push_back(key.clone());
        self.entries.insert(key, bytes);
        while self.total_bytes > preview_cache_max_bytes() {
            let Some(evicted) = self.order.pop_front() else {
                break;
            };
            if let Some(removed) = self.entries.remove(&evicted) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.len());
            }
        }
    }

    fn clear(&mut self) {
        self.entries.clear();
        self.order.clear();
        self.total_bytes = 0;
    }
}

/// Total byte budget for cached decoded pyramid-level voxel data. This stores
/// decompressed coarse levels only, never full source volumes by default.
const DEFAULT_DECODED_LEVEL_CACHE_BYTES: usize =
    if cfg!(target_os = "ios") { 128 } else { 512 } * 1024 * 1024;

#[derive(Clone)]
struct DecodedNifti {
    header: NiftiHeader,
    data: Vec<u8>,
}

#[derive(Default)]
struct DecodedLevelCache {
    entries: HashMap<String, Arc<DecodedNifti>>,
    order: VecDeque<String>,
    total_bytes: usize,
}

impl DecodedLevelCache {
    fn get(&self, key: &str) -> Option<Arc<DecodedNifti>> {
        self.entries.get(key).cloned()
    }

    fn insert(&mut self, key: String, decoded: Arc<DecodedNifti>) {
        if let Some(previous) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(previous.data.len());
            if let Some(pos) = self.order.iter().position(|existing| existing == &key) {
                self.order.remove(pos);
            }
        }

        let entry_bytes = decoded.data.len();
        if entry_bytes > decoded_level_cache_budget_bytes() {
            return;
        }

        self.total_bytes += entry_bytes;
        self.order.push_back(key.clone());
        self.entries.insert(key, decoded);
        self.evict_to_budget();
    }

    fn clear(&mut self) {
        self.entries.clear();
        self.order.clear();
        self.total_bytes = 0;
    }

    fn evict_to_budget(&mut self) {
        let budget = decoded_level_cache_budget_bytes();
        while self.total_bytes > budget {
            let Some(evicted) = self.order.pop_front() else {
                break;
            };
            if let Some(removed) = self.entries.remove(&evicted) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.data.len());
            }
        }
    }
}

fn decoded_level_cache_budget_bytes() -> usize {
    std::env::var("NEUROVUE_DECODED_LEVEL_CACHE_BYTES")
        .ok()
        .and_then(|raw| raw.parse::<usize>().ok())
        .filter(|&bytes| bytes > 0)
        .unwrap_or(DEFAULT_DECODED_LEVEL_CACHE_BYTES)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WarmProgressSnapshot {
    pub active: bool,
    pub completed: usize,
    pub total: usize,
}

#[derive(Clone)]
pub struct RegisteredVolume {
    pub id: String,
    pub label: String,
}

#[derive(Default)]
struct WarmProgress {
    generation: u64,
    active: bool,
    completed: usize,
    total: usize,
}

impl WarmProgress {
    fn snapshot(&self) -> WarmProgressSnapshot {
        WarmProgressSnapshot {
            active: self.active,
            completed: self.completed,
            total: self.total,
        }
    }
}

#[derive(Clone)]
struct AppState {
    base_url: String,
    volumes: VolumeStore,
    dataset_root: Arc<Mutex<Option<PathBuf>>>,
    discovery_stats: Arc<Mutex<DiscoveryStats>>,
    preview_cache: Arc<Mutex<PreviewCache>>,
    decoded_level_cache: Arc<Mutex<DecodedLevelCache>>,
    pyramid_locks: PyramidLocks,
    patch: Arc<Mutex<Option<Value>>>,
    /// Caps concurrent slice renders so a burst of cold tiles can't each
    /// decode a full volume into memory at once.
    render_semaphore: Arc<tokio::sync::Semaphore>,
}

/// How many slice renders may run concurrently. Each holds a full decoded
/// volume in memory, so keep this well below the worker-thread count.
fn render_permits() -> usize {
    std::thread::available_parallelism()
        .map(|n| (n.get() / 2).clamp(2, 4))
        .unwrap_or(2)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VolumeEntry {
    id: String,
    label: String,
    role: VolumeRole,
    format: String,
    shape: [u16; 3],
    spacing: [f32; 3],
    dtype: String,
    /// "freesurfer": the voxels are codes of FreeSurfer's colour table.
    intent_name: String,
    source_path: Option<PathBuf>,
    #[serde(skip)]
    cache_signature: Option<String>,
    sidecar_paths: Vec<PathBuf>,
    derived_from: Option<String>,
    derivation: Option<VolumeDerivation>,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
enum VolumeRole {
    Source,
    Overlay,
    Derived,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VolumeDerivation {
    operation: String,
    source_path: String,
    output_path: String,
}

#[derive(Deserialize)]
struct SlicePath {
    vol_id: String,
    sig: String,
    axis: String,
    slice: u16,
}

#[derive(Deserialize)]
struct ImagePath {
    vol_id: String,
    sig: String,
    axis: String,
    slice: u16,
    region: String,
    size: String,
    rotation: String,
    quality_format: String,
}

#[derive(Clone, Copy)]
struct ImageRegion {
    x: usize,
    y: usize,
    width: usize,
    height: usize,
}

#[derive(Deserialize)]
struct ImageQuery {
    level: Option<u8>,
    v: Option<String>,
}

#[derive(Deserialize)]
struct LevelPath {
    vol_id: String,
    sig: String,
    level: u8,
}

#[derive(Deserialize)]
struct RawPath {
    vol_id: String,
    sig: String,
}

/// The launch window's server: opens whatever discovery finds (env vars,
/// NeuroFlow's session, developer checkouts).
pub fn spawn_default() -> ServerHandle {
    spawn(discover_volumes())
}

/// A server with no dataset, for a window opened after launch: it must not
/// reopen the dataset the launch window was given.
pub fn spawn_empty() -> ServerHandle {
    spawn(VolumeDiscovery {
        root: None,
        volumes: Vec::new(),
        stats: DiscoveryStats::default(),
    })
}

/// Stops the server's listener and its runtime once the window it serves is
/// gone. Requests already running finish first.
pub fn shutdown(server: &ServerHandle) {
    server.warm_generation.fetch_add(1, Ordering::SeqCst);
    server.shutdown.notify_one();
}

/// A handle on `discovery`'s dataset that no listener serves yet.
fn new_handle(discovery: VolumeDiscovery) -> ServerHandle {
    ServerHandle {
        url: String::new(),
        port: 0,
        token: random_token(),
        volume_count: discovery.volumes.len(),
        volumes: Arc::new(Mutex::new(discovery.volumes)),
        dataset_root: Arc::new(Mutex::new(discovery.root)),
        discovery_stats: Arc::new(Mutex::new(discovery.stats)),
        preview_cache: Arc::new(Mutex::new(PreviewCache::default())),
        decoded_level_cache: Arc::new(Mutex::new(DecodedLevelCache::default())),
        pyramid_locks: Arc::new(Mutex::new(HashMap::new())),
        patch: Arc::new(Mutex::new(None)),
        warm_generation: Arc::new(AtomicU64::new(0)),
        warm_progress: Arc::new(Mutex::new(WarmProgress::default())),
        shutdown: Arc::new(tokio::sync::Notify::new()),
    }
}

fn spawn(discovery: VolumeDiscovery) -> ServerHandle {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind NeuroVue local server");
    let warm_volumes = discovery.volumes.clone();
    let warm_root = discovery.root.clone();
    let server = new_handle(discovery);

    // Warm pyramid levels for the startup dataset (if any) in the background.
    let my_gen = server.warm_generation.load(Ordering::SeqCst);
    spawn_pyramid_warm(
        warm_volumes,
        warm_root,
        server.pyramid_locks.clone(),
        server.warm_generation.clone(),
        server.warm_progress.clone(),
        my_gen,
    );

    serve(listener, server)
}

/// Serves `server`'s dataset on `listener`, and returns the handle with the
/// address it now answers at.
fn serve(listener: TcpListener, server: ServerHandle) -> ServerHandle {
    let addr = listener
        .local_addr()
        .expect("read NeuroVue local server addr");
    listener
        .set_nonblocking(true)
        .expect("set NeuroVue listener nonblocking");

    let base_url = format!("http://{addr}/{}", server.token);
    let shutdown = Arc::new(tokio::sync::Notify::new());
    let state = app_state(&server, base_url.clone());

    let stop = shutdown.clone();
    let server_token = server.token.clone();
    std::thread::spawn(move || {
        let runtime = Builder::new_multi_thread()
            .enable_all()
            .thread_name("neurovue-server")
            .build()
            .expect("build NeuroVue local server runtime");

        runtime.block_on(async move {
            let listener =
                tokio::net::TcpListener::from_std(listener).expect("adopt NeuroVue listener");
            let app = build_router(state, addr.port(), &format!("/{}", server_token));

            let stopped = async move { stop.notified().await };
            if let Err(error) = axum::serve(listener, app)
                .with_graceful_shutdown(stopped)
                .await
            {
                eprintln!("NeuroVue local server stopped: {error}");
            }
        });
    });

    ServerHandle {
        url: base_url,
        port: addr.port(),
        shutdown,
        ..server
    }
}

/// A server listening again, when `server` no longer answers: iOS can take a
/// suspended app's listening socket. It keeps the dataset and, when the port
/// is still free, the address, so the page's URLs stay good.
#[cfg(target_os = "ios")]
pub fn revive(server: &ServerHandle) -> Option<ServerHandle> {
    let address = std::net::SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, server.port));
    if std::net::TcpStream::connect_timeout(&address, std::time::Duration::from_millis(500)).is_ok()
    {
        return None;
    }
    server.shutdown.notify_one();
    let listener = TcpListener::bind(address)
        .or_else(|_| TcpListener::bind("127.0.0.1:0"))
        .ok()?;
    Some(serve(listener, server.clone()))
}

fn random_token() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("NeuroVue server token");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn app_state(server: &ServerHandle, base_url: String) -> AppState {
    AppState {
        base_url,
        volumes: server.volumes.clone(),
        dataset_root: server.dataset_root.clone(),
        discovery_stats: server.discovery_stats.clone(),
        preview_cache: server.preview_cache.clone(),
        decoded_level_cache: server.decoded_level_cache.clone(),
        pyramid_locks: server.pyramid_locks.clone(),
        patch: server.patch.clone(),
        render_semaphore: Arc::new(tokio::sync::Semaphore::new(render_permits())),
    }
}

/// An empty dataset server for `neurovue-web`, which mounts the routes on its
/// own listener beside the UI. URLs are built on `base_url`: "." keeps them
/// relative to the page, so they survive a proxy prefix such as Neurodesk's
/// `/user/<name>/neurovue/`, which the proxy strips. No Host guard: the
/// operator picks the bind address, and a proxy rewrites Host anyway.
#[allow(dead_code)] // only neurovue-web (web/) calls this
pub fn web_router(base_url: String, port: u16) -> (ServerHandle, Router) {
    let server = ServerHandle {
        url: base_url.clone(),
        port,
        ..new_handle(VolumeDiscovery {
            root: None,
            volumes: Vec::new(),
            stats: DiscoveryStats::default(),
        })
    };
    let router = routes().with_state(app_state(&server, base_url));
    (server, router)
}

/// Drops the open dataset in place; the web server's single handle lives on.
#[allow(dead_code)] // only neurovue-web (web/) calls this
pub fn clear_dataset(handle: &ServerHandle) {
    handle.warm_generation.fetch_add(1, Ordering::SeqCst);
    lock_recover(&handle.volumes).clear();
    *lock_recover(&handle.dataset_root) = None;
    *lock_recover(&handle.discovery_stats) = DiscoveryStats::default();
    lock_recover(&handle.preview_cache).clear();
    lock_recover(&handle.decoded_level_cache).clear();
}

fn build_router(state: AppState, port: u16, prefix: &str) -> Router {
    Router::new()
        .nest(prefix, routes())
        .layer(app_cors_layer())
        // Outermost, so a foreign Host is refused before any route runs.
        .layer(middleware::from_fn(move |request, next| {
            require_local_host(port, request, next)
        }))
        .with_state(state)
}

fn routes() -> Router<AppState> {
    Router::new()
        .route("/api", get(api_info))
        .route("/iiif/desktop", get(desktops))
        .route("/iiif/desktop/:desktop_id/manifest", get(desktop_manifest))
        .route("/iiif/desktop/:desktop_id/version", get(desktop_version))
        // Byte-serving and metadata routes carry `:sig` (volume_url_token) so
        // their URLs are distinct per dataset and per file version.
        .route("/volumes/:vol_id/:sig/metadata", get(volume_metadata))
        .route("/volumes/:vol_id/:sig/raw", get(raw_volume))
        .route("/volumes/:vol_id/:sig/raw.nii", get(raw_volume))
        .route("/volumes/:vol_id/:sig/raw.nii.gz", get(raw_volume))
        .route(
            "/volumes/:vol_id/:sig/levels/:level/raw.nii",
            get(raw_level_volume),
        )
        .route(
            "/iiif/image/:vol_id/:sig/:axis/:slice/info.json",
            get(image_info),
        )
        .route(
            "/iiif/image/:vol_id/:sig/:axis/:slice/:region/:size/:rotation/:quality_format",
            get(image_tile),
        )
        .route(
            "/session/correction.patch.json",
            get(read_patch).post(write_patch),
        )
}

/// DNS-rebinding guard. A page on `attacker.example` that rebinds its name to
/// 127.0.0.1 is same-origin with this server, so CORS never applies; only the
/// Host it sends still names the attacker. The webview always addresses the
/// server as `http://127.0.0.1:<port>` (`base_url`), so accept that and the
/// `localhost` spelling and refuse everything else, including no Host at all.
async fn require_local_host(port: u16, request: Request, next: Next) -> Response {
    // HTTP/2 carries the host as the URI authority instead of a Host header.
    let host = match request.headers().get(header::HOST) {
        Some(value) => value.to_str().ok(),
        None => request
            .uri()
            .authority()
            .map(|authority| authority.as_str()),
    };
    if host.is_some_and(|host| is_local_host(host, port)) {
        next.run(request).await
    } else {
        (StatusCode::FORBIDDEN, "forbidden host").into_response()
    }
}

fn is_local_host(host: &str, port: u16) -> bool {
    let Some((name, host_port)) = host.rsplit_once(':') else {
        return false;
    };
    host_port.parse::<u16>().ok() == Some(port)
        && (name == "127.0.0.1" || name.eq_ignore_ascii_case("localhost"))
}

/// Lock a mutex, recovering the guard if another thread poisoned it by panicking
/// while holding it. These locks never wrap panicking work, so the data behind
/// them stays consistent — and degrading to "every volume vanished" on poison is
/// far worse than carrying on.
fn lock_recover<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn dataset_root(handle: &ServerHandle) -> Option<PathBuf> {
    lock_recover(&handle.dataset_root).clone()
}

/// BIDS dataset metadata read from `dataset_description.json`. BIDS defines no
/// guaranteed-unique dataset id, so this is purely informational (the preview
/// cache is still keyed by path); `Name` and the optional `DatasetDOI` are the
/// useful identifiers to surface.
#[derive(Clone, Default)]
pub struct BidsDatasetInfo {
    pub name: Option<String>,
    pub bids_version: Option<String>,
    pub dataset_doi: Option<String>,
}

/// Read `dataset_description.json` at the current dataset root, if present.
pub fn bids_dataset_info(handle: &ServerHandle) -> Option<BidsDatasetInfo> {
    read_bids_dataset_info(&dataset_root(handle)?)
}

fn read_bids_dataset_info(root: &FsPath) -> Option<BidsDatasetInfo> {
    let text = fs::read_to_string(root.join("dataset_description.json")).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    let string_field = |key: &str| {
        value
            .get(key)
            .and_then(Value::as_str)
            .map(|raw| raw.trim().to_string())
            .filter(|trimmed| !trimmed.is_empty())
    };
    Some(BidsDatasetInfo {
        name: string_field("Name"),
        bids_version: string_field("BIDSVersion"),
        dataset_doi: string_field("DatasetDOI"),
    })
}

/// Purgeable, regenerable state (pyramids, previews, staged shares, terminal
/// helpers). The OS may clear it at any time.
static CACHE_ROOT: OnceLock<PathBuf> = OnceLock::new();

/// Set once by neurovue-web to a private per-user directory before serving.
/// The desktop app leaves it unset: its temp dir is already per-user on
/// macOS/Windows, but a Linux server's /tmp is shared across users.
#[allow(dead_code)] // only neurovue-web (web/) calls this
pub fn init_cache_root(path: PathBuf) {
    let _ = CACHE_ROOT.set(path);
}

pub fn cache_root() -> PathBuf {
    CACHE_ROOT
        .get()
        .cloned()
        .unwrap_or_else(|| std::env::temp_dir().join("neurovue"))
}

static DATA_ROOT: OnceLock<PathBuf> = OnceLock::new();

/// Set once from lib.rs `setup` to Tauri's `app_local_data_dir()`, before the
/// server spawns.
pub fn init_data_root(path: PathBuf) {
    // A new install has no such folder, and bookmarks are written straight into it.
    if let Err(error) = std::fs::create_dir_all(&path) {
        eprintln!("NeuroVue: couldn't create {}: {error}", path.display());
    }
    let _ = DATA_ROOT.set(path);
}

/// User work that must survive OS temp purges: niimath derivatives and
/// extracted `.nvb` imports. Falls back to `cache_root()` only when
/// `init_data_root` was never called (unit tests).
pub fn data_root() -> PathBuf {
    DATA_ROOT.get().cloned().unwrap_or_else(cache_root)
}

/// Extracted bundles, redone on every open. iOS backs up the data root and
/// only clears tmp while the app isn't running, so there they live in the
/// cache; macOS purges temp under a running app, so desktop keeps them with
/// user work.
fn imports_dir() -> PathBuf {
    if cfg!(target_os = "ios") {
        cache_root().join("imports")
    } else {
        data_root().join("imports")
    }
}

/// A packaged build's own webview origin, which differs by platform: macOS,
/// iOS and Linux serve from `tauri://localhost`, while Windows and Android
/// serve it over http from `tauri.localhost` (the same split
/// `tauri.conf.json` already makes for `http://ipc.localhost` in
/// `connect-src`). Tauri v1 used the https spelling on Windows; it stays
/// listed because `dangerousUseHttpScheme` and older webviews can still
/// produce it. Dropping one locks that platform out of its own data entirely,
/// so they are asserted in a test rather than left to a manual check on
/// whichever platform the author happened to run.
///
/// Kept apart from the dev and NEUROVUE_ALLOWED_ORIGINS additions so that test
/// asserts on what actually ships: folding the env var in first would let an
/// author who has it set (say, working around a missing origin) see the test
/// pass on a build that is still broken.
fn packaged_origins() -> [&'static str; 3] {
    [
        "tauri://localhost",
        "http://tauri.localhost",
        "https://tauri.localhost",
    ]
}

/// Every origin the server answers: the packaged webview, plus the vite dev
/// URL in development and anything in NEUROVUE_ALLOWED_ORIGINS (comma
/// separated).
fn app_origins() -> Vec<String> {
    let mut origins = packaged_origins().map(str::to_string).to_vec();
    if cfg!(debug_assertions) {
        origins.extend([
            "http://127.0.0.1:5175".to_string(),
            "http://localhost:5175".to_string(),
        ]);
    }
    if let Ok(extra) = std::env::var("NEUROVUE_ALLOWED_ORIGINS") {
        origins.extend(
            extra
                .split(',')
                .map(str::trim)
                .filter(|origin| !origin.is_empty())
                .map(str::to_string),
        );
    }
    origins
}

/// Restricts reads from the local server to the app's own webview. This
/// replaces the previous permissive CORS so an arbitrary web page the user
/// visits can't fetch their local volume data. `<img>` previews still display
/// cross-origin (image display isn't CORS-gated); only fetch-based reads are
/// restricted.
fn app_cors_layer() -> CorsLayer {
    let allowed = app_origins()
        .iter()
        .filter_map(|origin| HeaderValue::from_str(origin).ok())
        .collect::<Vec<_>>();

    CorsLayer::new()
        .allow_origin(AllowOrigin::list(allowed))
        .allow_methods(Any)
        .allow_headers(Any)
}

pub fn working_derivatives_dir() -> PathBuf {
    data_root().join("working-derivatives")
}

pub fn open_dataset_root(handle: &ServerHandle, root: &std::path::Path) -> Result<usize, String> {
    let root = fs::canonicalize(root)
        .map_err(|error| format!("open_dataset_root: {}: {error}", root.display()))?;
    // Accept either a dataset directory or a single NIfTI file (the iOS document
    // picker hands back one file). A file opens as a single-volume dataset rooted
    // at its parent directory.
    let is_file_source = root.is_file() && is_nifti_path(&root);
    if !root.is_dir() && !is_file_source {
        return Err(format!(
            "open_dataset_root: not a directory or NIfTI file: {}",
            root.display()
        ));
    }
    // Directory for cache keys / sidecar sweep / derivatives — a file's parent.
    let dataset_root = if is_file_source {
        root.parent()
            .map(|parent| parent.to_path_buf())
            .unwrap_or_else(|| root.clone())
    } else {
        root.clone()
    };

    let RootDiscovery { mut volumes, stats } = discover_volumes_in_root(&root, max_volume_count());
    if volumes.is_empty() {
        if stats.total_discovered == 0 {
            return Err(format!(
                "open_dataset_root: no .nii or .nii.gz files found under {}",
                root.display()
            ));
        }
        return Err(format!(
            "open_dataset_root: found {} .nii/.nii.gz file(s) under {} but none have a readable NIfTI header (likely empty stubs or unsupported variants)",
            stats.total_discovered,
            root.display()
        ));
    }
    append_working_derivatives(&mut volumes, Some(&dataset_root));
    let volume_count = volumes.len();
    let warm_volumes = volumes.clone();
    let warm_root = Some(dataset_root.clone());

    *lock_recover(&handle.volumes) = volumes;
    *lock_recover(&handle.dataset_root) = Some(dataset_root);
    *lock_recover(&handle.discovery_stats) = stats;
    lock_recover(&handle.preview_cache).clear();
    lock_recover(&handle.decoded_level_cache).clear();

    // Cancel any in-flight warming for the previous dataset, then warm the new one.
    let my_gen = handle.warm_generation.fetch_add(1, Ordering::SeqCst) + 1;
    spawn_pyramid_warm(
        warm_volumes,
        warm_root.clone(),
        handle.pyramid_locks.clone(),
        handle.warm_generation.clone(),
        handle.warm_progress.clone(),
        my_gen,
    );

    // Prune old dataset caches in the background, keeping the one we just opened.
    let keep_segment = dataset_segment(warm_root.as_deref());
    std::thread::spawn(move || sweep_dataset_cache(&keep_segment));

    Ok(volume_count)
}

pub fn volume_count(handle: &ServerHandle) -> usize {
    handle
        .volumes
        .lock()
        .map(|volumes| volumes.len())
        .unwrap_or(handle.volume_count)
}

pub fn warm_progress(handle: &ServerHandle) -> WarmProgressSnapshot {
    lock_recover(&handle.warm_progress).snapshot()
}

pub fn register_derived_volume(
    handle: &ServerHandle,
    source_path: &std::path::Path,
    output_path: &std::path::Path,
    operation: &str,
) -> Result<String, String> {
    let header = read_nifti_header(output_path).ok_or_else(|| {
        format!(
            "register_derived_volume: unreadable NIfTI {}",
            output_path.display()
        )
    })?;
    let output_parent = output_path.parent().unwrap_or_else(|| FsPath::new(""));
    let output_id = volume_id(output_path, output_parent);
    let source_path = fs::canonicalize(source_path).map_err(|error| {
        format!(
            "register_derived_volume: source {}: {error}",
            source_path.display()
        )
    })?;
    let output_path = fs::canonicalize(output_path).map_err(|error| {
        format!(
            "register_derived_volume: output {}: {error}",
            output_path.display()
        )
    })?;
    let mut volumes = lock_recover(&handle.volumes);
    let entry = derived_volume_entry(
        &volumes,
        &output_id,
        &output_path,
        output_parent,
        &source_path,
        operation.to_string(),
        &header,
        "Derived volume",
    );
    let unique_id = entry.id.clone();
    volumes.push(entry);
    Ok(unique_id)
}

/// A derived volume's entry, labelled after (and linked to) its source when that
/// source is registered.
#[allow(clippy::too_many_arguments)]
fn derived_volume_entry(
    volumes: &[VolumeEntry],
    output_id: &str,
    output_path: &FsPath,
    output_parent: &FsPath,
    source_path: &FsPath,
    operation: String,
    header: &NiftiHeader,
    fallback_label: &str,
) -> VolumeEntry {
    let source = volumes.iter().find(|volume| {
        volume
            .source_path
            .as_deref()
            .is_some_and(|path| same_canonical_path(path, source_path))
    });
    let source_label = source.map_or(fallback_label, |volume| &volume.label);
    let unique_id = unique_volume_id(volumes, &format!("derived__{output_id}"));
    let cache_signature = source_cache_signature(&unique_id, output_path, header);
    VolumeEntry {
        label: format!("{source_label} / {operation}"),
        id: unique_id,
        role: VolumeRole::Derived,
        format: "nifti".to_string(),
        shape: header.shape,
        spacing: header.spacing,
        dtype: header.dtype.clone(),
        intent_name: header.intent_name.clone(),
        source_path: Some(output_path.to_path_buf()),
        cache_signature,
        sidecar_paths: find_json_sidecars(output_path, output_parent),
        derived_from: source.map(|volume| volume.id.clone()),
        derivation: Some(VolumeDerivation {
            operation,
            source_path: source_path.display().to_string(),
            output_path: output_path.display().to_string(),
        }),
    }
}

pub fn register_overlay_volume(
    handle: &ServerHandle,
    overlay_path: &std::path::Path,
) -> Result<RegisteredVolume, String> {
    let overlay_path = fs::canonicalize(overlay_path).map_err(|error| {
        format!(
            "register_overlay_volume: {}: {error}",
            overlay_path.display()
        )
    })?;
    if !overlay_path.is_file() || !is_nifti_path(&overlay_path) {
        return Err(format!(
            "register_overlay_volume: not a NIfTI file: {}",
            overlay_path.display()
        ));
    }
    let header = read_nifti_header(&overlay_path).ok_or_else(|| {
        format!(
            "register_overlay_volume: unreadable NIfTI {}",
            overlay_path.display()
        )
    })?;
    let dataset_root = dataset_root(handle);
    let mut volumes = lock_recover(&handle.volumes);

    if let Some(existing) = volumes.iter().find(|volume| {
        volume
            .source_path
            .as_deref()
            .is_some_and(|path| same_canonical_path(path, &overlay_path))
    }) {
        return Ok(RegisteredVolume {
            id: existing.id.clone(),
            label: existing.label.clone(),
        });
    }

    if volumes.len() >= max_volume_count() {
        return Err(format!(
            "register_overlay_volume: volume limit {} reached",
            max_volume_count()
        ));
    }

    let overlay_root = dataset_root
        .as_deref()
        .filter(|root| overlay_path.starts_with(root))
        .or_else(|| overlay_path.parent())
        .unwrap_or_else(|| FsPath::new(""));
    let overlay_id = volume_id(&overlay_path, overlay_root);
    let unique_id = unique_volume_id(&volumes, &format!("overlay__{overlay_id}"));
    let label = overlay_volume_label(&overlay_path, overlay_root, &unique_id);
    let cache_signature = source_cache_signature(&unique_id, &overlay_path, &header);
    let entry = VolumeEntry {
        id: unique_id.clone(),
        label: label.clone(),
        role: VolumeRole::Overlay,
        format: "nifti".to_string(),
        shape: header.shape,
        spacing: header.spacing,
        dtype: header.dtype,
        intent_name: header.intent_name,
        source_path: Some(overlay_path.clone()),
        cache_signature,
        sidecar_paths: find_json_sidecars(&overlay_path, overlay_root),
        derived_from: None,
        derivation: None,
    };

    volumes.push(entry.clone());
    drop(volumes);

    let my_gen = handle.warm_generation.fetch_add(1, Ordering::SeqCst) + 1;
    spawn_pyramid_warm(
        vec![entry],
        dataset_root,
        handle.pyramid_locks.clone(),
        handle.warm_generation.clone(),
        handle.warm_progress.clone(),
        my_gen,
    );

    Ok(RegisteredVolume {
        id: unique_id,
        label,
    })
}

/// A drawing or mesh the frontend staged (`stage_bundle_part`) for a bundle:
/// its bytes live only in the webview, so they arrive ahead of the export.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundlePart {
    pub sha256: String,
    pub kind: String,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub base: Option<String>,
}

/// One saved view (a deck step) to export: its pane (`{document, app,
/// controls}`, bundle.ts `BundlePane`), and the staged PNG (`stage_bundle_part`)
/// shown for it.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleView {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub notes: String,
    /// The focused pane.
    pub pane: Value,
    #[serde(default)]
    pub thumbnail: Option<String>,
    /// The other panes, their layout and sync, when the view has more than one.
    #[serde(default)]
    pub layout: Option<PaneLayout>,
}

/// A view's other viewers (docs/nvbundle-v2.md); `panes` leaves out the focused one.
#[derive(Clone, Debug, Deserialize)]
pub struct PaneLayout {
    pub focus: String,
    pub panes: serde_json::Map<String, Value>,
    pub layout: Value,
    pub sync: Value,
}

impl BundleView {
    pub fn single(pane: Value) -> Self {
        Self {
            title: String::new(),
            notes: String::new(),
            pane,
            thumbnail: None,
            layout: None,
        }
    }
}

fn parts_dir() -> PathBuf {
    cache_root().join("parts")
}

/// Stage a part's bytes under its SHA-256, which the export then names; Rust
/// never takes a path for one. Parts older than an hour are dropped here.
pub fn stage_bundle_part(bytes: &[u8]) -> Result<String, String> {
    let dir = parts_dir();
    fs::create_dir_all(&dir).map_err(|error| format!("stage_bundle_part: {error}"))?;
    for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
        let stale = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .is_ok_and(|modified| modified.elapsed().is_ok_and(|age| age.as_secs() > 3600));
        if stale {
            let _ = fs::remove_file(entry.path());
        }
    }
    let sha = format!("{:x}", Sha256::digest(bytes));
    let dest = dir.join(&sha);
    if dest.is_file() {
        // Restaged: keep it past the next prune.
        let _ = fs::File::options()
            .write(true)
            .open(&dest)
            .and_then(|file| file.set_modified(std::time::SystemTime::now()));
        return Ok(sha);
    }
    // Per call, so two stagings of the same bytes don't share a temp file.
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let call = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let temp = dir.join(format!("{sha}.{call}.partial"));
    fs::write(&temp, bytes)
        .and_then(|()| fs::rename(&temp, &dest))
        .map_err(|error| format!("stage_bundle_part: {error}"))?;
    Ok(sha)
}

/// The staged file behind `part`; refuses kinds a bundle doesn't carry and
/// anything but a bare SHA-256, so a part can't name a path.
fn staged_part(part: &BundlePart) -> Result<PathBuf, String> {
    if !matches!(part.kind.as_str(), "drawing" | "mesh" | "mesh-layer") {
        return Err(format!("export_bundle: unknown part kind {}", part.kind));
    }
    staged_file(&part.sha256, &part.name)
}

fn staged_file(sha256: &str, name: &str) -> Result<PathBuf, String> {
    let is_sha = sha256.len() == 64
        && sha256
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    let path = parts_dir().join(sha256);
    if !is_sha || !path.is_file() {
        return Err(format!("export_bundle: {name} wasn't staged; try again"));
    }
    Ok(path)
}

/// Result of writing a portable `.nvb` to disk.
pub struct BundleExportResult {
    pub bundle_path: String,
    pub volume_count: usize,
    pub total_bytes: u64,
}

/// A cheap (stat-based, no file reads) signature of a share bundle's **data**:
/// the volume set and each source file's identity (path + size + mtime). Used to
/// skip re-staging when the data is unchanged, so re-sharing the same dataset
/// reuses the already-zipped file even after the user has clicked around.
///
/// A single view (crosshair, colormaps, …) is deliberately excluded — it changes on
/// every interaction and would defeat the cache, and for a dataset hand-off the
/// embedded view is only a default the recipient can change. So a cached bundle
/// may carry a slightly stale view; the data (the expensive part) is exact.
/// Its annotations and slide are the exception: content, not a default.
pub fn share_cache_key(
    handle: &ServerHandle,
    volume_ids: &[String],
    parts: &[BundlePart],
    views: &[BundleView],
) -> String {
    let volumes = lock_recover(&handle.volumes);
    let mut hasher = DefaultHasher::new();
    if let [view] = views {
        // A slide bundle is a few KB, so its whole view is content.
        for key in ["annotations", "slide"] {
            view.pane["app"].get(key).map(|a| a.to_string()).hash(&mut hasher);
        }
    } else {
        // A deck's steps are saved snapshots, not the live view: all content.
        for view in views {
            (&view.title, &view.notes, &view.thumbnail).hash(&mut hasher);
            view.pane.to_string().hash(&mut hasher);
        }
    }
    // Staged parts are new files each time, so their content hash is the key.
    for part in parts {
        (&part.id, &part.sha256).hash(&mut hasher);
    }
    for id in volume_ids {
        id.hash(&mut hasher);
        if let Some(source) = volumes
            .iter()
            .find(|volume| &volume.id == id)
            .and_then(|volume| volume.source_path.as_ref())
        {
            source.hash(&mut hasher);
            if let Ok(meta) = fs::metadata(source) {
                meta.len().hash(&mut hasher);
                if let Ok(modified) = meta.modified() {
                    if let Ok(dur) = modified.duration_since(UNIX_EPOCH) {
                        dur.as_nanos().hash(&mut hasher);
                    }
                }
            }
        }
    }
    format!("{:016x}", hasher.finish())
}

/// Keep the staged-share cache bounded: retain the newest `keep` bundles (and
/// their `.sig` sidecars), delete the rest. The dir lives under the OS temp dir
/// (auto-purged), so this just avoids unbounded growth within a long session.
pub fn prune_share_cache(dir: &FsPath, keep: usize) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut bundles: Vec<(std::time::SystemTime, PathBuf)> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "nvb"))
        .filter_map(|path| {
            fs::metadata(&path)
                .and_then(|meta| meta.modified())
                .ok()
                .map(|modified| (modified, path))
        })
        .collect();
    if bundles.len() <= keep {
        return;
    }
    bundles.sort_by(|a, b| b.0.cmp(&a.0)); // newest first
    for (_, path) in bundles.into_iter().skip(keep) {
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("nvb.sig"));
    }
}

/// Export the given volumes (and their JSON sidecars) into a self-describing
/// single-file `.nvb` (a zip) at `dest`, containing `manifest.json` +
/// `data/*`. Each data file gets a cryptographic (SHA-256) content hash recorded
/// in the manifest so a later import can verify integrity. `view` is an opaque
/// view-state blob supplied by the frontend (layers, colormaps, windows, clip
/// planes, …) and is round-tripped verbatim. `created_at` is an ISO-8601
/// timestamp from the caller (kept out of Rust to avoid a time-format dep, and
/// to match the existing `savePatch` convention).
///
/// A single file (vs. a directory) is what makes the bundle AirDrop/share-sheet
/// friendly on iOS and pickable by a file picker. Whole-volume export only for
/// now — the per-volume manifest entry has room for a future `sliceRange` field.
pub fn export_bundle(
    handle: &ServerHandle,
    dest: &FsPath,
    volume_ids: &[String],
    parts: &[BundlePart],
    views: &[BundleView],
    created_at: &str,
) -> Result<BundleExportResult, String> {
    if views.is_empty() {
        return Err("export_bundle: no view to save".to_string());
    }
    // A slide-only bundle (a microscopy view) carries no volumes.
    let has_slide = views.iter().any(|view| pane_slide_url(&view.pane).is_some());
    if has_slide && (views.len() > 1 || !volume_ids.is_empty()) {
        return Err("export_bundle: a slide view travels alone, not in a deck or with volumes".to_string());
    }
    if volume_ids.is_empty() && !has_slide {
        return Err("export_bundle: no volumes selected for export".to_string());
    }

    // Resolve requested ids up front (preserving request order). An unknown id is
    // a real error; a volume with no source file (e.g. a phantom default) is just
    // skipped, so one unexportable volume doesn't abort a whole-dataset share.
    let selected: Vec<VolumeEntry> = {
        let volumes = lock_recover(&handle.volumes);
        let mut out = Vec::with_capacity(volume_ids.len());
        for id in volume_ids {
            let entry = volumes
                .iter()
                .find(|volume| &volume.id == id)
                .ok_or_else(|| format!("export_bundle: unknown volume {id}"))?;
            if entry.source_path.is_some() {
                out.push(entry.clone());
            }
        }
        out
    };
    if selected.is_empty() && !has_slide {
        return Err("export_bundle: none of the selected volumes have a source file".to_string());
    }
    let staged = parts
        .iter()
        .map(|part| Ok((part, staged_part(part)?)))
        .collect::<Result<Vec<_>, String>>()?;
    let thumbnails = views
        .iter()
        .map(|view| {
            view.thumbnail
                .as_deref()
                .map(|sha| staged_file(sha, "A thumbnail"))
                .transpose()
        })
        .collect::<Result<Vec<_>, String>>()?;

    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("export_bundle: create {}: {error}", parent.display()))?;
    }
    // Write beside `dest` and swap in only on success: the sources may live inside
    // an existing (legacy directory) bundle at `dest`, and a failed export must not
    // destroy the previous one. Per call, so two concurrent shares to the same
    // `dest` don't write into one temp file.
    static NEXT_EXPORT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let call = NEXT_EXPORT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mut partial = dest.with_file_name(format!(
        "{}.{call}.partial",
        dest.file_name()
            .map(|name| name.to_string_lossy())
            .unwrap_or_default()
    ));
    // The Mac App Store sandbox grants the picked file alone, nothing beside it.
    #[cfg(target_os = "macos")]
    let staging = match fs::File::create(&partial) {
        Ok(_) => None,
        Err(_) => crate::bookmarks::replacement_dir(dest),
    };
    #[cfg(not(target_os = "macos"))]
    let staging: Option<PathBuf> = None;
    if let Some(dir) = &staging {
        partial = dir.join(partial.file_name().unwrap_or_default());
    }
    let written = write_bundle_zip(
        handle,
        &partial,
        &selected,
        &staged,
        views,
        &thumbnails,
        created_at,
    )
    .and_then(|bytes| {
        // A rename replaces a file, but not a legacy directory bundle.
        if dest.is_dir() {
            fs::remove_dir_all(dest)
                .map_err(|error| format!("export_bundle: replace {}: {error}", dest.display()))?;
        }
        fs::rename(&partial, dest)
            .map_err(|error| format!("export_bundle: finalize {}: {error}", dest.display()))?;
        Ok(bytes)
    });
    if written.is_err() {
        let _ = fs::remove_file(&partial);
    }
    if let Some(dir) = staging {
        let _ = fs::remove_dir_all(dir);
    }
    let total_bytes = written?;

    Ok(BundleExportResult {
        bundle_path: dest.display().to_string(),
        volume_count: selected.len(),
        total_bytes,
    })
}

fn write_bundle_zip(
    handle: &ServerHandle,
    dest: &FsPath,
    selected: &[VolumeEntry],
    parts: &[(&BundlePart, PathBuf)],
    views: &[BundleView],
    thumbnails: &[Option<PathBuf>],
    created_at: &str,
) -> Result<u64, String> {
    let zip_file = File::create(dest)
        .map_err(|error| format!("export_bundle: create {}: {error}", dest.display()))?;
    let mut zip = ZipWriter::new(zip_file);
    // Stored (no deflate): NIfTI volumes are already gzip-compressed, so deflating
    // again just burns CPU. `large_file` enables zip64 for volumes over 4 GB.
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .large_file(true);

    write_bundle_mimetype(&mut zip)?;
    // Thumbnails and views go first, without zip64 extras, the start view's
    // thumbnail first: Quick Look reads it from the head of the file.
    let small = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let mut manifest_views: Vec<Value> = Vec::with_capacity(views.len());
    for (index, (view, thumbnail)) in views.iter().zip(thumbnails).enumerate() {
        let id = format!("v{}", index + 1);
        let thumb = match thumbnail {
            Some(source) => {
                let rel = format!("thumbs/{id}.png");
                add_source_to_zip(&mut zip, source, &rel, small)?;
                Some(rel)
            }
            None => None,
        };
        manifest_views.push(json!({
            "id": id,
            "title": view.title,
            "notes": view.notes,
            "thumbnail": thumb,
        }));
    }
    let mut slides: Vec<Value> = Vec::new();
    for (entry, view) in manifest_views.iter_mut().zip(views) {
        let mut pane = view.pane.clone();
        if let Some(url) = pane_slide_url(&pane).map(str::to_owned) {
            let slide = &mut pane["app"]["slide"];
            slide["resource"] = json!(slide_resource(&mut slides, &url)?);
            if let Some(slide) = slide.as_object_mut() {
                slide.remove("url");
            }
        }
        let saved = match &view.layout {
            Some(layout) => {
                let mut panes = layout.panes.clone();
                panes.insert(layout.focus.clone(), pane);
                json!({ "panes": panes, "layout": layout.layout, "sync": layout.sync, "focus": layout.focus })
            }
            None => single_pane_view(pane),
        };
        let text = serde_json::to_vec_pretty(&saved)
            .map_err(|error| format!("export_bundle: serialize view: {error}"))?;
        let rel = format!("views/{}.json", entry["id"].as_str().unwrap_or_default());
        zip.start_file(&rel, small)
            .and_then(|()| zip.write_all(&text).map_err(Into::into))
            .map_err(|error| format!("export_bundle: zip {rel}: {error}"))?;
        entry["sha256"] = json!(format!("{:x}", Sha256::digest(&text)));
        entry["bytes"] = json!(text.len());
        entry["data"] = json!(rel);
    }

    let mut used_names: HashSet<String> = HashSet::new();
    let mut total_bytes: u64 = 0;
    let mut manifest_volumes: Vec<Value> = Vec::with_capacity(selected.len());

    for entry in selected {
        let source = entry
            .source_path
            .as_ref()
            .expect("source_path presence checked above");
        let rel = format!(
            "data/{}",
            unique_bundle_name(source, &mut used_names, "volume.nii")
        );
        let (bytes, sha) = add_source_to_zip(&mut zip, source, &rel, options)?;
        total_bytes += bytes;

        let mut sidecars: Vec<Value> = Vec::new();
        for sidecar in &entry.sidecar_paths {
            let sc_rel = format!(
                "data/{}",
                unique_bundle_name(sidecar, &mut used_names, "sidecar.json")
            );
            let (sc_bytes, sc_sha) = add_source_to_zip(&mut zip, sidecar, &sc_rel, options)?;
            total_bytes += sc_bytes;
            sidecars.push(json!({
                "name": file_name_or(sidecar, "sidecar.json"),
                "data": sc_rel,
                "sha256": sc_sha,
                "bytes": sc_bytes,
            }));
        }

        manifest_volumes.push(json!({
            "id": entry.id,
            "kind": "volume",
            "role": entry.role,
            "label": entry.label,
            "data": rel,
            "sha256": sha,
            "bytes": bytes,
            "shape": entry.shape,
            "spacing": entry.spacing,
            "dtype": entry.dtype,
            "derivedFrom": entry.derived_from,
            "derivation": entry.derivation,
            "sidecars": sidecars,
        }));
    }

    // Out of data/, which an import opens as a dataset: a drawing there would
    // list as a volume.
    // Steps sharing a mesh (or an unchanged drawing) share its one copy.
    let mut written: HashMap<&str, (String, u64)> = HashMap::new();
    for (part, source) in parts {
        let (rel, bytes) = match written.get(part.sha256.as_str()) {
            Some(copy) => copy.clone(),
            None => {
                let dir = if part.kind == "drawing" {
                    "drawings"
                } else {
                    "meshes"
                };
                let rel = format!(
                    "{dir}/{}",
                    unique_bundle_name(FsPath::new(&part.name), &mut used_names, &part.kind)
                );
                let (bytes, _) = add_source_to_zip(&mut zip, source, &rel, options)?;
                total_bytes += bytes;
                written.insert(&part.sha256, (rel.clone(), bytes));
                (rel, bytes)
            }
        };
        let sha = &part.sha256;
        manifest_volumes.push(json!({
            "id": part.id,
            "kind": part.kind,
            "label": part.name,
            "base": part.base,
            "data": rel,
            "sha256": sha,
            "bytes": bytes,
        }));
    }

    let slides_used = !slides.is_empty();
    manifest_volumes.extend(slides);
    let bids = bids_dataset_info(handle);
    let mut manifest = json!({
        "nvbundle": BUNDLE_FORMAT.to_string(),
        "kind": "dataset-subset",
        "createdAt": created_at,
        "tool": { "name": "NeuroVue", "version": env!("CARGO_PKG_VERSION") },
        "source": {
            "datasetName": bids.as_ref().and_then(|info| info.name.clone()),
            "datasetDoi": bids.as_ref().and_then(|info| info.dataset_doi.clone()),
        },
        "resources": manifest_volumes,
        "views": manifest_views,
        "start": "v1",
    });
    if slides_used {
        manifest["extensionsUsed"] = json!([SLIDES_EXTENSION]);
        manifest["extensionsRequired"] = json!([SLIDES_EXTENSION]);
    }

    let manifest_text = serde_json::to_string_pretty(&manifest)
        .map_err(|error| format!("export_bundle: serialize manifest: {error}"))?;
    zip.start_file("manifest.json", options)
        .map_err(|error| format!("export_bundle: zip manifest.json: {error}"))?;
    zip.write_all(manifest_text.as_bytes())
        .map_err(|error| format!("export_bundle: write manifest.json: {error}"))?;
    let crate_text = serde_json::to_string_pretty(&ro_crate_metadata(&manifest))
        .map_err(|error| format!("export_bundle: serialize RO-Crate: {error}"))?;
    zip.start_file("ro-crate-metadata.json", options)
        .and_then(|()| zip.write_all(crate_text.as_bytes()).map_err(Into::into))
        .map_err(|error| format!("export_bundle: zip ro-crate-metadata.json: {error}"))?;
    zip.finish()
        .map_err(|error| format!("export_bundle: finalize {}: {error}", dest.display()))?;
    Ok(total_bytes)
}

/// RO-Crate 1.2 metadata for a bundle, so every `.nvb` is also an RO-Crate zip
/// that repositories (Zenodo, WorkflowHub, ...) and RO-Crate tools can read.
/// `manifest.json` stays the source of truth; this is a view of it.
fn ro_crate_metadata(manifest: &Value) -> Value {
    let mut ids: HashSet<String> = HashSet::new();
    let mut files: Vec<Value> = Vec::new();
    let mut add = |id: &str, name: &Value, bytes: &Value, sha: &Value| {
        // Steps sharing a mesh or drawing share its one copy.
        if id.is_empty() || !ids.insert(id.to_string()) {
            return;
        }
        let mut file = json!({ "@id": id, "@type": "File" });
        if let Some(name) = name.as_str() {
            file["name"] = json!(name);
        }
        if let Some(bytes) = bytes.as_u64() {
            file["contentSize"] = json!(bytes.to_string());
        }
        if let Some(sha) = sha.as_str() {
            file["sha256"] = json!(sha);
        }
        if id.ends_with(".json") {
            file["encodingFormat"] = json!("application/json");
        } else if id.ends_with(".png") {
            file["encodingFormat"] = json!("image/png");
        }
        files.push(file);
    };
    let none = Value::Null;
    add("manifest.json", &json!("NeuroVue bundle manifest"), &none, &none);
    for resource in manifest["resources"].as_array().into_iter().flatten() {
        // Slides are linked, not carried: a web-based data entity.
        let id = resource["data"].as_str().or(resource["url"].as_str()).unwrap_or_default();
        add(id, &resource["label"], &resource["bytes"], &resource["sha256"]);
        for sidecar in resource["sidecars"].as_array().into_iter().flatten() {
            let id = sidecar["data"].as_str().unwrap_or_default();
            add(id, &sidecar["name"], &sidecar["bytes"], &sidecar["sha256"]);
        }
    }
    for view in manifest["views"].as_array().into_iter().flatten() {
        let id = view["data"].as_str().unwrap_or_default();
        add(id, &view["title"], &view["bytes"], &view["sha256"]);
        add(view["thumbnail"].as_str().unwrap_or_default(), &view["title"], &none, &none);
    }

    let created_at = &manifest["createdAt"];
    let software = "https://github.com/cdrake/neurovue";
    let mut root = json!({
        "@id": "./",
        "@type": "Dataset",
        "name": manifest["source"]["datasetName"].as_str().unwrap_or("NeuroVue bundle"),
        "description": "Volumes and saved views exported from NeuroVue; open the .nvb in NeuroVue to restore them.",
        "datePublished": created_at,
        "hasPart": files.iter().map(|file| json!({ "@id": file["@id"] })).collect::<Vec<_>>(),
    });
    if let Some(doi) = manifest["source"]["datasetDoi"].as_str() {
        let doi = doi.trim_start_matches("doi:");
        let url = if doi.starts_with("http") {
            doi.to_string()
        } else {
            format!("https://doi.org/{doi}")
        };
        root["isBasedOn"] = json!({ "@id": url });
    }
    let mut graph = vec![
        json!({
            "@id": "ro-crate-metadata.json",
            "@type": "CreativeWork",
            "about": { "@id": "./" },
            "conformsTo": { "@id": "https://w3id.org/ro/crate/1.2" },
        }),
        root,
        json!({
            "@id": software,
            "@type": "SoftwareApplication",
            "name": manifest["tool"]["name"],
            "version": manifest["tool"]["version"],
            "url": software,
        }),
        json!({
            "@id": "#export",
            "@type": "CreateAction",
            "name": "Export NeuroVue bundle",
            "endTime": created_at,
            "instrument": { "@id": software },
            "result": { "@id": "./" },
        }),
    ];
    graph.extend(files);
    json!({ "@context": "https://w3id.org/ro/crate/1.2/context", "@graph": graph })
}

/// Slides are linked by URL, not carried, so a reader without this extension
/// must refuse the bundle rather than open it empty.
const SLIDES_EXTENSION: &str = "NV_slides";
const KNOWN_EXTENSIONS: [&str; 1] = [SLIDES_EXTENSION];

fn pane_slide_url(pane: &Value) -> Option<&str> {
    pane["app"]["slide"]["url"].as_str()
}

/// Opening a bundle fetches its slides, so only https URLs with a host travel.
fn is_https_url(url: &str) -> bool {
    let Some(rest) = url.get(..8).filter(|scheme| scheme.eq_ignore_ascii_case("https://")) else {
        return false;
    };
    let authority = url[rest.len()..].split(['/', '?', '#']).next().unwrap_or_default();
    // An IPv6 literal keeps its colons inside the brackets.
    let (host, port) = match authority.strip_prefix('[') {
        Some(inner) => match inner.split_once(']') {
            Some((host, tail)) => (host, tail.strip_prefix(':')),
            None => return false,
        },
        None => match authority.split_once(':') {
            Some((host, port)) => (host, Some(port)),
            None => (authority, None),
        },
    };
    !host.is_empty()
        && !authority.contains('@')
        && !url.contains(char::is_whitespace)
        && port.is_none_or(|port| port.parse::<u16>().is_ok())
}

/// The id of `url`'s slide resource, added on first use.
fn slide_resource(slides: &mut Vec<Value>, url: &str) -> Result<String, String> {
    if !is_https_url(url) {
        return Err(format!("export_bundle: a slide must be an https URL, not {url}"));
    }
    if let Some(slide) = slides.iter().find(|slide| slide["url"] == url) {
        return Ok(slide["id"].as_str().unwrap_or_default().to_string());
    }
    let id = format!("slide{}", slides.len() + 1);
    slides.push(json!({ "id": id, "kind": "slide", "url": url }));
    Ok(id)
}

/// The bundle format's major version; it changes only when older readers would
/// misread a bundle. Additive fields don't bump it.
const BUNDLE_FORMAT: u64 = 2;
/// Far above a real deck's volumes, meshes, views and thumbnails.
const MAX_BUNDLE_ENTRIES: usize = 10_000;
/// The views and thumbnails read_bundle inlines in its reply, every copy counted.
const MAX_BUNDLE_INLINE_BYTES: u64 = 64 * 1024 * 1024;
const BUNDLE_MIME: &str = "application/vnd.neurovue.bundle+zip";
const MAIN_VIEW: &str = "main";

/// The first entry, uncompressed and without extra fields, so its content sits
/// at byte 38 where `file` and other sniffers look (the ODF/EPUB convention).
fn write_bundle_mimetype(zip: &mut ZipWriter<File>) -> Result<(), String> {
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    zip.start_file("mimetype", options)
        .and_then(|()| zip.write_all(BUNDLE_MIME.as_bytes()).map_err(Into::into))
        .map_err(|error| format!("bundle: zip mimetype: {error}"))
}

/// A saved view of one viewer.
fn single_pane_view(pane: Value) -> Value {
    json!({ "panes": { MAIN_VIEW: pane }, "focus": MAIN_VIEW })
}

/// A pane over `volumes` (NVDocument volumes, `url` = volume id): the first is
/// the base and the rest overlays, with no camera or crosshair.
pub(crate) fn layers_pane(volumes: Vec<Value>, clip_planes: Vec<Value>, view_mode: &str) -> Value {
    let ids: Vec<&Value> = volumes.iter().map(|volume| &volume["url"]).collect();
    json!({
        "document": { "volumes": volumes },
        "app": {
            "layers": { "base": ids.first(), "overlays": ids.get(1..), "atlas": null },
            "viewMode": view_mode,
            "clipPlanes": clip_planes,
            "crosshairMm": null,
        },
    })
}

/// A pane's layer ids: base, overlays, atlas (bundle.ts `bundleViewVolumeIds`).
pub(crate) fn pane_layer_ids(pane: &Value) -> Vec<&str> {
    let layers = &pane["app"]["layers"];
    std::iter::once(&layers["base"])
        .chain(layers["overlays"].as_array().into_iter().flatten())
        .chain(std::iter::once(&layers["atlas"]))
        .filter_map(Value::as_str)
        .collect()
}

/// Refuse a manifest this build would misread: another format version (v1 bundles predate any
/// users, so there's no migration) or a required extension it lacks.
fn check_manifest(manifest: &Value) -> Result<(), String> {
    let major = manifest["nvbundle"]
        .as_str()
        .and_then(|version| version.split('.').next()?.parse::<u64>().ok())
        .ok_or("This file is not a NeuroVue bundle.")?;
    if major > BUNDLE_FORMAT {
        return Err(format!(
            "This bundle was made by a newer NeuroVue (format {major}). Update NeuroVue to open it."
        ));
    }
    if major < BUNDLE_FORMAT {
        return Err(format!(
            "This bundle uses an old format ({major}) that NeuroVue no longer opens."
        ));
    }
    let missing: Vec<&str> = manifest["extensionsRequired"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|name| !KNOWN_EXTENSIONS.contains(name))
        .collect();
    if !missing.is_empty() {
        return Err(format!(
            "This bundle needs features this NeuroVue doesn't have: {}.",
            missing.join(", ")
        ));
    }
    let resources: Vec<&Value> = manifest["resources"]
        .as_array()
        .ok_or("This bundle was made by a pre-release NeuroVue and can't be opened.")?
        .iter()
        .collect();
    let step_count = manifest["views"].as_array().map_or(0, Vec::len);
    if resources.len() + step_count > MAX_BUNDLE_ENTRIES {
        return Err("This bundle holds too many files to open.".to_string());
    }
    // Every file the bundle names must sit inside it, or the import would read
    // a local file in its place.
    let sidecars = resources
        .iter()
        .flat_map(|resource| resource["sidecars"].as_array().into_iter().flatten());
    let steps = manifest["views"].as_array().into_iter().flatten();
    if resources
        .iter()
        .copied()
        .chain(sidecars)
        .map(|entry| &entry["data"])
        .chain(steps.flat_map(|step| [&step["data"], &step["thumbnail"]]))
        .filter_map(Value::as_str)
        .any(escapes_bundle)
    {
        return Err("This bundle names a file outside itself, so NeuroVue won't open it.".to_string());
    }
    let slides: Vec<&&Value> = resources.iter().filter(|resource| resource["kind"] == "slide").collect();
    if slides.iter().any(|slide| !slide["url"].as_str().is_some_and(is_https_url)) {
        return Err("This bundle links a slide by a URL other than https.".to_string());
    }
    let views = manifest["views"].as_array().map_or(1, Vec::len);
    if !slides.is_empty() && (slides.len() > 1 || views > 1 || resources.len() > 1) {
        return Err("This bundle mixes a slide with other views, which NeuroVue doesn't open.".to_string());
    }
    Ok(())
}

/// A drawing made on another device (the iPad's draw tool), as a bundle of one
/// label map that names the volume it was drawn on: `base` is that volume's
/// `{ id, sha256, label }` from the bundle it arrived in, so the Mac that sent
/// it can find the original and lay the drawing over it.
pub fn export_drawing_bundle(
    dest: &FsPath,
    drawing: &[u8],
    base: &Value,
    created_at: &str,
) -> Result<(), String> {
    let base_id = base["id"].as_str().unwrap_or_default();
    let base_label = base["label"].as_str().unwrap_or("the volume");
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("export_drawing_bundle: {}: {error}", parent.display()))?;
    }
    let zip_file = File::create(dest)
        .map_err(|error| format!("export_drawing_bundle: {}: {error}", dest.display()))?;
    let mut zip = ZipWriter::new(zip_file);
    // Unlike a volume, an uncompressed label map is mostly zeros.
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    write_bundle_mimetype(&mut zip)?;
    let data = "data/drawing.nii";
    let manifest = json!({
        "nvbundle": BUNDLE_FORMAT.to_string(),
        "kind": "drawing",
        "createdAt": created_at,
        "tool": { "name": "NeuroVue", "version": env!("CARGO_PKG_VERSION") },
        "base": base,
        "resources": [{
            "id": "drawing",
            "kind": "drawing",
            "role": "drawing",
            "label": format!("Drawing on {base_label}"),
            "data": data,
            "sha256": format!("{:x}", Sha256::digest(drawing)),
            "bytes": drawing.len(),
            "derivedFrom": base_id,
            "derivation": "drawing",
        }],
    });
    let manifest_text = serde_json::to_string_pretty(&manifest)
        .map_err(|error| format!("export_drawing_bundle: manifest: {error}"))?;
    for (name, bytes) in [(data, drawing), ("manifest.json", manifest_text.as_bytes())] {
        zip.start_file(name, options)
            .and_then(|()| zip.write_all(bytes).map_err(Into::into))
            .map_err(|error| format!("export_drawing_bundle: {name}: {error}"))?;
    }
    zip.finish()
        .map_err(|error| format!("export_drawing_bundle: {}: {error}", dest.display()))?;
    Ok(())
}

/// Lays a returned drawing (`drawing`, a NIfTI label map from a drawing
/// bundle) over the volume it was drawn on, as a volume derived from it. The
/// base must be the very file sent: same id in this dataset, same bytes.
/// Returns the new volume's id and where its ink is; the error is a sentence
/// for the status line.
pub fn attach_drawing(
    handle: &ServerHandle,
    drawing: &FsPath,
    base_id: &str,
    base_sha256: &str,
    base_label: &str,
) -> Result<AttachedDrawing, String> {
    let source = lock_recover(&handle.volumes)
        .iter()
        .find(|volume| volume.id == base_id)
        .and_then(|volume| volume.source_path.clone())
        .ok_or_else(|| {
            format!("Open the dataset with {base_label} to add the drawing made on it.")
        })?;
    let actual = sha256_file(&source)
        .map_err(|error| format!("attach_drawing: {}: {error}", source.display()))?;
    if actual != base_sha256 {
        return Err(format!(
            "The drawing was made on a different copy of {base_label}, so it isn't added."
        ));
    }

    // Kept with other user work, since the received bundle is a temp extraction.
    let dir = data_root().join("drawings");
    fs::create_dir_all(&dir)
        .map_err(|error| format!("attach_drawing: {}: {error}", dir.display()))?;
    let stem = strip_nifti_file_suffix(
        source
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("volume"),
    );
    let dest = (1..)
        .map(|n| match n {
            1 => dir.join(format!("{stem}_drawing.nii")),
            n => dir.join(format!("{stem}_drawing_{n}.nii")),
        })
        .find(|path| !path.exists())
        .expect("an unused name");
    let bytes = drawing_on_base_grid(drawing, &source)
        .map_err(|why| format!("The drawing doesn't fit {base_label}: {why}."))?;
    fs::write(&dest, &bytes)
        .map_err(|error| format!("attach_drawing: {}: {error}", dest.display()))?;
    let id = register_derived_volume(handle, &source, &dest, "drawing")?;
    Ok(AttachedDrawing {
        id,
        focus_mm: drawing_focus_mm(&bytes),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachedDrawing {
    id: String,
    /// Where to look so the drawing shows: the received view may be on any slice.
    focus_mm: Option<[f64; 3]>,
}

/// The busiest slice along each axis of a uint8 label map, in world mm: a
/// point every 2D view of it shows ink on. None when nothing is drawn.
fn drawing_focus_mm(nifti: &[u8]) -> Option<[f64; 3]> {
    let header: &[u8; 348] = nifti.get(..348)?.try_into().ok()?;
    let parsed = parse_nifti_header(header)?;
    if parsed.bitpix != 8 {
        return None;
    }
    let [nx, ny, nz] = parsed.shape.map(usize::from);
    let voxels = nifti.get(parsed.vox_offset..parsed.vox_offset + nx * ny * nz)?;
    let mut counts = [vec![0usize; nx], vec![0usize; ny], vec![0usize; nz]];
    for (i, _) in voxels.iter().enumerate().filter(|(_, &v)| v != 0) {
        counts[0][i % nx] += 1;
        counts[1][(i / nx) % ny] += 1;
        counts[2][i / (nx * ny)] += 1;
    }
    let busiest = |c: &[usize]| {
        c.iter()
            .enumerate()
            .max_by_key(|(_, &n)| n)
            .filter(|(_, &n)| n > 0)
            .map(|(i, _)| i as f64)
    };
    let voxel = [
        busiest(&counts[0])?,
        busiest(&counts[1])?,
        busiest(&counts[2])?,
    ];
    let affine = nifti_affine(header);
    Some(affine.map(|row| row[0] * voxel[0] + row[1] * voxel[1] + row[2] * voxel[2] + row[3]))
}

/// The drawing on `base`'s grid: as it came when drawn on the base itself, or
/// padded out to it when drawn on a block cut from it (a whole-voxel offset
/// along the same axes, found from the two affines).
fn drawing_on_base_grid(drawing: &FsPath, base: &FsPath) -> Result<Vec<u8>, String> {
    let (header, bytes) = read_nifti_file(drawing).ok_or("it isn't a readable NIfTI")?;
    let base_header = peek_nifti_header_bytes(base).ok_or("the volume can't be read")?;
    let base_dims = parse_nifti_header(&base_header)
        .ok_or("the volume can't be read")?
        .shape
        .map(usize::from);
    let dims = header.shape.map(usize::from);
    if dims == base_dims {
        return Ok(bytes);
    }
    if header.bitpix != 8 {
        return Err("it isn't a label map".into());
    }
    let drawing_header: [u8; 348] = bytes[..348].try_into().expect("read_nifti_file checks 348");
    let start = block_start(&nifti_affine(&base_header), &nifti_affine(&drawing_header))
        .filter(|start| (0..3).all(|axis| start[axis] + dims[axis] <= base_dims[axis]))
        .ok_or("it was drawn on a different grid")?;
    let voxels = bytes
        .get(header.vox_offset..header.vox_offset + dims.iter().product::<usize>())
        .ok_or("it is shorter than its header says")?;

    let le = header_is_little_endian(&base_header);
    let mut out_header = base_header;
    put_header_i16(&mut out_header, 40, 3, le); // dim[0]: one 3D frame
    for offset in [48, 50, 52, 54] {
        put_header_i16(&mut out_header, offset, 1, le);
    }
    put_header_i16(&mut out_header, 70, 2, le); // datatype: uint8
    put_header_i16(&mut out_header, 72, 8, le); // bitpix
    put_header_f32(&mut out_header, 108, 352.0, le);
    put_header_f32(&mut out_header, 112, 1.0, le);
    put_header_f32(&mut out_header, 116, 0.0, le);
    let mut out = vec![0u8; 352 + base_dims.iter().product::<usize>()];
    out[..348].copy_from_slice(&out_header);
    for z in 0..dims[2] {
        for y in 0..dims[1] {
            let from = (z * dims[1] + y) * dims[0];
            let to = 352 + ((start[2] + z) * base_dims[1] + start[1] + y) * base_dims[0] + start[0];
            out[to..to + dims[0]].copy_from_slice(&voxels[from..from + dims[0]]);
        }
    }
    Ok(out)
}

/// Where a block's voxel (0,0,0) sits in its source's voxels: None unless the
/// block shares the source's axes and spacing and starts on a whole voxel.
fn block_start(source: &[[f64; 4]; 3], block: &[[f64; 4]; 3]) -> Option<[usize; 3]> {
    // f32 header fields carry ~1e-6 relative error.
    const TOLERANCE: f64 = 1e-3;
    if (0..3).any(|r| (0..3).any(|c| (source[r][c] - block[r][c]).abs() > TOLERANCE)) {
        return None;
    }
    let inverse = invert_3x3(source.map(|row| [row[0], row[1], row[2]]))?;
    let shift = [0, 1, 2].map(|r| block[r][3] - source[r][3]);
    let mut start = [0; 3];
    for axis in 0..3 {
        let voxel = (0..3).map(|c| inverse[axis][c] * shift[c]).sum::<f64>();
        let whole = voxel.round();
        if whole < 0.0 || (voxel - whole).abs() > 0.01 {
            return None;
        }
        start[axis] = whole as usize;
    }
    Some(start)
}

/// Cuts the part of a volume inside `corners_mm` (a block's corners in the
/// viewer's world mm) out of its full-resolution source as a new NIfTI, keeping
/// its data type and every frame, and adds it as a volume derived from it. The
/// corners may come from any pyramid level: they are mapped through the
/// source's own affine. Returns the new volume's id; the error is a sentence
/// for the status line.
pub fn crop_block(
    handle: &ServerHandle,
    vol_id: &str,
    corners_mm: &[[f64; 3]],
) -> Result<String, String> {
    let (source, label) = lock_recover(&handle.volumes)
        .iter()
        .find(|volume| volume.id == vol_id)
        .and_then(|volume| Some((volume.source_path.clone()?, volume.label.clone())))
        .ok_or_else(|| "That volume isn't open any more.".to_string())?;
    let (header, bytes) = read_nifti_file(&source)
        .ok_or_else(|| format!("Couldn't read {label} to cut the block from it."))?;
    let source_header: [u8; 348] = bytes
        .get(..348)
        .and_then(|head| head.try_into().ok())
        .ok_or_else(|| format!("Couldn't read {label} to cut the block from it."))?;
    let dims = header.shape.map(usize::from);
    let (start, size) = block_voxel_box(&nifti_affine(&source_header), corners_mm, dims)
        .ok_or_else(|| format!("The block lies outside {label}."))?;
    let voxel_bytes = usize::try_from(header.bitpix)
        .ok()
        .filter(|bits| *bits > 0 && bits % 8 == 0)
        .map(|bits| bits / 8)
        .ok_or_else(|| format!("{label} stores bits, which a block can't be cut from."))?;
    let frames = nifti_frame_count(&source_header).unwrap_or(1);
    let data = bytes
        .get(header.vox_offset..)
        .ok_or_else(|| format!("{label} is shorter than its header says."))?;
    let frame_len = dims[0] * dims[1] * dims[2] * voxel_bytes;
    let row_len = size[0] * voxel_bytes;

    let le = header.little_endian;
    let mut block_header = source_header;
    for (axis, length) in size.iter().enumerate() {
        put_header_i16(&mut block_header, 42 + 2 * axis, *length as i16, le);
    }
    put_header_f32(&mut block_header, 108, 352.0, le);
    reposition_nifti_grid(&mut block_header, start.map(|voxel| voxel as f64), 1.0);

    let mut out = Vec::with_capacity(352 + row_len * size[1] * size[2] * frames);
    out.extend_from_slice(&block_header);
    out.extend_from_slice(&[0, 0, 0, 0]);
    for frame in 0..frames {
        for z in start[2]..start[2] + size[2] {
            for y in start[1]..start[1] + size[1] {
                let offset =
                    frame * frame_len + ((z * dims[1] + y) * dims[0] + start[0]) * voxel_bytes;
                let row = data
                    .get(offset..offset + row_len)
                    .ok_or_else(|| format!("{label} is shorter than its header says."))?;
                out.extend_from_slice(row);
            }
        }
    }

    // Kept with other user work, like drawings, so a block can be reopened.
    let dir = data_root().join("blocks");
    fs::create_dir_all(&dir).map_err(|error| format!("crop_block: {}: {error}", dir.display()))?;
    let stem = strip_nifti_file_suffix(
        source
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("volume"),
    );
    // The hash keeps same-named scans from overwriting each other's blocks.
    let source_hash = stable_path_hash(&source);
    let dest = dir.join(format!(
        "{stem}_{source_hash:016x}_block_{}-{}-{}_{}x{}x{}.nii",
        start[0], start[1], start[2], size[0], size[1], size[2]
    ));
    // The same block again: show the one already open.
    let existing = lock_recover(&handle.volumes)
        .iter()
        .find(|volume| {
            volume
                .source_path
                .as_deref()
                .is_some_and(|path| same_canonical_path(path, &dest))
        })
        .map(|volume| volume.id.clone());
    if let Some(id) = existing {
        return Ok(id);
    }
    let temp = dest.with_extension(format!("nii.tmp.{}", std::process::id()));
    fs::write(&temp, &out)
        .and_then(|()| fs::rename(&temp, &dest))
        .map_err(|error| format!("crop_block: {}: {error}", dest.display()))?;
    let id = register_derived_volume(handle, &source, &dest, "block")?;
    // "/ block" alone can't tell several blocks of one volume apart.
    if let Some(volume) = lock_recover(&handle.volumes)
        .iter_mut()
        .find(|volume| volume.id == id)
    {
        let end = |axis: usize| start[axis] + size[axis] - 1;
        volume.label = format!(
            "{label} / block {}–{}, {}–{}, {}–{}",
            start[0],
            end(0),
            start[1],
            end(1),
            start[2],
            end(2)
        );
    }
    Ok(id)
}

/// The voxel box of a volume (`start`, `size`) covering the given world-mm
/// corners, through `affine` (voxel to mm). Corners on voxel edges pick out
/// whole voxels, so adjacent blocks tile without overlap. None when the box
/// misses the volume.
fn block_voxel_box(
    affine: &[[f64; 4]; 3],
    corners_mm: &[[f64; 3]],
    dims: [usize; 3],
) -> Option<([usize; 3], [usize; 3])> {
    let inverse = invert_3x3([
        [affine[0][0], affine[0][1], affine[0][2]],
        [affine[1][0], affine[1][1], affine[1][2]],
        [affine[2][0], affine[2][1], affine[2][2]],
    ])?;
    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    for corner in corners_mm {
        let offset = [
            corner[0] - affine[0][3],
            corner[1] - affine[1][3],
            corner[2] - affine[2][3],
        ];
        for axis in 0..3 {
            let voxel = (0..3).map(|c| inverse[axis][c] * offset[c]).sum::<f64>();
            low[axis] = low[axis].min(voxel);
            high[axis] = high[axis].max(voxel);
        }
    }
    let mut start = [0; 3];
    let mut size = [0; 3];
    for axis in 0..3 {
        // Voxel i spans [i - 0.5, i + 0.5); the epsilon absorbs float error at
        // an exact edge.
        let first = (low[axis] + 0.5 + 1e-4).floor().max(0.0);
        let end = (high[axis] + 0.5 + 1e-4).floor().min(dims[axis] as f64);
        if !first.is_finite() || !end.is_finite() || end <= first {
            return None;
        }
        start[axis] = first as usize;
        size[axis] = (end - first) as usize;
    }
    Some((start, size))
}

fn invert_3x3(m: [[f64; 3]; 3]) -> Option<[[f64; 3]; 3]> {
    let cofactor =
        |r0: usize, r1: usize, c0: usize, c1: usize| m[r0][c0] * m[r1][c1] - m[r0][c1] * m[r1][c0];
    let det = m[0][0] * cofactor(1, 2, 1, 2) - m[0][1] * cofactor(1, 2, 0, 2)
        + m[0][2] * cofactor(1, 2, 0, 1);
    if det.abs() < 1e-12 {
        return None;
    }
    Some([
        [
            cofactor(1, 2, 1, 2) / det,
            -cofactor(0, 2, 1, 2) / det,
            cofactor(0, 1, 1, 2) / det,
        ],
        [
            -cofactor(1, 2, 0, 2) / det,
            cofactor(0, 2, 0, 2) / det,
            -cofactor(0, 1, 0, 2) / det,
        ],
        [
            cofactor(1, 2, 0, 1) / det,
            -cofactor(0, 2, 0, 1) / det,
            cofactor(0, 1, 0, 1) / det,
        ],
    ])
}

/// Stream `source` into the bundle zip under a unique `data/<name>` entry,
/// hashing as it goes. Returns the entry path, byte count, and SHA-256 — so the
/// file is read exactly once for both the archive and its integrity hash.
fn add_source_to_zip(
    zip: &mut ZipWriter<File>,
    source: &FsPath,
    entry: &str,
    options: SimpleFileOptions,
) -> Result<(u64, String), String> {
    zip.start_file(entry, options)
        .map_err(|error| format!("export_bundle: zip {entry}: {error}"))?;

    let mut file = File::open(source)
        .map_err(|error| format!("export_bundle: open {}: {error}", source.display()))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 1 << 16];
    let mut total: u64 = 0;
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("export_bundle: read {}: {error}", source.display()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        zip.write_all(&buffer[..read])
            .map_err(|error| format!("export_bundle: write {entry}: {error}"))?;
        total += read as u64;
    }
    Ok((total, format!("{:x}", hasher.finalize())))
}

/// Stream a file through SHA-256 without holding it in memory (volumes are big).
fn sha256_file(path: &FsPath) -> std::io::Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 1 << 16];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Pick a file name for the bundle's `data/` dir that hasn't been used yet,
/// disambiguating collisions (e.g. two `sub-01_T1w.json` sidecars) with a
/// numeric prefix so nothing silently overwrites.
fn unique_bundle_name(source: &FsPath, used: &mut HashSet<String>, fallback: &str) -> String {
    let base = file_name_or(source, fallback);
    if used.insert(base.clone()) {
        return base;
    }
    let mut counter = 1usize;
    loop {
        let candidate = format!("{counter}-{base}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
        counter += 1;
    }
}

fn file_name_or(path: &FsPath, fallback: &str) -> String {
    path.file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(fallback)
        .to_string()
}

/// Copy `reader` into `writer`, decrementing `budget` by the bytes written and
/// aborting if it would exceed — the extraction cap that stops a zip bomb from
/// filling the disk.
fn copy_within_budget<R: Read, W: Write>(
    reader: &mut R,
    writer: &mut W,
    budget: &mut u64,
) -> std::io::Result<()> {
    let mut buffer = [0u8; 1 << 16];
    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        let read = read as u64;
        if read > *budget {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "bundle exceeds the extraction size limit (possible zip bomb)",
            ));
        }
        *budget -= read;
        writer.write_all(&buffer[..read as usize])?;
    }
    Ok(())
}

/// Extract a single-file `.nvb` (zip) into a fresh cache directory,
/// returning the extraction root (which holds `manifest.json` + `data/`).
/// `enclosed_name` drops any entry that would escape the directory (path
/// traversal), so a hostile archive can't write outside the cache.
fn extract_bundle_zip(zip_path: &FsPath) -> Result<PathBuf, String> {
    let file = File::open(zip_path)
        .map_err(|error| format!("read_bundle: open {}: {error}", zip_path.display()))?;
    let mut archive = ZipArchive::new(file).map_err(|error| {
        format!(
            "read_bundle: {} is not a valid bundle: {error}",
            zip_path.display()
        )
    })?;

    // Each entry is a file on disk; the byte budget alone lets millions of empty ones through.
    if archive.len() > MAX_BUNDLE_ENTRIES {
        return Err("read_bundle: this bundle holds too many files to open.".to_string());
    }
    let imports_dir = imports_dir();
    let out_root = imports_dir.join(bundle_import_dir_name(zip_path));
    // The name is a single sanitized segment, so this always holds; check anyway
    // before a recursive delete.
    if out_root.parent() != Some(imports_dir.as_path()) {
        return Err(format!(
            "read_bundle: refusing to extract to {}",
            out_root.display()
        ));
    }
    let _ = fs::remove_dir_all(&out_root);
    fs::create_dir_all(&out_root)
        .map_err(|error| format!("read_bundle: create {}: {error}", out_root.display()))?;

    // Zip-bomb guard: our bundles are Stored (extracted ≈ archive size), so cap
    // total extraction at 50× the archive (with a floor) — comfortably above any
    // real bundle, far below a bomb's 1000×+ inflation.
    let archive_size = fs::metadata(zip_path).map(|meta| meta.len()).unwrap_or(0);
    let mut budget: u64 = archive_size.saturating_mul(50).max(256 * 1024 * 1024);

    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|error| format!("read_bundle: read entry {index}: {error}"))?;
        let Some(rel) = entry.enclosed_name() else {
            continue;
        };
        let out_path = out_root.join(&rel);
        if entry.is_dir() {
            let _ = fs::create_dir_all(&out_path);
            continue;
        }
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("read_bundle: create {}: {error}", parent.display()))?;
        }
        let mut out_file = File::create(&out_path)
            .map_err(|error| format!("read_bundle: write {}: {error}", out_path.display()))?;
        copy_within_budget(&mut entry, &mut out_file, &mut budget)
            .map_err(|error| format!("read_bundle: extract {}: {error}", out_path.display()))?;
    }
    Ok(out_root)
}

/// Extraction dir name for a bundle: its sanitized file stem plus an FNV-1a of
/// the full (canonical) path, so a stem like `..` (from `...nvb`) can't
/// escape `imports/`, and two same-named bundles from different folders don't
/// overwrite each other's extraction.
fn bundle_import_dir_name(zip_path: &FsPath) -> String {
    let stem: String = zip_path
        .file_stem()
        .map(|name| name.to_string_lossy())
        .unwrap_or_default()
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let stem = stem.trim_matches('-');
    let stem = if stem.is_empty() { "bundle" } else { stem };
    let hash = fnv1a_32(zip_path.to_string_lossy().as_bytes());
    format!("{stem}-{hash:08x}")
}

/// Read a bundle's `manifest.json` and verify every declared data file against
/// its recorded SHA-256. Pure read — no server state changes; the frontend
/// loads the volumes separately via the normal open-dataset seam (the bundle's
/// `data/` dir). Returns the parsed manifest plus a per-file verification list
/// so the UI can warn on stale/modified/corrupt payloads before trusting them.
pub fn read_bundle(path: &FsPath) -> Result<Value, String> {
    let canonical = fs::canonicalize(path)
        .map_err(|error| format!("read_bundle: {}: {error}", path.display()))?;
    // A single-file `.nvb` is a zip: extract it to a cache dir and read from
    // there (so the frontend loads the volumes via the normal open-dataset seam).
    // A legacy directory bundle is read in place.
    let root = if canonical.is_file() {
        extract_bundle_zip(&canonical)?
    } else {
        canonical
    };
    let manifest_path = root.join("manifest.json");
    let text = fs::read_to_string(&manifest_path)
        .map_err(|error| format!("read_bundle: read {}: {error}", manifest_path.display()))?;
    let manifest: Value = serde_json::from_str(&text)
        .map_err(|error| format!("read_bundle: parse {}: {error}", manifest_path.display()))?;
    check_manifest(&manifest)?;

    // Hashed and read once per distinct file, however many entries name it.
    let mut hashes: HashMap<String, Result<String, &'static str>> = HashMap::new();
    let mut verification: Vec<Value> = Vec::new();
    let mut all_verified = true;
    for resource in manifest["resources"].as_array().into_iter().flatten() {
        verify_bundle_entry(&root, resource, &mut hashes, &mut verification, &mut all_verified);
        for sidecar in resource["sidecars"].as_array().into_iter().flatten() {
            verify_bundle_entry(&root, sidecar, &mut hashes, &mut verification, &mut all_verified);
        }
    }
    for view in manifest["views"].as_array().into_iter().flatten() {
        verify_bundle_entry(&root, view, &mut hashes, &mut verification, &mut all_verified);
    }
    let mut reads: HashMap<PathBuf, Option<Vec<u8>>> = HashMap::new();
    // Counts every copy, before reading: a step repeating one big thumbnail repeats it in the reply.
    let mut inlined: u64 = 0;
    let mut read_entry = |entry: &Value| -> Result<Option<Vec<u8>>, String> {
        let Some(path) = entry.as_str().and_then(|rel| bundle_entry_path(&root, rel)) else {
            return Ok(None);
        };
        inlined += fs::metadata(&path).map_or(0, |meta| meta.len());
        if inlined > MAX_BUNDLE_INLINE_BYTES {
            return Err("read_bundle: this bundle's views are too large to open.".to_string());
        }
        Ok(reads.entry(path).or_insert_with_key(|path| fs::read(path).ok()).clone())
    };
    // Every step, with its thumbnail inline (a deck panel shows them all).
    let mut views: Vec<Value> = Vec::new();
    for entry in manifest["views"].as_array().into_iter().flatten() {
        use base64::Engine;
        views.push(json!({
            "id": entry["id"],
            "title": entry["title"],
            "notes": entry["notes"],
            "thumbnail": read_entry(&entry["thumbnail"])?.map(|png| format!(
                "data:image/png;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(png)
            )),
            "view": read_entry(&entry["data"])?
                .and_then(|text| serde_json::from_slice::<Value>(&text).ok()),
        }));
    }
    let start_view = views
        .iter()
        .find(|view| view["id"] == manifest["start"])
        .map(|view| view["view"].clone());

    Ok(json!({
        "manifest": manifest,
        "view": start_view,
        "views": views,
        "bundlePath": root.display().to_string(),
        "dataDir": root.join("data").display().to_string(),
        "verification": verification,
        "allVerified": all_verified,
    }))
}

/// Whether `rel` leaves the bundle root, as written or percent-decoded: the
/// webview's mesh and mask reads decode the path. Only plain names pass, since
/// Windows calls `/etc` and `C:x` relative though both leave the root.
fn escapes_bundle(rel: &str) -> bool {
    use std::path::Component;
    let escapes = |path: &str| {
        !FsPath::new(path)
            .components()
            .all(|component| matches!(component, Component::Normal(_) | Component::CurDir))
    };
    escapes(rel) || escapes(&crate::dataset::percent_decode(rel))
}

/// `rel` inside the bundle root; None when it would escape.
fn bundle_entry_path(root: &FsPath, rel: &str) -> Option<PathBuf> {
    (!escapes_bundle(rel)).then(|| root.join(rel))
}

/// Hash-check one manifest entry (`{ data, sha256 }`) and push a result record.
/// Rejects any `data` path that escapes the bundle root (absolute or `..`).
fn verify_bundle_entry(
    root: &FsPath,
    entry: &Value,
    hashes: &mut HashMap<String, Result<String, &'static str>>,
    out: &mut Vec<Value>,
    all_verified: &mut bool,
) {
    let Some(rel) = entry.get("data").and_then(Value::as_str) else {
        return;
    };
    let expected = entry.get("sha256").and_then(Value::as_str).unwrap_or("");

    let hashed = hashes
        .entry(rel.to_string())
        .or_insert_with(|| match bundle_entry_path(root, rel) {
            None => Err("invalid"),
            Some(file) if !file.is_file() => Err("missing"),
            Some(file) => sha256_file(&file).map_err(|_| "unreadable"),
        })
        .clone();
    let (status, actual) = match hashed {
        Ok(hash) if hash == expected => ("ok", Some(hash)),
        Ok(hash) => ("mismatch", Some(hash)),
        Err(status) => (status, None),
    };
    if status != "ok" {
        *all_verified = false;
    }
    out.push(json!({
        "data": rel,
        "expected": expected,
        "actual": actual,
        "status": status,
    }));
}

/// Read a NiiVue document (`.nvd`, JSON, maybe gzipped) as if it were a
/// bundle. Each volume it embeds (a NIfTI header object plus the raw voxel
/// bytes) is written out as a `.nii` into a fresh imports dir, and the result
/// has `read_bundle`'s shape, so the frontend opens it the same way. The
/// document's own urls point at the server that saved it, long gone, so only
/// the embedded data is used. Meshes aren't read yet.
pub fn read_document(path: &FsPath) -> Result<Value, String> {
    let canonical = fs::canonicalize(path)
        .map_err(|error| format!("read_document: {}: {error}", path.display()))?;
    let raw = fs::read(&canonical)
        .map_err(|error| format!("read_document: read {}: {error}", canonical.display()))?;
    let text = if raw.starts_with(&[0x1f, 0x8b]) {
        // Same bomb guard as bundles: a document holds compressed voxels, so a
        // real one inflates a few times over, not hundreds.
        let limit = (raw.len() as u64).saturating_mul(50).max(256 * 1024 * 1024);
        let mut inflated = Vec::new();
        copy_within_budget(&mut GzDecoder::new(raw.as_slice()), &mut inflated, &mut {
            limit
        })
        .map_err(|error| format!("read_document: inflate {}: {error}", canonical.display()))?;
        inflated
    } else {
        raw
    };
    let not_a_document = || {
        format!(
            "read_document: {} is not a NiiVue document",
            canonical.display()
        )
    };
    // NiiVue writes JSON when asked, CBOR otherwise; JSON starts with `{`.
    let document: Value = if text.iter().find(|b| !b.is_ascii_whitespace()) == Some(&b'{') {
        serde_json::from_slice(&text).map_err(|_| not_a_document())?
    } else {
        let value: ciborium::Value =
            ciborium::from_reader(text.as_slice()).map_err(|_| not_a_document())?;
        cbor_to_document_json(value)
    };
    let doc_volumes = document
        .get("volumes")
        .and_then(Value::as_array)
        .filter(|volumes| !volumes.is_empty())
        .ok_or_else(|| {
            format!(
                "read_document: {} has no volumes to open",
                canonical.display()
            )
        })?;

    let imports_dir = imports_dir();
    let out_root = imports_dir.join(bundle_import_dir_name(&canonical));
    if out_root.parent() != Some(imports_dir.as_path()) {
        return Err(format!(
            "read_document: refusing to write to {}",
            out_root.display()
        ));
    }
    let data_dir = out_root.join("data");
    let _ = fs::remove_dir_all(&out_root);
    fs::create_dir_all(&data_dir)
        .map_err(|error| format!("read_document: create {}: {error}", data_dir.display()))?;

    let mut manifest_volumes = Vec::new();
    let mut view_volumes = Vec::new();
    let mut taken = std::collections::HashSet::new();
    for (index, volume) in doc_volumes.iter().enumerate() {
        let name = volume.get("name").and_then(Value::as_str).unwrap_or("");
        let stem = document_volume_stem(name, index);
        let mut id = stem.clone();
        let mut copy = 2;
        while !taken.insert(id.clone()) {
            id = format!("{stem}-{copy}");
            copy += 1;
        }
        let file_name = format!("{id}.nii");
        let nifti = document_volume_nifti(volume)
            .map_err(|error| format!("read_document: volume {name:?}: {error}"))?;
        fs::write(data_dir.join(&file_name), nifti)
            .map_err(|error| format!("read_document: write {file_name}: {error}"))?;

        // NiiVue draws volume 0 under the rest, so it is the base.
        let role = if index == 0 { "base" } else { "overlay" };
        manifest_volumes.push(json!({
            "id": id,
            "kind": "volume",
            "role": role,
            "label": name,
            "data": format!("data/{file_name}"),
        }));
        let mut view = json!({ "url": id });
        for key in ["colormap", "opacity", "calMin", "calMax"] {
            // A number NiiVue couldn't write as JSON (NaN) comes as an object; skip it.
            if let Some(value) = volume.get(key).filter(|v| v.is_string() || v.is_number()) {
                view[key] = value.clone();
            }
        }
        view_volumes.push(view);
    }

    let label = canonical
        .file_stem()
        .map(|name| name.to_string_lossy().into_owned());
    // The dataset takes its name from here, so the window says "Motor Demo",
    // not "data".
    let description = json!({ "Name": label, "BIDSVersion": "1.8.0" });
    fs::write(
        data_dir.join("dataset_description.json"),
        description.to_string(),
    )
    .map_err(|error| format!("read_document: write dataset_description.json: {error}"))?;
    Ok(json!({
        "manifest": {
            "nvbundle": BUNDLE_FORMAT.to_string(),
            "kind": "document",
            "source": { "datasetName": label },
            "resources": manifest_volumes,
            "views": [{ "id": MAIN_VIEW }],
            "start": MAIN_VIEW,
        },
        // The document's crosshair is a fraction of NiiVue's resliced volume,
        // which doesn't map back to millimetres here.
        "view": single_pane_view(layers_pane(view_volumes, Vec::new(), "")),
        "bundlePath": out_root.display().to_string(),
        "dataDir": data_dir.display().to_string(),
        "verification": [],
        "allVerified": true,
    }))
}

/// A CBOR document as the JSON NiiVue would have written for it: typed arrays
/// (plain bytes, or RFC 8746 tags 64-87) become `{ $ta, b64 }` and numbers JSON
/// can't hold become `{ $num }`. Only the raw bytes of a typed array are used
/// here, so every one is called a Uint8Array.
fn cbor_to_document_json(value: ciborium::Value) -> Value {
    use base64::Engine;
    use ciborium::Value as Cbor;
    let bytes = |bytes: Vec<u8>| {
        json!({
            "$ta": "Uint8Array",
            "b64": base64::engine::general_purpose::STANDARD.encode(bytes),
        })
    };
    match value {
        Cbor::Integer(integer) => {
            let integer = i128::from(integer);
            i64::try_from(integer)
                .map(Value::from)
                .unwrap_or_else(|_| Value::from(integer as f64))
        }
        Cbor::Float(float) if float.is_finite() => Value::from(float),
        Cbor::Float(float) => {
            json!({ "$num": if float.is_nan() { "NaN" } else if float > 0.0 { "Infinity" } else { "-Infinity" } })
        }
        Cbor::Text(text) => Value::String(text),
        Cbor::Bool(flag) => Value::Bool(flag),
        Cbor::Null => Value::Null,
        Cbor::Bytes(raw) => bytes(raw),
        Cbor::Tag(64..=87, inner) => match *inner {
            Cbor::Bytes(raw) => bytes(raw),
            other => cbor_to_document_json(other),
        },
        Cbor::Tag(_, inner) => cbor_to_document_json(*inner),
        Cbor::Array(items) => Value::Array(items.into_iter().map(cbor_to_document_json).collect()),
        Cbor::Map(entries) => Value::Object(
            entries
                .into_iter()
                .filter_map(|(key, value)| {
                    let key = match key {
                        Cbor::Text(text) => text,
                        Cbor::Integer(integer) => i128::from(integer).to_string(),
                        _ => return None,
                    };
                    Some((key, cbor_to_document_json(value)))
                })
                .collect(),
        ),
        _ => Value::Null,
    }
}

/// A file stem for a document volume: NiiVue names them like
/// `Overlay / spmMotor.nii.gz L0`, which comes back as `spmMotor`.
fn document_volume_stem(name: &str, index: usize) -> String {
    let name = name.rsplit(" / ").next().unwrap_or(name);
    let name = match name.rsplit_once(" L") {
        Some((head, frame)) if !frame.is_empty() && frame.bytes().all(|b| b.is_ascii_digit()) => {
            head
        }
        _ => name,
    };
    let name = name.trim_end_matches(".gz").trim_end_matches(".nii");
    let stem: String = name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let stem = stem.trim_matches('-');
    if stem.is_empty() {
        format!("volume-{index}")
    } else {
        stem.to_string()
    }
}

/// A NIfTI-1 file (header, empty extension, voxels) from a document volume's
/// `data`: NiiVue's parsed header object and the voxel bytes in file order.
fn document_volume_nifti(volume: &Value) -> Result<Vec<u8>, String> {
    use base64::Engine;
    let data = volume.get("data").ok_or("it has no embedded data")?;
    let hdr = data.get("hdr").ok_or("it has no header")?;
    let b64 = data
        .pointer("/img/b64")
        .and_then(Value::as_str)
        .ok_or("it has no voxels")?;
    let img = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|error| format!("bad voxel data: {error}"))?;

    let num = |key: &str| hdr.get(key).and_then(Value::as_f64).unwrap_or(0.0);
    let nums = |key: &str| -> Vec<f64> {
        hdr.get(key)
            .and_then(Value::as_array)
            .map(|values| values.iter().map(|v| v.as_f64().unwrap_or(0.0)).collect())
            .unwrap_or_default()
    };
    let text = |key: &str| {
        hdr.get(key)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };

    let dims = nums("dims");
    if dims.len() < 4 {
        return Err("its header has no dimensions".into());
    }
    // Little-endian throughout: NiiVue holds the voxels as native typed arrays,
    // so a big-endian source was already swapped when it was read.
    let mut out = vec![0u8; 352];
    let put_i16 = |out: &mut Vec<u8>, at: usize, value: f64| {
        out[at..at + 2].copy_from_slice(&(value as i16).to_le_bytes())
    };
    let put_f32 = |out: &mut Vec<u8>, at: usize, value: f64| {
        out[at..at + 4].copy_from_slice(&(value as f32).to_le_bytes())
    };
    let put_text = |out: &mut Vec<u8>, at: usize, len: usize, value: &str| {
        let bytes = value.as_bytes();
        let n = bytes.len().min(len - 1);
        out[at..at + n].copy_from_slice(&bytes[..n]);
    };
    out[0..4].copy_from_slice(&348i32.to_le_bytes());
    out[38] = b'r';
    out[39] = num("dim_info") as u8;
    for (i, value) in dims.iter().take(8).enumerate() {
        put_i16(&mut out, 40 + 2 * i, *value);
    }
    put_f32(&mut out, 56, num("intent_p1"));
    put_f32(&mut out, 60, num("intent_p2"));
    put_f32(&mut out, 64, num("intent_p3"));
    put_i16(&mut out, 68, num("intent_code"));
    put_i16(&mut out, 70, num("datatypeCode"));
    put_i16(&mut out, 72, num("numBitsPerVoxel"));
    put_i16(&mut out, 74, num("slice_start"));
    for (i, value) in nums("pixDims").iter().take(8).enumerate() {
        put_f32(&mut out, 76 + 4 * i, *value);
    }
    put_f32(&mut out, 108, 352.0);
    put_f32(&mut out, 112, num("scl_slope"));
    put_f32(&mut out, 116, num("scl_inter"));
    put_i16(&mut out, 120, num("slice_end"));
    out[122] = num("slice_code") as u8;
    out[123] = num("xyzt_units") as u8;
    put_f32(&mut out, 124, num("cal_max"));
    put_f32(&mut out, 128, num("cal_min"));
    put_f32(&mut out, 132, num("slice_duration"));
    put_f32(&mut out, 136, num("toffset"));
    put_text(&mut out, 148, 80, &text("description"));
    put_text(&mut out, 228, 24, &text("aux_file"));
    put_i16(&mut out, 252, num("qform_code"));
    put_i16(&mut out, 254, num("sform_code"));
    for (i, key) in [
        "quatern_b",
        "quatern_c",
        "quatern_d",
        "qoffset_x",
        "qoffset_y",
        "qoffset_z",
    ]
    .iter()
    .enumerate()
    {
        put_f32(&mut out, 256 + 4 * i, num(key));
    }
    if let Some(rows) = hdr.get("affine").and_then(Value::as_array) {
        for (r, row) in rows.iter().take(3).enumerate() {
            for (c, value) in row.as_array().into_iter().flatten().take(4).enumerate() {
                put_f32(
                    &mut out,
                    280 + 16 * r + 4 * c,
                    value.as_f64().unwrap_or(0.0),
                );
            }
        }
    }
    put_text(&mut out, 328, 16, &text("intent_name"));
    out[344..348].copy_from_slice(b"n+1\0");
    out.extend_from_slice(&img);
    Ok(out)
}

async fn api_info(State(state): State<AppState>) -> Json<Value> {
    let volumes = lock_recover(&state.volumes).clone();
    Json(json!({
        "service": "neurovue-volumetric-server",
        "version": "0.1.0",
        "desktop": format!("{}/iiif/desktop/neuro/manifest", state.base_url),
        "volumes": volumes.iter().map(|volume| {
            let encoded = url_component(&volume.id);
            json!({
                "id": volume.id,
                "role": volume.role,
                "derivedFrom": volume.derived_from.as_deref(),
                "format": volume.format,
                "shape": volume.shape,
                "spacing": volume.spacing,
                "dtype": volume.dtype,
                "metadata": volume_metadata_url(&state.base_url, &encoded, volume),
                "raw": raw_volume_url(&state.base_url, &encoded, volume),
            })
        }).collect::<Vec<_>>()
    }))
}

async fn desktops(State(state): State<AppState>) -> Json<Value> {
    Json(json!({
        "desktops": [{
            "id": "neuro",
            "manifest": format!("{}/iiif/desktop/neuro/manifest", state.base_url),
            "viewer": state.base_url,
        }]
    }))
}

fn grid_rows(count: u32, columns: u32) -> u32 {
    if count == 0 {
        0
    } else {
        count.div_ceil(columns.max(1))
    }
}

fn grid_height(rows: u32, tile_size: u32, gap: u32) -> u32 {
    if rows == 0 {
        0
    } else {
        rows * tile_size + rows.saturating_sub(1) * gap
    }
}

async fn desktop_manifest(
    Path(desktop_id): Path<String>,
    State(state): State<AppState>,
) -> Json<Value> {
    let volumes = lock_recover(&state.volumes).clone();
    let discovery_stats = *lock_recover(&state.discovery_stats);
    let tile_size = 1024_u32;
    let gap = 96_u32;
    let pitch = tile_size + gap;
    let section_label_space = tile_size * 2;
    let section_gap = 512_u32;
    let source_count = volumes
        .iter()
        .filter(|volume| volume.role != VolumeRole::Derived)
        .count() as u32;
    let derived_count = volumes
        .iter()
        .filter(|volume| volume.role == VolumeRole::Derived)
        .count() as u32;
    let layout_count = source_count.max(derived_count).max(1);
    let columns = (layout_count as f64).sqrt().ceil().max(1.0) as u32;
    let source_rows = grid_rows(source_count, columns);
    let derived_rows = grid_rows(derived_count, columns);
    let source_top = section_label_space;
    let source_height = grid_height(source_rows, tile_size, gap);
    let derived_top = if derived_count > 0 {
        source_top + source_height + section_gap + section_label_space
    } else {
        0
    };
    let derived_height = grid_height(derived_rows, tile_size, gap);
    let rows = source_rows + derived_rows;
    let world_width = columns * tile_size + columns.saturating_sub(1) * gap;
    let world_height = if derived_count > 0 {
        derived_top + derived_height
    } else {
        source_top + source_height
    }
    .max(tile_size);

    let mut source_index = 0_u32;
    let mut derived_index = 0_u32;
    let items = volumes
        .iter()
        .enumerate()
        .map(|(index, volume)| {
            let encoded = url_component(&volume.id);
            let sig = volume_url_token(volume);
            let role_index = if volume.role == VolumeRole::Derived {
                let next = derived_index;
                derived_index += 1;
                next
            } else {
                let next = source_index;
                source_index += 1;
                next
            };
            let col = role_index % columns;
            let row = role_index / columns;
            let top = if volume.role == VolumeRole::Derived {
                derived_top
            } else {
                source_top
            };
            let preview_slice = volume.shape[2] / 2;
            let preview_service = format!(
                "{}/iiif/image/{}/{}/axial/{}",
                state.base_url, encoded, sig, preview_slice
            );

            json!({
                "id": volume.id,
                "type": "NiftiVolumeItem",
                "label": volume.label,
                "role": volume.role,
                "index": index,
                "bounds": {
                    "x": col * pitch,
                    "y": top + row * pitch,
                    "width": tile_size,
                    "height": tile_size
                },
                "format": volume.format,
                "shape": volume.shape,
                "spacing": volume.spacing,
                "dtype": volume.dtype,
                "intentName": volume.intent_name,
                "derivedFrom": volume.derived_from.as_deref(),
                "derivation": volume.derivation.as_ref(),
                "manifest": format!("{}/iiif/presentation/{}/manifest", state.base_url, encoded),
                "metadata": volume_metadata_url(&state.base_url, &encoded, volume),
                "preview": {
                    "axis": "axial",
                    "slice": preview_slice,
                    "service": preview_service,
                    "image": format!("{}/full/96,96/0/default.png", preview_service)
                },
                "levels": volume_levels(&state.base_url, &encoded, volume),
                "brickTemplate": format!("{}?level={{level}}&bbox={{bbox}}", raw_volume_url(&state.base_url, &encoded, volume)),
                "sliceServices": {
                    "axial": format!("{}/iiif/image/{}/{}/axial/{{slice}}", state.base_url, encoded, sig),
                    "coronal": format!("{}/iiif/image/{}/{}/coronal/{{slice}}", state.base_url, encoded, sig),
                    "sagittal": format!("{}/iiif/image/{}/{}/sagittal/{{slice}}", state.base_url, encoded, sig)
                }
            })
        })
        .collect::<Vec<_>>();

    Json(json!({
        "type": "VolumeDesktop",
        "id": format!("{}/iiif/desktop/{}/manifest", state.base_url, desktop_id),
        "label": format!("NeuroVue desktop: {}", desktop_id),
        "profile": "https://neurovue.app/iiif/volumetric/osd-desktop/v1",
        "tileSize": tile_size,
        "gap": gap,
        "world": {
            "width": world_width,
            "height": world_height,
            "units": "desktop-px",
            "columns": columns,
            "rows": rows
        },
        "itemCount": items.len(),
        // Dataset files only (`itemCount` also counts overlays and derivatives):
        // when `truncated`, only the first max_volume_count() files in
        // relative-path order are shown.
        "totalDiscovered": discovery_stats.total_discovered,
        "truncated": discovery_stats.truncated,
        "items": items
    }))
}

async fn desktop_version(
    Path(desktop_id): Path<String>,
    State(state): State<AppState>,
) -> Response {
    let version = desktop_version_string(&state);
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    if let Ok(value) = HeaderValue::from_str(&format!("\"{version}\"")) {
        headers.insert(header::ETAG, value);
    }

    (
        headers,
        Json(json!({
            "id": format!("{}/iiif/desktop/{}/version", state.base_url, desktop_id),
            "version": version
        })),
    )
        .into_response()
}

fn desktop_version_string(state: &AppState) -> String {
    let volumes = lock_recover(&state.volumes);
    let dataset_root = lock_recover(&state.dataset_root);
    let mut hasher = DefaultHasher::new();

    state.base_url.hash(&mut hasher);
    dataset_root.hash(&mut hasher);
    volumes.len().hash(&mut hasher);
    for volume in volumes.iter() {
        volume.id.hash(&mut hasher);
        volume.label.hash(&mut hasher);
        volume.role.hash(&mut hasher);
        volume.format.hash(&mut hasher);
        volume.shape.hash(&mut hasher);
        for spacing in volume.spacing {
            spacing.to_bits().hash(&mut hasher);
        }
        volume.dtype.hash(&mut hasher);
        volume.source_path.hash(&mut hasher);
        volume.cache_signature.hash(&mut hasher);
        volume.derived_from.hash(&mut hasher);
    }

    format!("{:016x}", hasher.finish())
}

/// Sidecar metadata (including atlas label tables) for one volume. Signed like
/// the byte routes: ids repeat across datasets, and the frontend caches label
/// maps by this URL.
fn volume_metadata_url(base_url: &str, encoded_id: &str, volume: &VolumeEntry) -> String {
    format!(
        "{}/volumes/{}/{}/metadata",
        base_url,
        encoded_id,
        volume_url_token(volume)
    )
}

async fn volume_metadata(
    Path(path): Path<RawPath>,
    State(state): State<AppState>,
) -> Result<Json<Value>, StatusCode> {
    let volume = find_signed_volume(&state, &path.vol_id, &path.sig)?;
    let sidecars = volume
        .sidecar_paths
        .iter()
        .filter_map(|path| read_json_sidecar(path).map(|metadata| (path, metadata)))
        .map(|(path, metadata)| {
            json!({
                "kind": "json",
                "name": path.file_name().and_then(|name| name.to_str()).unwrap_or("sidecar.json"),
                "path": path.display().to_string(),
                "metadata": metadata
            })
        })
        .collect::<Vec<_>>();

    Ok(Json(json!({
        "id": volume.id,
        "label": volume.label,
        "role": volume.role,
        "format": volume.format,
        "shape": volume.shape,
        "spacing": volume.spacing,
        "dtype": volume.dtype,
        "derivedFrom": volume.derived_from,
        "derivation": volume.derivation,
        "sourcePath": volume.source_path.as_ref().map(|path| path.display().to_string()),
        "sidecars": sidecars
    })))
}

async fn raw_volume(
    Path(path): Path<RawPath>,
    State(state): State<AppState>,
) -> Result<Response, StatusCode> {
    let volume = find_signed_volume(&state, &path.vol_id, &path.sig)?;
    let path = volume.source_path.as_ref().ok_or(StatusCode::NOT_FOUND)?;
    check_source_ceiling(path, max_source_voxels())?;
    stream_full_volume(&state, volume).await
}

/// Level 0: the source file, or a copy NiiVue can read when it holds 64-bit
/// integers.
async fn stream_full_volume(
    state: &AppState,
    volume: VolumeEntry,
) -> Result<Response, StatusCode> {
    let path = if matches!(volume.dtype.as_str(), "int64" | "uint64") {
        let dataset_root = current_dataset_root(state);
        let locks = state.pyramid_locks.clone();
        tokio::task::spawn_blocking(move || {
            ensure_narrowed_nifti(&volume, &locks, dataset_root.as_deref())
        })
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .ok_or(StatusCode::INTERNAL_SERVER_ERROR)?
    } else {
        volume.source_path.ok_or(StatusCode::NOT_FOUND)?
    };
    stream_volume_file(&path).await
}

/// The page decodes a served source whole, and every level is built from it,
/// so hold the routes to `read_nifti_file`'s ceiling.
fn check_source_ceiling(path: &FsPath, max_voxels: usize) -> Result<(), StatusCode> {
    let header_bytes = peek_nifti_header_bytes(path).ok_or(StatusCode::NOT_FOUND)?;
    let header = parse_nifti_header(&header_bytes).ok_or(StatusCode::UNPROCESSABLE_ENTITY)?;
    spatial_voxels_within(&header, &header_bytes, max_voxels)
        .map(|_| ())
        .ok_or(StatusCode::PAYLOAD_TOO_LARGE)
}

/// Optional ceiling on a single served volume file, via
/// NEUROVUE_MAX_SERVED_BYTES. Unset means no limit. Neurodesk's Jupyter proxy
/// buffers each response and rejects ones past 1 GiB, so its launcher sets
/// this below that; the client then keeps the coarser level it already shows.
fn max_served_bytes() -> Option<u64> {
    static BYTES: OnceLock<Option<u64>> = OnceLock::new();
    *BYTES.get_or_init(|| {
        std::env::var("NEUROVUE_MAX_SERVED_BYTES")
            .ok()
            .and_then(|raw| raw.parse::<u64>().ok())
            .filter(|&bytes| bytes > 0)
    })
}

/// Stream a volume file instead of reading it into memory per request.
async fn stream_volume_file(path: &FsPath) -> Result<Response, StatusCode> {
    let file = tokio::fs::File::open(path)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let length = file
        .metadata()
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .len();
    if max_served_bytes().is_some_and(|max| length > max) {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, raw_volume_content_type(path));
    headers.insert(header::CONTENT_LENGTH, HeaderValue::from(length));
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=3600"),
    );
    let body = axum::body::Body::from_stream(tokio_util::io::ReaderStream::new(file));
    Ok((headers, body).into_response())
}

async fn raw_level_volume(
    Path(path): Path<LevelPath>,
    State(state): State<AppState>,
) -> Result<Response, StatusCode> {
    let volume = find_signed_volume(&state, &path.vol_id, &path.sig)?;
    let dataset_root = current_dataset_root(&state);
    let level = clamp_pyramid_level(path.level, volume.shape);
    let source = volume.source_path.clone().ok_or(StatusCode::NOT_FOUND)?;
    check_source_ceiling(&source, max_source_voxels())?;
    if level == 0 {
        return stream_full_volume(&state, volume).await;
    }
    // Building a level decodes and resamples the whole volume; keep it off
    // the async workers so other routes (and /rpc) stay responsive.
    let locks = state.pyramid_locks.clone();
    let path = tokio::task::spawn_blocking(move || {
        ensure_downsampled_nifti(&volume, level, &locks, dataset_root.as_deref())
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
    .ok_or(StatusCode::INTERNAL_SERVER_ERROR)?;
    stream_volume_file(&path).await
}

async fn image_info(
    Path(path): Path<SlicePath>,
    State(state): State<AppState>,
) -> Result<Json<Value>, StatusCode> {
    let volume = find_signed_volume(&state, &path.vol_id, &path.sig)?;
    let (width, height) = slice_dims(&volume, &path.axis).ok_or(StatusCode::BAD_REQUEST)?;
    let max_slice = slice_count(&volume, &path.axis).ok_or(StatusCode::BAD_REQUEST)?;
    if path.slice >= max_slice {
        return Err(StatusCode::RANGE_NOT_SATISFIABLE);
    }
    let service_id = format!(
        "{}/iiif/image/{}/{}/{}/{}",
        state.base_url,
        url_component(&volume.id),
        volume_url_token(&volume),
        path.axis,
        path.slice
    );

    Ok(Json(json!({
        "@context": "http://iiif.io/api/image/3/context.json",
        "id": service_id,
        "type": "ImageService3",
        "profile": "level1",
        "protocol": "http://iiif.io/api/image",
        "width": width,
        "height": height,
        "tiles": [{
            "width": 512,
            "height": 512,
            "scaleFactors": [1]
        }]
    })))
}

async fn image_tile(
    Path(path): Path<ImagePath>,
    Query(query): Query<ImageQuery>,
    State(state): State<AppState>,
) -> Result<Response, StatusCode> {
    let volume = find_signed_volume(&state, &path.vol_id, &path.sig)?;
    let (width, height) = slice_dims(&volume, &path.axis).ok_or(StatusCode::BAD_REQUEST)?;
    let max_slice = slice_count(&volume, &path.axis).ok_or(StatusCode::BAD_REQUEST)?;
    if path.slice >= max_slice {
        return Err(StatusCode::RANGE_NOT_SATISFIABLE);
    }
    if path.rotation != "0" {
        return Err(StatusCode::BAD_REQUEST);
    }
    let region = parse_image_region(&path.region, usize::from(width), usize::from(height))
        .ok_or(StatusCode::BAD_REQUEST)?;

    let mut headers = HeaderMap::new();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=300"),
    );

    // Keyed on the volume's token, not its id: ids repeat across datasets, and a
    // render still in flight for the previous dataset must not land under a key
    // the new dataset would hit.
    let cache_key = format!(
        "{}:{}:{}:{}:{}:{}:{}:{:?}:{}",
        path.vol_id,
        volume_url_token(&volume),
        path.axis,
        path.slice,
        path.region,
        path.size,
        path.quality_format,
        query.level,
        query.v.as_deref().unwrap_or("")
    );
    if let Some(cached) = lock_recover(&state.preview_cache).get(&cache_key).cloned() {
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/bmp"));
        return Ok((headers, cached).into_response());
    }

    let dataset_root = current_dataset_root(&state);
    let disk_path = disk_preview_cache_path(
        &volume,
        &path.axis,
        path.slice,
        &path.region,
        &path.size,
        &path.rotation,
        &path.quality_format,
        query.level,
        query.v.as_deref().unwrap_or(""),
        dataset_root.as_deref(),
    );
    if let Some(ref dp) = disk_path {
        if let Ok(bytes) = tokio::fs::read(dp).await {
            lock_recover(&state.preview_cache).insert(cache_key.clone(), bytes.clone());
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/bmp"));
            return Ok((headers, bytes).into_response());
        }
    }

    // Cap concurrent renders so a burst of cold tiles can't each hold a full
    // decoded volume in memory at once. The semaphore is never closed, so a
    // failed acquire is unreachable; proceed without a permit if it ever errors.
    let _render_permit = state.render_semaphore.acquire().await.ok();
    // Another request may have rendered this exact tile while we waited.
    if let Some(cached) = lock_recover(&state.preview_cache).get(&cache_key).cloned() {
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/bmp"));
        return Ok((headers, cached).into_response());
    }

    // Rendering decodes (or builds) a pyramid level; run it on the blocking
    // pool so a few cold tiles can't stall every other route.
    let rendered = {
        let volume = volume.clone();
        let axis = path.axis.clone();
        let size = path.size.clone();
        let slice = path.slice;
        let level = query.level;
        let locks = state.pyramid_locks.clone();
        let decoded = state.decoded_level_cache.clone();
        tokio::task::spawn_blocking(move || {
            let bmp = render_slice_bmp(
                &volume,
                &axis,
                slice,
                region,
                &size,
                level,
                &locks,
                &decoded,
                dataset_root.as_deref(),
            )?;
            if let Some(dp) = disk_path {
                write_preview_to_disk(&dp, &bmp);
            }
            Some(bmp)
        })
        .await
        .ok()
        .flatten()
    };
    if let Some(bmp) = rendered {
        lock_recover(&state.preview_cache).insert(cache_key, bmp.clone());
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/bmp"));
        return Ok((headers, bmp).into_response());
    }

    let svg = preview_svg(&volume, &path.axis, path.slice, width, height, &path);
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("image/svg+xml; charset=utf-8"),
    );
    Ok((headers, svg).into_response())
}

async fn read_patch(State(state): State<AppState>) -> Json<Value> {
    let patch = lock_recover(&state.patch)
        .clone()
        .unwrap_or_else(|| json!({ "status": "empty" }));
    Json(patch)
}

async fn write_patch(
    State(state): State<AppState>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, StatusCode> {
    let mut patch = lock_recover(&state.patch);
    *patch = Some(payload.clone());
    // Best-effort persistence under NeuroFlow: never fail the HTTP response.
    let persisted_path = persist_correction_patch(&state, &payload);
    Ok(Json(json!({
        "ok": true,
        "path": persisted_path.unwrap_or_else(|| "session://neurovue/correction.patch.json".to_string()),
        "patch": payload
    })))
}

/// Resolved NeuroFlow launch context, present only when running under a session.
pub(crate) struct NeuroflowContext {
    pub(crate) session_dir: PathBuf,
    pub(crate) output_dir: PathBuf,
    pub(crate) step: String,
    pub(crate) tool: String,
    pub(crate) context: Value,
}

/// Read the NeuroFlow session context from the environment, if any.
///
/// Returns `None` when `NEUROFLOW_SESSION` is unset, preserving the legacy
/// in-memory-only behavior.
fn neuroflow_context() -> Option<NeuroflowContext> {
    Some(neuroflow_context_at(PathBuf::from(std::env::var_os(
        "NEUROFLOW_SESSION",
    )?)))
}

/// The NeuroFlow context of the session at `session_dir`. The NEUROFLOW_STEP
/// and NEUROFLOW_OUTPUT_DIR variables still override what context.json says.
pub(crate) fn neuroflow_context_at(session_dir: PathBuf) -> NeuroflowContext {
    let context = fs::read(session_dir.join("context.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .unwrap_or_else(|| json!({}));

    let step = std::env::var("NEUROFLOW_STEP").ok().or_else(|| {
        context
            .get("step")
            .and_then(Value::as_str)
            .map(str::to_string)
    });
    let step = step.unwrap_or_else(|| "explore".to_string());

    let output_dir = std::env::var_os("NEUROFLOW_OUTPUT_DIR")
        .map(PathBuf::from)
        .or_else(|| {
            context
                .get("outputDir")
                .and_then(Value::as_str)
                .map(PathBuf::from)
        })
        .unwrap_or_else(|| session_dir.join("outputs").join(&step));

    let tool = context
        .get("tool")
        .and_then(Value::as_str)
        .unwrap_or("neuroflow.gallery.tools/neurovue")
        .to_string();

    NeuroflowContext {
        session_dir,
        output_dir,
        step,
        tool,
        context,
    }
}

/// Dataset roots declared by the NeuroFlow launch context (`inputs.bids_dir`
/// and the parent directories of `inputs.volumes`).
fn neuroflow_dataset_roots() -> Vec<PathBuf> {
    let Some(ctx) = neuroflow_context() else {
        return Vec::new();
    };
    let inputs = ctx.context.get("inputs");
    let mut roots = Vec::new();

    if let Some(bids_dir) = inputs
        .and_then(|inputs| inputs.get("bids_dir"))
        .and_then(Value::as_str)
    {
        roots.push(PathBuf::from(bids_dir));
    }

    if let Some(volumes) = inputs
        .and_then(|inputs| inputs.get("volumes"))
        .and_then(Value::as_array)
    {
        for volume in volumes.iter().filter_map(Value::as_str) {
            let path = PathBuf::from(volume);
            if let Some(parent) = path.parent() {
                let parent = parent.to_path_buf();
                if !roots.contains(&parent) {
                    roots.push(parent);
                }
            }
        }
    }

    roots
}

/// Persist a saved correction patch to disk and append a provenance line when
/// running under NeuroFlow. Returns the disk path written, if any. All failures
/// are swallowed so HTTP saves never break. When the page sent its `view`, the
/// review state of the volumes in it is written beside the patch.
fn persist_correction_patch(state: &AppState, payload: &Value) -> Option<String> {
    let ctx = neuroflow_context()?;

    let patch_path = ctx.output_dir.join("correction.patch.json");
    if let Some(parent) = patch_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let written = serde_json::to_vec_pretty(payload)
        .ok()
        .and_then(|bytes| fs::write(&patch_path, bytes).ok())
        .is_some();

    let mut outputs = json!({ "correction.patch.json": "correction.patch.json" });
    if let Some(view) = payload.get("view") {
        let in_view: HashSet<&str> = pane_layer_ids(view).into_iter().collect();
        let volumes: Vec<VolumeEntry> = lock_recover(&state.volumes)
            .iter()
            .filter(|volume| in_view.contains(volume.id.as_str()))
            .cloned()
            .collect();
        let root = lock_recover(&state.dataset_root).clone();
        let review = review_state(&volumes, root.as_deref(), view);
        if serde_json::to_vec_pretty(&review)
            .ok()
            .and_then(|bytes| fs::write(ctx.output_dir.join("review.state.json"), bytes).ok())
            .is_some()
        {
            outputs["review.state.json"] = json!("review.state.json");
        }
    }
    append_provenance(&ctx, "correction.save", outputs);

    written.then(|| patch_path.display().to_string())
}

/// Append one line to the session's provenance.jsonl. Best effort: a session
/// that can't take it doesn't fail the save that wrote the outputs.
pub(crate) fn append_provenance(ctx: &NeuroflowContext, action: &str, outputs: Value) {
    let provenance = json!({
        "ts": iso8601_utc_now(),
        "step": ctx.step,
        "tool": ctx.tool,
        "action": action,
        "outputs": outputs,
        "agent": "neurovue@neuroflow-aware"
    });
    if let Ok(mut line) = serde_json::to_vec(&provenance) {
        line.push(b'\n');
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(ctx.session_dir.join("provenance.jsonl"))
        {
            let _ = std::io::Write::write_all(&mut file, &line);
        }
    }
}

/// `review.state.json`: the dataset, the reviewed volumes and the view. One
/// builder for the window's Save and for `neurovue-cli`.
pub(crate) fn review_state_of(handle: &ServerHandle, view: &Value) -> Value {
    let volumes = lock_recover(&handle.volumes).clone();
    review_state(&volumes, dataset_root(handle).as_deref(), view)
}

fn review_state(volumes: &[VolumeEntry], root: Option<&FsPath>, view: &Value) -> Value {
    let bids = root.and_then(read_bids_dataset_info);
    json!({
        "neurovue": env!("CARGO_PKG_VERSION"),
        "savedAt": iso8601_utc_now(),
        "dataset": {
            "root": root.map(|path| path.display().to_string()),
            "name": bids.as_ref().and_then(|info| info.name.clone()),
            "bidsVersion": bids.as_ref().and_then(|info| info.bids_version.clone()),
            "datasetDoi": bids.as_ref().and_then(|info| info.dataset_doi.clone()),
        },
        "volumes": volumes,
        "view": view,
    })
}

/// A handle on the dataset a NeuroFlow session's `inputs` name, for
/// `neurovue-cli`: no port, no pyramid warming, no cache sweep and none of the
/// window's working derivatives. `bids_dir` opens every volume under it, and
/// `volumes` opens just those files; `match` keeps the volumes whose file name
/// it matches.
pub(crate) fn open_offline(inputs: &Value) -> Result<ServerHandle, String> {
    let max_volumes = max_volume_count();
    let mut root = None;
    let mut volumes = Vec::new();
    if let Some(bids_dir) = inputs["bids_dir"].as_str() {
        let dir =
            fs::canonicalize(bids_dir).map_err(|error| format!("bids_dir {bids_dir}: {error}"))?;
        volumes = discover_volumes_in_root(&dir, max_volumes).volumes;
        root = Some(dir);
    }
    for path in inputs["volumes"].as_array().into_iter().flatten() {
        let path = path.as_str().ok_or("volumes: expected file paths")?;
        let file = fs::canonicalize(path).map_err(|error| format!("volume {path}: {error}"))?;
        let parent = file
            .parent()
            .unwrap_or_else(|| FsPath::new(""))
            .to_path_buf();
        let entry = volume_entry(&file, root.as_deref().unwrap_or(&parent))
            .ok_or_else(|| format!("volume {path}: not a readable NIfTI file"))?;
        if !volumes
            .iter()
            .any(|volume: &VolumeEntry| volume.id == entry.id)
        {
            volumes.push(entry);
        }
        root.get_or_insert(parent);
    }
    // shortcut: match filters after discovery's max_volume_count() cap, so a dataset past the cap
    // can hide matches; filter during discovery if that bites.
    if let Some(pattern) = inputs["match"].as_str() {
        volumes.retain(|volume| {
            volume
                .source_path
                .as_deref()
                .and_then(FsPath::file_name)
                .and_then(|name| name.to_str())
                .is_some_and(|name| glob_match(pattern, name))
        });
    }
    if volumes.is_empty() {
        return Err(
            "no volumes to review: give inputs.bids_dir or inputs.volumes (and check match)"
                .to_string(),
        );
    }
    Ok(new_handle(VolumeDiscovery {
        root,
        stats: DiscoveryStats {
            total_discovered: volumes.len(),
            truncated: false,
        },
        volumes,
    }))
}

/// The source file of the handle's volume `id`, if it has one.
pub(crate) fn volume_source_path(handle: &ServerHandle, id: &str) -> Option<String> {
    lock_recover(&handle.volumes)
        .iter()
        .find(|volume| volume.id == id)
        .and_then(|volume| volume.source_path.as_ref())
        .map(|path| path.display().to_string())
}

/// The ids of the handle's volumes, in order.
pub(crate) fn volume_ids(handle: &ServerHandle) -> Vec<String> {
    lock_recover(&handle.volumes)
        .iter()
        .map(|volume| volume.id.clone())
        .collect()
}

/// A shell-style match of `name` against `pattern`: `*` is any run of
/// characters and `?` one character.
fn glob_match(pattern: &str, name: &str) -> bool {
    let (pattern, name): (Vec<char>, Vec<char>) =
        (pattern.chars().collect(), name.chars().collect());
    let (mut p, mut n, mut star, mut mark) = (0, 0, None, 0);
    while n < name.len() {
        if p < pattern.len() && (pattern[p] == '?' || pattern[p] == name[n]) {
            p += 1;
            n += 1;
        } else if p < pattern.len() && pattern[p] == '*' {
            star = Some(p);
            mark = n;
            p += 1;
        } else if let Some(s) = star {
            p = s + 1;
            mark += 1;
            n = mark;
        } else {
            return false;
        }
    }
    pattern[p..].iter().all(|&c| c == '*')
}

/// Format the current time as an ISO-8601 UTC timestamp (e.g.
/// `2026-06-02T18:30:00Z`) without pulling in a date/time dependency.
pub(crate) fn iso8601_utc_now() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    // Days since the Unix epoch and seconds within the day.
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let (hour, minute, second) = (rem / 3600, (rem % 3600) / 60, rem % 60);

    // Civil-from-days algorithm (Howard Hinnant), valid for all Gregorian dates.
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as i64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { y + 1 } else { y };

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

const DEFAULT_MAX_VOLUMES: usize = 512;
const MAX_PYRAMID_LEVEL: u8 = 3;
// v7: levels of a label volume are sampled at each block's centre, not averaged.
const PYRAMID_CACHE_NAME: &str = "nifti-pyramid-v7";
// v3: previews are drawn right- and front-up, whatever the storage order.
const PREVIEW_DISK_CACHE_NAME: &str = "preview-cache-v3";

struct VolumeDiscovery {
    root: Option<PathBuf>,
    volumes: Vec<VolumeEntry>,
    stats: DiscoveryStats,
}

/// How many NIfTI files dataset discovery found, and whether the
/// max_volume_count() cap left some of them out of `volumes`.
#[derive(Clone, Copy, Default)]
struct DiscoveryStats {
    total_discovered: usize,
    truncated: bool,
}

struct RootDiscovery {
    volumes: Vec<VolumeEntry>,
    stats: DiscoveryStats,
}

#[derive(Clone)]
struct NiftiHeader {
    shape: [u16; 3],
    spacing: [f32; 3],
    dtype: String,
    /// "freesurfer": the voxels are codes of FreeSurfer's colour table.
    intent_name: String,
    little_endian: bool,
    datatype_code: i16,
    bitpix: i16,
    vox_offset: usize,
    scl_slope: f32,
    scl_inter: f32,
    flipped: [bool; 3],
}

fn max_volume_count() -> usize {
    std::env::var("NEUROVUE_MAX_VOLUMES")
        .ok()
        .and_then(|value| value.parse::<usize>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(DEFAULT_MAX_VOLUMES)
}

fn discover_volumes() -> VolumeDiscovery {
    let max_volumes = max_volume_count();
    for root in discovery_roots() {
        let RootDiscovery { mut volumes, stats } = discover_volumes_in_root(&root, max_volumes);
        if !volumes.is_empty() {
            let root = if root.is_file() {
                root.parent().map(FsPath::to_path_buf)
            } else {
                Some(root)
            }
            .map(|path| fs::canonicalize(&path).unwrap_or(path));
            append_working_derivatives(&mut volumes, root.as_deref());
            return VolumeDiscovery {
                root,
                volumes,
                stats,
            };
        }
    }

    // Nothing to open: start empty and let the Welcome screen offer the bundled
    // sample. Working derivatives are not restored here, since with no dataset
    // root every saved derivative would claim to belong.
    VolumeDiscovery {
        root: None,
        volumes: Vec::new(),
        stats: DiscoveryStats {
            total_discovered: 0,
            truncated: false,
        },
    }
}

fn append_working_derivatives(volumes: &mut Vec<VolumeEntry>, dataset_root: Option<&FsPath>) {
    let output_dir = working_derivatives_dir();
    let entries = match fs::read_dir(&output_dir) {
        Ok(entries) => entries,
        Err(_) => return,
    };
    let mut paths = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_file() && is_nifti_path(path))
        .collect::<Vec<_>>();

    paths.sort();
    for path in paths {
        if let Some(entry) = working_derivative_entry(&path, &output_dir, volumes, dataset_root) {
            volumes.push(entry);
        }
    }
}

fn working_derivative_entry(
    output_path: &FsPath,
    output_root: &FsPath,
    volumes: &[VolumeEntry],
    dataset_root: Option<&FsPath>,
) -> Option<VolumeEntry> {
    let sidecar_path = nifti_json_sidecar_path(output_path);
    let metadata = read_json_sidecar(&sidecar_path)?;
    if !metadata
        .get("NeuroVueGenerated")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return None;
    }
    if metadata
        .get("DerivativeType")
        .and_then(Value::as_str)
        .is_some_and(|kind| kind != "working")
    {
        return None;
    }

    let source_path = metadata
        .get("SourceImage")
        .and_then(Value::as_str)
        .and_then(|path| fs::canonicalize(path).ok())?;
    if !source_belongs_to_dataset(&source_path, dataset_root) {
        return None;
    }
    let output_path = fs::canonicalize(output_path).ok()?;
    if volumes.iter().any(|volume| {
        volume
            .source_path
            .as_deref()
            .is_some_and(|path| same_canonical_path(path, &output_path))
    }) {
        return None;
    }

    let header = read_nifti_header(&output_path)?;
    let output_parent = output_path.parent().unwrap_or(output_root);
    let output_id = volume_id(&output_path, output_root);
    let operation = metadata
        .get("NeuroVueOperation")
        .and_then(Value::as_str)
        .unwrap_or("operation")
        .to_string();
    Some(derived_volume_entry(
        volumes,
        &output_id,
        &output_path,
        output_parent,
        &source_path,
        operation,
        &header,
        "Restored derivative",
    ))
}

fn source_belongs_to_dataset(source_path: &FsPath, dataset_root: Option<&FsPath>) -> bool {
    dataset_root
        .map(|root| source_path.starts_with(root))
        .unwrap_or(true)
}

fn nifti_json_sidecar_path(path: &FsPath) -> PathBuf {
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("volume.nii.gz");
    let stem = strip_nifti_file_suffix(file_name);
    path.with_file_name(format!("{stem}.json"))
}

fn strip_nifti_file_suffix(value: &str) -> &str {
    value
        .strip_suffix(".nii.gz")
        .or_else(|| value.strip_suffix(".nii"))
        .unwrap_or(value)
}

fn discovery_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for key in ["NEUROVUE_BIDS_ROOT", "NEUROVUE_DATASET_ROOT"] {
        if let Some(value) = std::env::var_os(key) {
            roots.extend(std::env::split_paths(&value));
        }
    }

    // When launched under NeuroFlow, auto-discover the dataset named in the
    // session context (composes with the NEUROVUE_* env vars above, takes
    // priority over the development fallbacks below).
    roots.extend(neuroflow_dataset_roots());

    // Developer checkouts, probed in debug builds only: a release build must not
    // silently open whatever happens to sit at these paths on a user's machine.
    #[cfg(debug_assertions)]
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        roots.extend([
            home.join("Dev/NiivueRL/data/ds000030_t1w"),
            home.join("Dev/bids-examples/ds000117"),
            home.join("Dev/bids-examples/ds007"),
            home.join("Dev/mono/packages/dev-images/images/volumes/mni152.nii.gz"),
            home.join("Dev/mono/apps/medgfx/medgfx/mni152.nii.gz"),
            home.join(
                "Dev/niivue/niivue/packages/niivue-desktop/resources/images/standard/mni152.nii.gz",
            ),
            home.join("Dev/niivue/niivue/packages/niivue/demos/images/mni152.nii.gz"),
            home.join("Dev/niivue-demo-images/mni152.nii.gz"),
        ]);
    }

    roots
}

fn discover_volumes_in_root(root: &FsPath, max_volumes: usize) -> RootDiscovery {
    if root.is_file() && is_nifti_path(root) {
        return RootDiscovery {
            volumes: volume_entry(root, root.parent().unwrap_or_else(|| FsPath::new("")))
                .into_iter()
                .collect(),
            stats: DiscoveryStats {
                total_discovered: 1,
                truncated: false,
            },
        };
    }

    if !root.is_dir() {
        return RootDiscovery {
            volumes: Vec::new(),
            stats: DiscoveryStats::default(),
        };
    }

    // Collect every candidate and sort before applying the cap, so which files
    // make the cut depends on their relative paths, not on read_dir order.
    let mut paths = Vec::new();
    collect_nifti_paths(root, &mut paths, &mut HashSet::new());
    paths.sort();

    let mut volumes = Vec::new();
    let mut examined = 0;
    for path in &paths {
        if volumes.len() >= max_volumes {
            break;
        }
        examined += 1;
        volumes.extend(volume_entry(path, root));
    }
    disambiguate_volume_ids(&mut volumes, root);
    RootDiscovery {
        volumes,
        stats: DiscoveryStats {
            total_discovered: paths.len(),
            truncated: examined < paths.len(),
        },
    }
}

/// Make discovered ids unique. `volume_id()` maps `x.nii` beside `x.nii.gz`, or
/// `a__b.nii` beside `a/b.nii`, to the same id. Ids are persisted in
/// `.nvb`s, so only colliding entries change: in relative-path order the
/// first keeps the plain id and each later one gets `~` plus an FNV-1a hash of
/// its relative path (with extension). Mirrored by `bundleVolumeIds()` in
/// src/domain/bundle.ts; keep the two in sync.
fn disambiguate_volume_ids(volumes: &mut [VolumeEntry], root: &FsPath) {
    let relative_path = |volume: &VolumeEntry| -> String {
        let path = volume.source_path.as_deref().unwrap_or(FsPath::new(""));
        path.strip_prefix(root)
            .unwrap_or(path)
            .components()
            .map(|component| component.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/")
    };
    let mut order: Vec<usize> = (0..volumes.len()).collect();
    order.sort_by_cached_key(|&index| relative_path(&volumes[index]));

    let mut taken: HashSet<String> = volumes.iter().map(|volume| volume.id.clone()).collect();
    let mut kept = HashSet::new();
    for index in order {
        if kept.insert(volumes[index].id.clone()) {
            continue;
        }
        let base = format!(
            "{}~{:08x}",
            volumes[index].id,
            fnv1a_32(relative_path(&volumes[index]).as_bytes())
        );
        let mut candidate = base.clone();
        let mut suffix = 2;
        while taken.contains(&candidate) {
            candidate = format!("{base}_{suffix}");
            suffix += 1;
        }
        taken.insert(candidate.clone());
        kept.insert(candidate.clone());
        volumes[index].id = candidate;
    }
}

/// 32-bit FNV-1a; small enough to mirror exactly in TypeScript.
fn fnv1a_32(bytes: &[u8]) -> u32 {
    let mut hash: u32 = 0x811c9dc5;
    for byte in bytes {
        hash ^= u32::from(*byte);
        hash = hash.wrapping_mul(0x01000193);
    }
    hash
}

/// `visited` holds canonical directories already walked, so a symlinked directory loop
/// (or two links to the same tree) is walked once instead of recursing until ELOOP.
fn collect_nifti_paths(root: &FsPath, paths: &mut Vec<PathBuf>, visited: &mut HashSet<PathBuf>) {
    let Ok(canonical) = fs::canonicalize(root) else {
        return;
    };
    if !visited.insert(canonical) {
        return;
    }
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(_) => return,
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with('.'))
        {
            continue;
        }

        if path.is_dir() {
            collect_nifti_paths(&path, paths, visited);
        } else if is_nifti_path(&path) {
            paths.push(path);
        }
    }
}

fn volume_entry(path: &FsPath, root: &FsPath) -> Option<VolumeEntry> {
    let header = read_nifti_header(path)?;
    let id = volume_id(path, root);
    let cache_signature = source_cache_signature(&id, path, &header);
    let label = path
        .strip_prefix(root)
        .ok()
        .and_then(|relative| relative.to_str())
        .or_else(|| path.file_name().and_then(|name| name.to_str()))
        .unwrap_or(&id)
        .to_string();

    Some(VolumeEntry {
        id,
        label,
        role: VolumeRole::Source,
        format: "nifti".to_string(),
        shape: header.shape,
        spacing: header.spacing,
        dtype: header.dtype,
        intent_name: header.intent_name,
        source_path: Some(path.to_path_buf()),
        cache_signature,
        sidecar_paths: find_json_sidecars(path, root),
        derived_from: None,
        derivation: None,
    })
}

fn overlay_volume_label(path: &FsPath, root: &FsPath, fallback_id: &str) -> String {
    let label = path
        .strip_prefix(root)
        .ok()
        .and_then(|relative| relative.to_str())
        .or_else(|| path.file_name().and_then(|name| name.to_str()))
        .unwrap_or(fallback_id);
    format!("Overlay / {label}")
}

fn volume_levels(base_url: &str, encoded_id: &str, volume: &VolumeEntry) -> Vec<Value> {
    let max_level = max_pyramid_level(volume.shape);

    (0..=max_level)
        .map(|level| {
            let factor = pyramid_factor(level);
            let shape = downsampled_shape(volume.shape, factor);
            let spacing = [
                volume.spacing[0] * factor as f32,
                volume.spacing[1] * factor as f32,
                volume.spacing[2] * factor as f32,
            ];
            let raw = if level == 0 {
                raw_volume_url(base_url, encoded_id, volume)
            } else {
                format!(
                    "{base_url}/volumes/{encoded_id}/{}/levels/{level}/raw.nii",
                    volume_url_token(volume)
                )
            };

            json!({
                "level": level,
                "factor": factor,
                "shape": shape,
                "spacing": spacing,
                "ready": true,
                "bytes": null,
                "raw": raw,
            })
        })
        .collect()
}

fn max_pyramid_level(shape: [u16; 3]) -> u8 {
    (0..=MAX_PYRAMID_LEVEL)
        .take_while(|level| {
            let factor = pyramid_factor(*level);
            shape
                .iter()
                .all(|dimension| usize::from(*dimension).div_ceil(factor) >= 8)
        })
        .last()
        .unwrap_or(0)
}

fn clamp_pyramid_level(level: u8, shape: [u16; 3]) -> u8 {
    level.min(max_pyramid_level(shape))
}

fn pyramid_factor(level: u8) -> usize {
    1_usize << usize::from(level)
}

fn downsampled_shape(shape: [u16; 3], factor: usize) -> [u16; 3] {
    [
        usize_to_u16(usize::from(shape[0]).div_ceil(factor)),
        usize_to_u16(usize::from(shape[1]).div_ceil(factor)),
        usize_to_u16(usize::from(shape[2]).div_ceil(factor)),
    ]
}

fn usize_to_u16(value: usize) -> u16 {
    value.min(usize::from(u16::MAX)) as u16
}

fn is_nifti_path(path: &FsPath) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.ends_with(".nii") || name.ends_with(".nii.gz"))
}

fn raw_volume_url(base_url: &str, encoded_id: &str, volume: &VolumeEntry) -> String {
    format!(
        "{}/volumes/{}/{}/raw{}",
        base_url,
        encoded_id,
        volume_url_token(volume),
        raw_volume_suffix(volume.source_path.as_deref())
    )
}

fn raw_volume_suffix(path: Option<&FsPath>) -> &'static str {
    if path
        .and_then(|path| path.file_name())
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.ends_with(".nii"))
    {
        ".nii"
    } else {
        ".nii.gz"
    }
}

fn raw_volume_content_type(path: &FsPath) -> HeaderValue {
    if raw_volume_suffix(Some(path)) == ".nii.gz" {
        HeaderValue::from_static("application/x.nifti+gzip")
    } else {
        HeaderValue::from_static("application/x.nifti")
    }
}

fn volume_id(path: &FsPath, root: &FsPath) -> String {
    let relative = path.strip_prefix(root).unwrap_or(path);
    strip_nifti_extension(relative)
        .to_string_lossy()
        .replace(std::path::MAIN_SEPARATOR, "__")
}

fn unique_volume_id(volumes: &[VolumeEntry], base: &str) -> String {
    if !volumes.iter().any(|volume| volume.id == base) {
        return base.to_string();
    }

    for suffix in 2.. {
        let candidate = format!("{base}_{suffix}");
        if !volumes.iter().any(|volume| volume.id == candidate) {
            return candidate;
        }
    }

    base.to_string()
}

fn same_canonical_path(left: &FsPath, right: &FsPath) -> bool {
    fs::canonicalize(left)
        .map(|path| path == right)
        .unwrap_or_else(|_| left == right)
}

fn strip_nifti_extension(path: &FsPath) -> PathBuf {
    let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
        return path.to_path_buf();
    };
    let stem = file_name
        .strip_suffix(".nii.gz")
        .or_else(|| file_name.strip_suffix(".nii"))
        .unwrap_or(file_name);
    path.with_file_name(stem)
}

fn find_json_sidecars(path: &FsPath, root: &FsPath) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    let mut seen = HashSet::new();

    push_sidecar_candidate(&mut candidates, &mut seen, path.with_extension("json"));

    if let Some(file_name) = path.file_name().and_then(|name| name.to_str()) {
        push_sidecar_candidate(
            &mut candidates,
            &mut seen,
            path.with_file_name(format!("{file_name}.json")),
        );

        if let Some(stem) = file_name
            .strip_suffix(".nii.gz")
            .or_else(|| file_name.strip_suffix(".nii"))
        {
            push_sidecar_candidate(
                &mut candidates,
                &mut seen,
                path.with_file_name(format!("{stem}.json")),
            );

            let inherited = inherited_bids_sidecar_names(stem);
            for ancestor in sidecar_ancestors(path, root) {
                for name in &inherited {
                    push_sidecar_candidate(&mut candidates, &mut seen, ancestor.join(name));
                }
            }
        }
    }

    candidates
        .into_iter()
        // The Mac sandbox shows files it won't let us read; one would fail the export.
        .filter(|candidate| candidate.is_file() && fs::File::open(candidate).is_ok())
        .collect()
}

fn push_sidecar_candidate(
    candidates: &mut Vec<PathBuf>,
    seen: &mut HashSet<PathBuf>,
    candidate: PathBuf,
) {
    if seen.insert(candidate.clone()) {
        candidates.push(candidate);
    }
}

fn sidecar_ancestors(path: &FsPath, root: &FsPath) -> Vec<PathBuf> {
    let mut ancestors = Vec::new();
    let mut current = path.parent();

    while let Some(dir) = current {
        ancestors.push(dir.to_path_buf());
        if dir == root {
            break;
        }
        current = dir.parent();
    }

    ancestors
}

fn inherited_bids_sidecar_names(stem: &str) -> Vec<String> {
    let mut names = Vec::new();
    let mut seen = HashSet::new();
    let parts = stem.split('_').collect::<Vec<_>>();
    let Some(suffix) = parts.last().copied() else {
        return names;
    };
    let entity_parts = &parts[..parts.len().saturating_sub(1)];
    let preferred_keys = [
        "task", "acq", "ce", "rec", "dir", "echo", "part", "space", "res", "desc",
    ];

    for key in preferred_keys {
        let selected = entity_parts
            .iter()
            .copied()
            .filter(|part| part.starts_with(&format!("{key}-")))
            .collect::<Vec<_>>();
        if !selected.is_empty() {
            push_sidecar_name(
                &mut names,
                &mut seen,
                &format!("{}_{}.json", selected.join("_"), suffix),
            );
        }
    }

    let non_identity = entity_parts
        .iter()
        .copied()
        .filter(|part| !part.starts_with("sub-") && !part.starts_with("ses-"))
        .collect::<Vec<_>>();
    if !non_identity.is_empty() {
        push_sidecar_name(
            &mut names,
            &mut seen,
            &format!("{}_{}.json", non_identity.join("_"), suffix),
        );
    }
    push_sidecar_name(&mut names, &mut seen, &format!("{suffix}.json"));

    names
}

fn push_sidecar_name(names: &mut Vec<String>, seen: &mut HashSet<String>, name: &str) {
    if seen.insert(name.to_string()) {
        names.push(name.to_string());
    }
}

fn read_nifti_header(path: &FsPath) -> Option<NiftiHeader> {
    let mut header = [0_u8; 348];
    if path
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.ends_with(".gz"))
    {
        let file = File::open(path).ok()?;
        let mut decoder = GzDecoder::new(file);
        decoder.read_exact(&mut header).ok()?;
    } else {
        let mut file = File::open(path).ok()?;
        file.read_exact(&mut header).ok()?;
    }

    parse_nifti_header(&header)
}

/// Voxel-count ceiling for a source volume before it is fully decompressed into
/// memory. A pathologically large file would otherwise OOM the server (the read
/// alone, plus the f32 working buffers in pyramid/render). Generous enough for
/// real brain data (~800^3); overridable via NEUROVUE_MAX_SOURCE_VOXELS.
const DEFAULT_MAX_SOURCE_VOXELS: usize =
    if cfg!(target_os = "ios") { 128 } else { 512 } * 1024 * 1024;

fn max_source_voxels() -> usize {
    std::env::var("NEUROVUE_MAX_SOURCE_VOXELS")
        .ok()
        .and_then(|raw| raw.parse::<usize>().ok())
        .filter(|&voxels| voxels > 0)
        .unwrap_or(DEFAULT_MAX_SOURCE_VOXELS)
}

fn is_gzipped_nifti(path: &FsPath) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.ends_with(".gz"))
}

/// Read just the 348-byte header without decompressing the whole volume.
fn peek_nifti_header_bytes(path: &FsPath) -> Option<[u8; 348]> {
    let mut header_bytes = [0u8; 348];
    if is_gzipped_nifti(path) {
        GzDecoder::new(File::open(path).ok()?)
            .read_exact(&mut header_bytes)
            .ok()?;
    } else {
        File::open(path).ok()?.read_exact(&mut header_bytes).ok()?;
    }
    Some(header_bytes)
}

/// Frames beyond the spatial dims: the product of dim[4..=dim[0]] (time,
/// components, ...), at least 1. A 4D file is read whole, so neurovue-web and
/// iOS count these toward the voxel ceiling; desktop counts one frame, as it
/// always has, so large 4D runs it opened before still open.
fn nifti_frame_count(header: &[u8; 348]) -> Option<usize> {
    let little_endian = i32::from_le_bytes(header[0..4].try_into().ok()?) == 348;
    let dim = |index: usize| -> i16 {
        let bytes = [header[40 + 2 * index], header[41 + 2 * index]];
        if little_endian {
            i16::from_le_bytes(bytes)
        } else {
            i16::from_be_bytes(bytes)
        }
    };
    let dim_count = usize::try_from(dim(0)).ok()?.min(7);
    (4..=dim_count).try_fold(1usize, |frames, index| {
        frames.checked_mul(usize::try_from(dim(index).max(1)).ok()?)
    })
}

/// Frames counted toward the voxel ceiling (see `nifti_frame_count`).
fn source_frames(header: &[u8; 348]) -> Option<usize> {
    if cfg!(any(neurovue_web, target_os = "ios")) {
        nifti_frame_count(header)
    } else {
        Some(1)
    }
}

/// The spatial voxel count, if it times `source_frames` is within `max_voxels`.
fn spatial_voxels_within(
    header: &NiftiHeader,
    header_bytes: &[u8; 348],
    max_voxels: usize,
) -> Option<usize> {
    let spatial_voxels = usize::from(header.shape[0])
        .checked_mul(usize::from(header.shape[1]))?
        .checked_mul(usize::from(header.shape[2]))?;
    (spatial_voxels.checked_mul(source_frames(header_bytes)?)? <= max_voxels)
        .then_some(spatial_voxels)
}

fn read_nifti_file(path: &FsPath) -> Option<(NiftiHeader, Vec<u8>)> {
    // Peek the header and enforce the voxel ceiling before the (potentially
    // huge) full read, so an oversized volume bails instead of OOMing.
    let header_bytes = peek_nifti_header_bytes(path)?;
    let header = parse_nifti_header(&header_bytes)?;
    let spatial_voxels = spatial_voxels_within(&header, &header_bytes, max_source_voxels())?;

    // Stop at the widest voxel (16-byte complex) in every frame, plus room for
    // header extensions: a gzip bomb, or a plain file with gigabytes appended
    // after a small header, can't read past what the header declares. All
    // frames, even where the ceiling counts one: 4D is read whole.
    let all_voxels = spatial_voxels.checked_mul(nifti_frame_count(&header_bytes)?)? as u64;
    let limit = all_voxels.saturating_mul(16).saturating_add(1 << 20);
    let file = File::open(path).ok()?;
    let reader: Box<dyn Read> = if is_gzipped_nifti(path) {
        Box::new(GzDecoder::new(file))
    } else {
        Box::new(file)
    };
    let mut bytes = Vec::new();
    reader.take(limit).read_to_end(&mut bytes).ok()?;

    if bytes.len() < 348 {
        return None;
    }
    Some((header, bytes))
}

fn parse_nifti_header(header: &[u8; 348]) -> Option<NiftiHeader> {
    let sizeof_hdr_le = i32::from_le_bytes(header[0..4].try_into().ok()?);
    let sizeof_hdr_be = i32::from_be_bytes(header[0..4].try_into().ok()?);
    let little_endian = if sizeof_hdr_le == 348 {
        true
    } else if sizeof_hdr_be == 348 {
        false
    } else {
        return None;
    };

    let read_i16 = |offset: usize| -> Option<i16> {
        let bytes: [u8; 2] = header.get(offset..offset + 2)?.try_into().ok()?;
        Some(if little_endian {
            i16::from_le_bytes(bytes)
        } else {
            i16::from_be_bytes(bytes)
        })
    };
    let read_f32 = |offset: usize| -> Option<f32> {
        let bytes: [u8; 4] = header.get(offset..offset + 4)?.try_into().ok()?;
        Some(if little_endian {
            f32::from_le_bytes(bytes)
        } else {
            f32::from_be_bytes(bytes)
        })
    };

    let dim_count = read_i16(40).unwrap_or(3).max(3) as usize;
    let shape = [
        read_i16(42).unwrap_or(1).max(1) as u16,
        read_i16(44).unwrap_or(1).max(1) as u16,
        if dim_count >= 3 {
            read_i16(46).unwrap_or(1).max(1) as u16
        } else {
            1
        },
    ];
    let spacing = [
        positive_or_one(read_f32(80).unwrap_or(1.0)),
        positive_or_one(read_f32(84).unwrap_or(1.0)),
        positive_or_one(read_f32(88).unwrap_or(1.0)),
    ];
    let datatype_code = read_i16(70).unwrap_or(0);
    let bitpix = read_i16(72).unwrap_or(0);
    let vox_offset = read_f32(108).unwrap_or(352.0).max(0.0).round() as usize;
    let scl_slope = read_f32(112).unwrap_or(1.0);
    let scl_inter = read_f32(116).unwrap_or(0.0);
    let dtype = nifti_datatype_name(datatype_code).to_string();
    let intent_name = String::from_utf8_lossy(&header[328..344])
        .trim_end_matches('\0')
        .to_string();

    Some(NiftiHeader {
        shape,
        spacing,
        dtype,
        intent_name,
        little_endian,
        datatype_code,
        bitpix,
        vox_offset,
        scl_slope,
        scl_inter,
        flipped: flipped_axes(&nifti_affine(header)),
    })
}

/// Whether each voxel axis runs toward the left, back or feet, judged by the
/// world axis it lies closest to.
fn flipped_axes(affine: &[[f64; 4]; 3]) -> [bool; 3] {
    std::array::from_fn(|axis| {
        let along = affine.map(|row| row[axis]);
        along
            .into_iter()
            .fold(0.0_f64, |best, value| {
                if value.abs() > best.abs() {
                    value
                } else {
                    best
                }
            })
            .is_sign_negative()
    })
}

fn positive_or_one(value: f32) -> f32 {
    if value.is_finite() && value > 0.0 {
        value
    } else {
        1.0
    }
}

fn nifti_datatype_name(datatype: i16) -> &'static str {
    match datatype {
        2 => "uint8",
        4 => "int16",
        8 => "int32",
        16 => "float32",
        64 => "float64",
        256 => "int8",
        512 => "uint16",
        768 => "uint32",
        1024 => "int64",
        1280 => "uint64",
        _ => "unknown",
    }
}

fn read_json_sidecar(path: &FsPath) -> Option<Value> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|body| serde_json::from_str(&body).ok())
}

fn find_volume(state: &AppState, vol_id: &str) -> Option<VolumeEntry> {
    volume_by_id(&lock_recover(&state.volumes), vol_id).cloned()
}

fn volume_by_id<'a>(volumes: &'a [VolumeEntry], vol_id: &str) -> Option<&'a VolumeEntry> {
    volumes.iter().find(|volume| volume.id == vol_id)
}

/// Look up a volume for a byte-serving route, rejecting a stale `sig`. Ids
/// repeat across datasets, so without this a request still in flight for the
/// previous dataset would be answered with the new dataset's bytes, and the
/// webview would cache them under the old dataset's URL.
fn find_signed_volume(
    state: &AppState,
    vol_id: &str,
    sig: &str,
) -> Result<VolumeEntry, StatusCode> {
    find_volume(state, vol_id)
        .filter(|volume| volume_url_token(volume) == sig)
        .ok_or(StatusCode::NOT_FOUND)
}

/// Short token identifying this exact file version, put in every byte-serving
/// URL. Derived from the discovery-time `cache_signature` (absolute path, so
/// the dataset root, plus size, mtime and content hash), which makes the URL
/// content-addressed: safe to HTTP-cache even though volume ids repeat across
/// datasets. Not persisted, so `DefaultHasher` is fine here.
fn volume_url_token(volume: &VolumeEntry) -> String {
    let mut hasher = DefaultHasher::new();
    match &volume.cache_signature {
        Some(signature) => signature.hash(&mut hasher),
        None => {
            volume.id.hash(&mut hasher);
            volume.source_path.hash(&mut hasher);
        }
    }
    format!("{:016x}", hasher.finish())
}

/// The currently-open dataset root. Every volume in the store belongs to it, so
/// it scopes the per-dataset image cache directory.
fn current_dataset_root(state: &AppState) -> Option<PathBuf> {
    lock_recover(&state.dataset_root).clone()
}

fn preview_level_for_size(size: &str) -> u8 {
    let max_dimension = requested_size_bound(size).unwrap_or(96);
    match max_dimension {
        0..=96 => 2,
        97..=192 => 2,
        193..=384 => 1,
        _ => 0,
    }
}

fn requested_size_bound(size: &str) -> Option<usize> {
    if size == "full" || size == "max" {
        return None;
    }

    let size = size.strip_prefix('!').unwrap_or(size);
    let (width, height) = size.split_once(',').unwrap_or((size, ""));
    [width.parse::<usize>().ok(), height.parse::<usize>().ok()]
        .into_iter()
        .flatten()
        .max()
}

/// Resolve (creating on first use) the per-volume build lock for a source
/// signature, so same-volume builds serialize while different volumes run free.
fn pyramid_lock_for(locks: &PyramidLocks, signature: &str) -> Arc<Mutex<()>> {
    let mut map = lock_recover(locks);
    map.entry(signature.to_string())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

fn ensure_downsampled_nifti(
    volume: &VolumeEntry,
    level: u8,
    locks: &PyramidLocks,
    dataset_root: Option<&FsPath>,
) -> Option<PathBuf> {
    let cache_path = downsampled_nifti_cache_path(volume, level, dataset_root)?;
    if cache_path.is_file() {
        return Some(cache_path);
    }

    // One decode builds every missing level up to the max, so later coarse/fine
    // requests for this volume become warm cache hits.
    let targets: Vec<u8> = (1..=max_pyramid_level(volume.shape)).collect();
    build_pyramid_levels(volume, &targets, locks, dataset_root)?;

    cache_path.is_file().then_some(cache_path)
}

/// A cached copy of a 64-bit integer source as int32, or float64 when a value
/// doesn't fit; NiiVue reads neither int64 nor uint64.
fn ensure_narrowed_nifti(
    volume: &VolumeEntry,
    locks: &PyramidLocks,
    dataset_root: Option<&FsPath>,
) -> Option<PathBuf> {
    let cache_path = downsampled_nifti_cache_path(volume, 0, dataset_root)?;
    let lock = pyramid_lock_for(locks, &source_signature(volume)?);
    let _guard = lock_recover(&lock);
    if cache_path.is_file() {
        return Some(cache_path);
    }

    let (header, mut bytes) = read_nifti_file(volume.source_path.as_ref()?)?;
    let start = header.vox_offset;
    let (datatype, bitpix) = match (header.datatype_code, header.little_endian) {
        (1024, true) => narrow_int64::<true, true>(&mut bytes, start),
        (1024, false) => narrow_int64::<true, false>(&mut bytes, start),
        (1280, true) => narrow_int64::<false, true>(&mut bytes, start),
        (1280, false) => narrow_int64::<false, false>(&mut bytes, start),
        _ => return None,
    }?;
    let narrowed: &mut [u8; 348] = bytes.get_mut(..348)?.try_into().ok()?;
    put_header_i16(narrowed, 70, datatype, header.little_endian);
    put_header_i16(narrowed, 72, bitpix, header.little_endian);

    fs::create_dir_all(cache_path.parent()?).ok()?;
    let temp_path = cache_path.with_extension(format!("nii.tmp.{}", std::process::id()));
    if fs::write(&temp_path, &bytes).is_err() || fs::rename(&temp_path, &cache_path).is_err() {
        let _ = fs::remove_file(&temp_path);
        return None;
    }
    Some(cache_path)
}

/// Narrows the voxels from `start` in place, so a large volume is held once.
/// Returns the new NIfTI datatype and bitpix.
fn narrow_int64<const SIGNED: bool, const LITTLE: bool>(
    bytes: &mut Vec<u8>,
    start: usize,
) -> Option<(i16, i16)> {
    let decode = |raw: [u8; 8]| -> i128 {
        let value = if LITTLE {
            u64::from_le_bytes(raw)
        } else {
            u64::from_be_bytes(raw)
        };
        if SIGNED {
            i128::from(value as i64)
        } else {
            i128::from(value)
        }
    };
    let voxels = bytes.get_mut(start..)?;
    let fits = voxels
        .chunks_exact(8)
        .all(|raw| i32::try_from(decode(raw.try_into().unwrap())).is_ok());
    if !fits {
        for raw in voxels.chunks_exact_mut(8) {
            let value = decode((&*raw).try_into().unwrap()) as f64;
            raw.copy_from_slice(&if LITTLE {
                value.to_le_bytes()
            } else {
                value.to_be_bytes()
            });
        }
        return Some((64, 64));
    }
    let count = voxels.len() / 8;
    for index in 0..count {
        let value = decode(voxels[index * 8..index * 8 + 8].try_into().unwrap()) as i32;
        voxels[index * 4..index * 4 + 4].copy_from_slice(&if LITTLE {
            value.to_le_bytes()
        } else {
            value.to_be_bytes()
        });
    }
    bytes.truncate(start + count * 4);
    Some((8, 32))
}

/// Decode the source NIfTI once and write any of `targets` not already cached.
/// Serialized per-volume via the signature lock; safe to call from request
/// handlers and the background warmer alike.
fn build_pyramid_levels(
    volume: &VolumeEntry,
    targets: &[u8],
    locks: &PyramidLocks,
    dataset_root: Option<&FsPath>,
) -> Option<()> {
    let signature = source_signature(volume)?;
    let lock = pyramid_lock_for(locks, &signature);
    let _guard = lock_recover(&lock);

    // Recompute pending under the lock so concurrent builders don't duplicate work.
    let pending: Vec<u8> = targets
        .iter()
        .copied()
        .filter(|&level| level >= 1)
        .filter(|&level| {
            downsampled_nifti_cache_path(volume, level, dataset_root)
                .map(|path| !path.is_file())
                .unwrap_or(false)
        })
        .collect();
    if pending.is_empty() {
        return Some(());
    }

    let source_path = volume.source_path.as_ref()?;
    let (header, bytes) = read_nifti_file(source_path)?;
    let source_header: [u8; 348] = bytes.get(..348)?.try_into().ok()?;
    let data = bytes.get(header.vox_offset..)?;
    let dim_x = usize::from(header.shape[0]);
    let dim_y = usize::from(header.shape[1]);
    let dim_z = usize::from(header.shape[2]);
    // NIFTI_INTENT_LABEL: the mean of two labels is a third, unrelated one.
    let is_labels = read_i16_value(&source_header[68..70], header.little_endian) == Some(1002);

    for level in pending {
        let cache_path = downsampled_nifti_cache_path(volume, level, dataset_root)?;
        let parent = cache_path.parent()?;
        fs::create_dir_all(parent).ok()?;
        let factor = pyramid_factor(level);
        // A label level takes the voxel nearest the block's centre, where
        // reposition_nifti_grid puts it.
        let (averaged, first) = if is_labels {
            (1, factor / 2)
        } else {
            (factor, 0)
        };
        let shape = downsampled_shape(header.shape, factor);
        let spacing = [
            header.spacing[0] * factor as f32,
            header.spacing[1] * factor as f32,
            header.spacing[2] * factor as f32,
        ];
        let output_x = usize::from(shape[0]);
        let output_y = usize::from(shape[1]);
        let output_z = usize::from(shape[2]);
        let mut voxels = Vec::with_capacity(output_x.checked_mul(output_y)?.checked_mul(output_z)?);

        for z in 0..output_z {
            let source_z = (z * factor + first).min(dim_z.saturating_sub(1));
            for y in 0..output_y {
                let source_y = (y * factor + first).min(dim_y.saturating_sub(1));
                for x in 0..output_x {
                    let source_x = (x * factor + first).min(dim_x.saturating_sub(1));
                    voxels.push(
                        average_nifti_block(
                            data, &header, source_x, source_y, source_z, averaged, dim_x, dim_y,
                            dim_z,
                        )
                        .unwrap_or(0.0),
                    );
                }
            }
        }

        // Each level voxel averages a factor-wide cube starting at x * factor,
        // so its centre sits (factor - 1) / 2 source voxels in.
        let mut level_header = source_header;
        let centre = (factor as f64 - 1.0) / 2.0;
        reposition_nifti_grid(&mut level_header, [centre; 3], factor as f64);
        let temp_path = cache_path.with_extension(format!("nii.tmp.{}", std::process::id()));
        write_nifti_f32(&temp_path, &level_header, shape, spacing, &voxels)?;
        fs::rename(&temp_path, &cache_path)
            .or_else(|_| {
                fs::copy(&temp_path, &cache_path)?;
                fs::remove_file(&temp_path)
            })
            .ok()?;
    }

    Some(())
}

/// Background-build missing pyramid levels for each source volume. Cancels as
/// soon as a newer dataset opens (generation changed) and reports volume-level
/// progress while a bounded worker pool warms different volumes in parallel.
fn spawn_pyramid_warm(
    volumes: Vec<VolumeEntry>,
    dataset_root: Option<PathBuf>,
    locks: PyramidLocks,
    generation: Arc<AtomicU64>,
    progress: Arc<Mutex<WarmProgress>>,
    my_gen: u64,
) {
    let mut completed = 0;
    let queue = volumes
        .into_iter()
        .filter(|volume| volume.source_path.is_some())
        .filter_map(|volume| {
            if warm_pyramid_targets(&volume, dataset_root.as_deref()).is_empty() {
                completed += 1;
                None
            } else {
                Some(volume)
            }
        })
        .collect::<Vec<_>>();
    let total = completed + queue.len();
    {
        let mut next = lock_recover(&progress);
        next.generation = my_gen;
        next.active = !queue.is_empty();
        next.completed = completed;
        next.total = total;
    }
    if queue.is_empty() {
        return;
    }

    let queue = Arc::new(Mutex::new(VecDeque::from(queue)));
    let dataset_root = Arc::new(dataset_root);
    let worker_count = warm_worker_count().min(total).max(1);

    for _ in 0..worker_count {
        let queue = queue.clone();
        let dataset_root = dataset_root.clone();
        let locks = locks.clone();
        let generation = generation.clone();
        let progress = progress.clone();
        std::thread::spawn(move || loop {
            if generation.load(Ordering::SeqCst) != my_gen {
                return;
            }

            let Some(volume) = lock_recover(&queue).pop_front() else {
                return;
            };
            let root = dataset_root.as_ref().as_deref();
            let targets = warm_pyramid_targets(&volume, root);
            if !targets.is_empty() {
                let _ = build_pyramid_levels(&volume, &targets, &locks, root);
            }
            mark_warm_volume_finished(&progress, &generation, my_gen);
        });
    }
}

fn warm_worker_count() -> usize {
    std::thread::available_parallelism()
        .map(|threads| (threads.get() / 2).clamp(1, 4))
        .unwrap_or(1)
}

fn warm_pyramid_targets(volume: &VolumeEntry, dataset_root: Option<&FsPath>) -> Vec<u8> {
    (1..=max_pyramid_level(volume.shape))
        .filter(|&level| {
            downsampled_nifti_cache_path(volume, level, dataset_root)
                .map(|path| !path.is_file())
                .unwrap_or(false)
        })
        .collect()
}

fn mark_warm_volume_finished(
    progress: &Arc<Mutex<WarmProgress>>,
    generation: &AtomicU64,
    my_gen: u64,
) {
    if generation.load(Ordering::SeqCst) != my_gen {
        return;
    }
    let mut progress = lock_recover(progress);
    if progress.generation != my_gen {
        return;
    }
    progress.completed = progress.completed.saturating_add(1).min(progress.total);
    if progress.completed >= progress.total {
        progress.active = false;
    }
}

fn downsampled_nifti_cache_path(
    volume: &VolumeEntry,
    level: u8,
    dataset_root: Option<&FsPath>,
) -> Option<PathBuf> {
    let signature = source_signature(volume)?;
    Some(
        dataset_cache_dir(dataset_root)
            .join(PYRAMID_CACHE_NAME)
            .join(signature)
            .join(format!("level-{level}.nii")),
    )
}

/// Cache root scoped to a dataset: `<cache_root>/datasets/<root-segment>`. This
/// keeps each dataset's image caches grouped together (so they can be located or
/// cleared as a unit) while still living outside the dataset and out of git.
fn dataset_cache_dir(dataset_root: Option<&FsPath>) -> PathBuf {
    cache_root()
        .join("datasets")
        .join(dataset_segment(dataset_root))
}

/// Total on-disk cache budget across all dataset segments. Past this, the
/// oldest dataset caches are pruned. Overridable via NEUROVUE_CACHE_BUDGET_BYTES.
const DEFAULT_CACHE_BUDGET_BYTES: u64 = 4 * 1024 * 1024 * 1024;

fn cache_budget_bytes() -> u64 {
    std::env::var("NEUROVUE_CACHE_BUDGET_BYTES")
        .ok()
        .and_then(|raw| raw.parse::<u64>().ok())
        .filter(|&bytes| bytes > 0)
        .unwrap_or(DEFAULT_CACHE_BUDGET_BYTES)
}

fn dir_size_bytes(path: &FsPath) -> u64 {
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    let mut total = 0;
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        total += if meta.is_dir() {
            dir_size_bytes(&entry.path())
        } else {
            meta.len()
        };
    }
    total
}

/// Best-effort prune of cached dataset directories once the total exceeds the
/// budget, removing oldest-modified first. The active dataset (`keep_segment`)
/// is never removed.
fn sweep_dataset_cache(keep_segment: &str) {
    let datasets_dir = cache_root().join("datasets");
    let Ok(entries) = fs::read_dir(&datasets_dir) else {
        return;
    };

    let mut segments: Vec<(PathBuf, u64, std::time::SystemTime)> = Vec::new();
    let mut total: u64 = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let size = dir_size_bytes(&path);
        let modified = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .unwrap_or(UNIX_EPOCH);
        total += size;
        segments.push((path, size, modified));
    }

    let budget = cache_budget_bytes();
    if total <= budget {
        return;
    }

    segments.sort_by_key(|(_, _, modified)| *modified); // oldest first
    for (path, size, _) in segments {
        if total <= budget {
            break;
        }
        if path.file_name().and_then(|name| name.to_str()) == Some(keep_segment) {
            continue;
        }
        if fs::remove_dir_all(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

fn dataset_segment(dataset_root: Option<&FsPath>) -> String {
    match dataset_root {
        Some(root) => {
            let name = root
                .file_name()
                .and_then(|name| name.to_str())
                .map(cache_label)
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| "dataset".to_string());
            format!("{}-{:016x}", name, stable_path_hash(root))
        }
        None => "default".to_string(),
    }
}

/// A readable cache-name prefix. Names are capped at 255 bytes and BIDS ids run
/// long; the hashes that follow keep each cache distinct.
fn cache_label(value: &str) -> String {
    let mut label = sanitize_cache_component(value);
    label.truncate(80);
    label
}

fn source_cache_signature(id: &str, source_path: &FsPath, header: &NiftiHeader) -> Option<String> {
    let metadata = fs::metadata(source_path).ok()?;
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    let content_hash = file_content_hash(source_path)?;
    Some(format!(
        "{}-{}-{}-{:016x}-{}-{:016x}",
        cache_label(id),
        metadata.len(),
        modified,
        content_hash,
        nifti_header_signature(header),
        stable_path_hash(source_path)
    ))
}

fn file_content_hash(path: &FsPath) -> Option<u64> {
    const FNV_OFFSET_BASIS: u64 = 0xcbf29ce484222325;
    const FNV_PRIME: u64 = 0x100000001b3;

    let mut file = File::open(path).ok()?;
    let mut hash = FNV_OFFSET_BASIS;
    let mut buffer = [0_u8; 64 * 1024];

    loop {
        let read = file.read(&mut buffer).ok()?;
        if read == 0 {
            break;
        }
        for byte in &buffer[..read] {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(FNV_PRIME);
        }
    }

    Some(hash)
}

fn nifti_header_signature(header: &NiftiHeader) -> String {
    format!(
        "{}x{}x{}-{:08x}-{:08x}-{:08x}-{}-{}-{}-{}-{:08x}-{:08x}",
        header.shape[0],
        header.shape[1],
        header.shape[2],
        header.spacing[0].to_bits(),
        header.spacing[1].to_bits(),
        header.spacing[2].to_bits(),
        if header.little_endian { "le" } else { "be" },
        header.datatype_code,
        header.bitpix,
        header.vox_offset,
        header.scl_slope.to_bits(),
        header.scl_inter.to_bits()
    )
}

fn source_signature(volume: &VolumeEntry) -> Option<String> {
    if let Some(signature) = &volume.cache_signature {
        return Some(signature.clone());
    }

    let source_path = volume.source_path.as_ref()?;
    let metadata = fs::metadata(source_path).ok()?;
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    Some(format!(
        "{}-{}-{}-{:016x}-{}x{}x{}-{}-{:016x}",
        cache_label(&volume.id),
        metadata.len(),
        modified,
        file_content_hash(source_path)?,
        volume.shape[0],
        volume.shape[1],
        volume.shape[2],
        sanitize_cache_component(&volume.dtype),
        stable_path_hash(source_path)
    ))
}

#[allow(clippy::too_many_arguments)]
fn disk_preview_cache_path(
    volume: &VolumeEntry,
    axis: &str,
    slice: u16,
    region: &str,
    size: &str,
    rotation: &str,
    quality_format: &str,
    level: Option<u8>,
    version: &str,
    dataset_root: Option<&FsPath>,
) -> Option<PathBuf> {
    let signature = source_signature(volume)?;
    let level_part = level
        .map(|value| value.to_string())
        .unwrap_or_else(|| "auto".to_string());
    let version_part = if version.is_empty() {
        "v".to_string()
    } else {
        sanitize_cache_component(version)
    };
    let file_name = format!(
        "{}-{}-{}-{}-{}-{}-{}-{}.bmp",
        level_part,
        sanitize_cache_component(axis),
        slice,
        sanitize_cache_component(size),
        sanitize_cache_component(region),
        sanitize_cache_component(rotation),
        sanitize_cache_component(quality_format),
        version_part,
    );
    Some(
        dataset_cache_dir(dataset_root)
            .join(PREVIEW_DISK_CACHE_NAME)
            .join(signature)
            .join(file_name),
    )
}

fn write_preview_to_disk(path: &FsPath, bytes: &[u8]) {
    let Some(parent) = path.parent() else {
        return;
    };
    if fs::create_dir_all(parent).is_err() {
        return;
    }
    let temp_path = path.with_extension(format!("bmp.tmp.{}", std::process::id()));
    if fs::write(&temp_path, bytes).is_err() {
        return;
    }
    if fs::rename(&temp_path, path).is_err() {
        let _ = fs::remove_file(&temp_path);
    }
}

pub(crate) fn stable_path_hash(path: &FsPath) -> u64 {
    let mut hasher = DefaultHasher::new();
    path.hash(&mut hasher);
    hasher.finish()
}

fn sanitize_cache_component(value: &str) -> String {
    value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.') {
                character
            } else {
                '_'
            }
        })
        .collect()
}

fn header_is_little_endian(header: &[u8; 348]) -> bool {
    i32::from_le_bytes([header[0], header[1], header[2], header[3]]) == 348
}

fn get_header_f32(header: &[u8; 348], offset: usize, le: bool) -> f64 {
    let bytes = [
        header[offset],
        header[offset + 1],
        header[offset + 2],
        header[offset + 3],
    ];
    f64::from(if le {
        f32::from_le_bytes(bytes)
    } else {
        f32::from_be_bytes(bytes)
    })
}

fn get_header_i16(header: &[u8; 348], offset: usize, le: bool) -> i16 {
    let bytes = [header[offset], header[offset + 1]];
    if le {
        i16::from_le_bytes(bytes)
    } else {
        i16::from_be_bytes(bytes)
    }
}

fn put_header_f32(header: &mut [u8; 348], offset: usize, value: f32, le: bool) {
    let bytes = if le {
        value.to_le_bytes()
    } else {
        value.to_be_bytes()
    };
    header[offset..offset + 4].copy_from_slice(&bytes);
}

fn put_header_i16(header: &mut [u8; 348], offset: usize, value: i16, le: bool) {
    let bytes = if le {
        value.to_le_bytes()
    } else {
        value.to_be_bytes()
    };
    header[offset..offset + 2].copy_from_slice(&bytes);
}

/// The qform's voxel-to-mm affine (rows of a 4x4), computed as NiiVue does.
fn qform_affine(header: &[u8; 348], le: bool) -> [[f64; 4]; 3] {
    let (mut b, mut c, mut d) = (
        get_header_f32(header, 256, le),
        get_header_f32(header, 260, le),
        get_header_f32(header, 264, le),
    );
    let norm = b * b + c * c + d * d;
    let a = if norm > 1.0 {
        let scale = 1.0 / norm.sqrt();
        (b, c, d) = (b * scale, c * scale, d * scale);
        0.0
    } else {
        (1.0 - norm).sqrt()
    };
    let rotation = [
        [
            a * a + b * b - c * c - d * d,
            2.0 * (b * c - a * d),
            2.0 * (b * d + a * c),
        ],
        [
            2.0 * (b * c + a * d),
            a * a + c * c - b * b - d * d,
            2.0 * (c * d - a * b),
        ],
        [
            2.0 * (b * d - a * c),
            2.0 * (c * d + a * b),
            a * a + d * d - c * c - b * b,
        ],
    ];
    let qfac = match get_header_f32(header, 76, le) {
        0.0 => 1.0,
        qfac => qfac,
    };
    let pixdim = [
        get_header_f32(header, 80, le),
        get_header_f32(header, 84, le),
        get_header_f32(header, 88, le) * qfac,
    ];
    let offsets = [268, 272, 276];
    std::array::from_fn(|row| {
        [
            rotation[row][0] * pixdim[0],
            rotation[row][1] * pixdim[1],
            rotation[row][2] * pixdim[2],
            get_header_f32(header, offsets[row], le),
        ]
    })
}

/// The sform's voxel-to-mm affine (its three srow rows).
fn sform_affine(header: &[u8; 348], le: bool) -> [[f64; 4]; 3] {
    std::array::from_fn(|row| {
        std::array::from_fn(|col| get_header_f32(header, 280 + (row * 4 + col) * 4, le))
    })
}

/// A NIfTI-1 header's voxel-to-mm affine, chosen the way NiiVue chooses it so
/// server-side geometry matches what the viewer draws: the qform when its code
/// is set and the sform's is lower, else the sform, else plain voxel sizes.
fn nifti_affine(header: &[u8; 348]) -> [[f64; 4]; 3] {
    let le = header_is_little_endian(header);
    let qform_code = get_header_i16(header, 252, le);
    let sform_code = get_header_i16(header, 254, le);
    if qform_code > 0 && sform_code < qform_code {
        qform_affine(header, le)
    } else if sform_code > 0 {
        sform_affine(header, le)
    } else {
        let pixdim = [
            get_header_f32(header, 80, le),
            get_header_f32(header, 84, le),
            get_header_f32(header, 88, le),
        ];
        std::array::from_fn(|row| {
            let mut out = [0.0; 4];
            out[row] = pixdim[row];
            out
        })
    }
}

/// Moves both the qform and sform of `header` so voxel `[0, 0, 0]` lands where
/// voxel `start` (in the old grid, possibly fractional) was, and scales the
/// sform's voxel size by `scale`. A crop passes its first voxel and 1; a
/// pyramid level passes its first cell's centre and the level factor (the
/// qform's voxel size comes from pixdim, which the level sets itself).
fn reposition_nifti_grid(header: &mut [u8; 348], start: [f64; 3], scale: f64) {
    let le = header_is_little_endian(header);
    let qform = qform_affine(header, le);
    for (row, offset) in [268, 272, 276].into_iter().enumerate() {
        let moved = qform[row][3] + (0..3).map(|c| qform[row][c] * start[c]).sum::<f64>();
        put_header_f32(header, offset, moved as f32, le);
    }
    let sform = sform_affine(header, le);
    for (row, srow) in sform.iter().enumerate() {
        let base = 280 + row * 16;
        for (col, value) in srow.iter().take(3).enumerate() {
            put_header_f32(header, base + col * 4, (value * scale) as f32, le);
        }
        let moved = srow[3] + (0..3).map(|c| srow[c] * start[c]).sum::<f64>();
        put_header_f32(header, base + 12, moved as f32, le);
    }
}

fn write_nifti_f32(
    path: &FsPath,
    source_header: &[u8; 348],
    shape: [u16; 3],
    spacing: [f32; 3],
    voxels: &[f32],
) -> Option<()> {
    let expected_len = usize::from(shape[0])
        .checked_mul(usize::from(shape[1]))?
        .checked_mul(usize::from(shape[2]))?;
    if voxels.len() != expected_len {
        return None;
    }

    let mut header = *source_header;
    if !header_is_little_endian(source_header) {
        // qfac, the display range, and the qform and sform with their codes.
        for field in [76..80, 124..132, 256..328] {
            for value in header[field].chunks_exact_mut(4) {
                value.reverse();
            }
        }
        for code in header[252..256].chunks_exact_mut(2) {
            code.reverse();
        }
    }
    write_i32_header(&mut header, 0, 348);
    write_i16_header(&mut header, 40, 3);
    write_i16_header(&mut header, 42, shape[0] as i16);
    write_i16_header(&mut header, 44, shape[1] as i16);
    write_i16_header(&mut header, 46, shape[2] as i16);
    write_i16_header(&mut header, 48, 1);
    write_i16_header(&mut header, 50, 1);
    write_i16_header(&mut header, 52, 1);
    write_i16_header(&mut header, 54, 1);
    write_i16_header(&mut header, 70, 16);
    write_i16_header(&mut header, 72, 32);
    if f32::from_le_bytes(header[76..80].try_into().ok()?) == 0.0 {
        write_f32_header(&mut header, 76, 1.0);
    }
    write_f32_header(&mut header, 80, spacing[0]);
    write_f32_header(&mut header, 84, spacing[1]);
    write_f32_header(&mut header, 88, spacing[2]);
    write_f32_header(&mut header, 108, 352.0);
    write_f32_header(&mut header, 112, 1.0);
    write_f32_header(&mut header, 116, 0.0);
    header[344..348].copy_from_slice(b"n+1\0");

    let mut bytes = Vec::with_capacity(352 + voxels.len() * 4);
    bytes.extend_from_slice(&header);
    bytes.extend_from_slice(&[0, 0, 0, 0]);
    for voxel in voxels {
        bytes.extend_from_slice(&voxel.to_le_bytes());
    }

    fs::write(path, bytes).ok()
}

fn write_i16_header(header: &mut [u8; 348], offset: usize, value: i16) {
    header[offset..offset + 2].copy_from_slice(&value.to_le_bytes());
}

fn write_i32_header(header: &mut [u8; 348], offset: usize, value: i32) {
    header[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
}

fn write_f32_header(header: &mut [u8; 348], offset: usize, value: f32) {
    header[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
}

fn parse_image_region(
    region: &str,
    image_width: usize,
    image_height: usize,
) -> Option<ImageRegion> {
    if image_width == 0 || image_height == 0 {
        return None;
    }
    if region == "full" {
        return Some(ImageRegion {
            x: 0,
            y: 0,
            width: image_width,
            height: image_height,
        });
    }

    let mut parts = region.split(',');
    let x = parts.next()?.parse::<usize>().ok()?;
    let y = parts.next()?.parse::<usize>().ok()?;
    let width = parts.next()?.parse::<usize>().ok()?;
    let height = parts.next()?.parse::<usize>().ok()?;
    if parts.next().is_some() || width == 0 || height == 0 {
        return None;
    }

    let end_x = x.checked_add(width)?;
    let end_y = y.checked_add(height)?;
    if x >= image_width || y >= image_height || end_x > image_width || end_y > image_height {
        return None;
    }

    Some(ImageRegion {
        x,
        y,
        width,
        height,
    })
}

fn level_image_region(
    region: ImageRegion,
    factor: usize,
    level_width: usize,
    level_height: usize,
) -> Option<ImageRegion> {
    let factor = factor.max(1);
    let x = region.x / factor;
    let y = region.y / factor;
    let end_x = region
        .x
        .checked_add(region.width)?
        .div_ceil(factor)
        .min(level_width);
    let end_y = region
        .y
        .checked_add(region.height)?
        .div_ceil(factor)
        .min(level_height);
    let width = end_x.checked_sub(x)?;
    let height = end_y.checked_sub(y)?;
    if width == 0 || height == 0 || x >= level_width || y >= level_height {
        return None;
    }

    Some(ImageRegion {
        x,
        y,
        width,
        height,
    })
}

fn render_slice_bmp(
    volume: &VolumeEntry,
    axis: &str,
    slice: u16,
    region: ImageRegion,
    size: &str,
    requested_level: Option<u8>,
    pyramid_locks: &PyramidLocks,
    decoded_level_cache: &Arc<Mutex<DecodedLevelCache>>,
    dataset_root: Option<&FsPath>,
) -> Option<Vec<u8>> {
    let level = clamp_pyramid_level(
        requested_level.unwrap_or_else(|| preview_level_for_size(size)),
        volume.shape,
    );
    let factor = pyramid_factor(level);
    let path = if level == 0 {
        volume.source_path.clone()?
    } else {
        ensure_downsampled_nifti(volume, level, pyramid_locks, dataset_root)?
    };
    let decoded = read_render_level(volume, level, &path, decoded_level_cache)?;
    let header = &decoded.header;
    let data = decoded.data.as_slice();
    let dim_x = usize::from(header.shape[0]);
    let dim_y = usize::from(header.shape[1]);
    let dim_z = usize::from(header.shape[2]);
    let bytes_per_voxel = usize::try_from(header.bitpix.max(0)).ok()?.checked_div(8)?;
    if bytes_per_voxel == 0 {
        return None;
    }

    let (native_width, native_height) = match axis {
        "axial" => (dim_x, dim_y),
        "coronal" => (dim_x, dim_z),
        "sagittal" => (dim_y, dim_z),
        _ => return None,
    };
    let region = level_image_region(region, factor, native_width, native_height)?;
    let slice_index = usize::from(slice).checked_div(factor)?;
    let voxel_count = dim_x.checked_mul(dim_y)?.checked_mul(dim_z)?;
    let required_bytes = voxel_count.checked_mul(bytes_per_voxel)?;
    if data.len() < required_bytes {
        return None;
    }

    // The voxel axes across, up and through the image. Right, front and top of
    // the head go right and up, as the viewer shows them.
    let (across, up, through) = match axis {
        "axial" => (0, 1, 2),
        "coronal" => (0, 2, 1),
        _ => (1, 2, 0),
    };
    let dims = [dim_x, dim_y, dim_z];
    let strides = [1, dim_x, dim_x * dim_y];
    let slice_start = slice_index.min(dims[through] - 1) * strides[through];
    let columns: Vec<usize> = (region.x..region.x + region.width)
        .map(|col| {
            let voxel = if header.flipped[across] {
                native_width - 1 - col
            } else {
                col
            };
            voxel * strides[across]
        })
        .collect();

    let mut values = Vec::with_capacity(region.width.checked_mul(region.height)?);
    for image_row in region.y..region.y + region.height {
        let voxel = if header.flipped[up] {
            image_row
        } else {
            native_height - 1 - image_row
        };
        let row_start = slice_start + voxel * strides[up];
        for column in &columns {
            let voxel_index = row_start + column;
            values.push(sample_nifti_value(data, header, voxel_index)?);
        }
    }

    let gray = scale_slice_to_gray(&values);
    let (output_width, output_height) = requested_image_size(size, region.width, region.height);
    let resized = if should_letterbox_preview(size) {
        resize_gray_letterboxed(
            &gray,
            region.width,
            region.height,
            output_width,
            output_height,
        )
    } else {
        resize_gray_nearest(
            &gray,
            region.width,
            region.height,
            output_width,
            output_height,
        )
    }?;
    Some(gray_bmp(output_width, output_height, &resized))
}

fn read_render_level(
    volume: &VolumeEntry,
    level: u8,
    path: &FsPath,
    decoded_level_cache: &Arc<Mutex<DecodedLevelCache>>,
) -> Option<Arc<DecodedNifti>> {
    if level == 0 {
        return decode_nifti_voxels(path);
    }

    let cache_key = format!("{}:level-{level}", source_signature(volume)?);

    if let Some(decoded) = lock_recover(decoded_level_cache).get(&cache_key) {
        return Some(decoded);
    }

    let decoded = decode_nifti_voxels(path)?;
    lock_recover(decoded_level_cache).insert(cache_key, decoded.clone());
    Some(decoded)
}

fn decode_nifti_voxels(path: &FsPath) -> Option<Arc<DecodedNifti>> {
    let (header, bytes) = read_nifti_file(path)?;
    let data = bytes.get(header.vox_offset..)?.to_vec();
    Some(Arc::new(DecodedNifti { header, data }))
}

fn voxel_linear_index(x: usize, y: usize, z: usize, dim_x: usize, dim_y: usize) -> Option<usize> {
    z.checked_mul(dim_y)?
        .checked_add(y)?
        .checked_mul(dim_x)?
        .checked_add(x)
}

fn sample_nifti_value(data: &[u8], header: &NiftiHeader, voxel_index: usize) -> Option<f32> {
    let bytes_per_voxel = usize::try_from(header.bitpix.max(0)).ok()?.checked_div(8)?;
    let offset = voxel_index.checked_mul(bytes_per_voxel)?;
    let bytes = data.get(offset..offset + bytes_per_voxel)?;
    let little = header.little_endian;

    let raw = match header.datatype_code {
        2 => f32::from(*bytes.first()?),
        4 => f32::from(read_i16_value(bytes, little)?),
        8 => read_i32_value(bytes, little)? as f32,
        16 => read_f32_value(bytes, little)?,
        64 => read_f64_value(bytes, little)? as f32,
        256 => f32::from(i8::from_ne_bytes([*bytes.first()?])),
        512 => f32::from(read_u16_value(bytes, little)?),
        768 => read_u32_value(bytes, little)? as f32,
        1024 => read_i64_value(bytes, little)? as f32,
        1280 => read_u64_value(bytes, little)? as f32,
        _ => return None,
    };

    let slope = if header.scl_slope.is_finite() && header.scl_slope != 0.0 {
        header.scl_slope
    } else {
        1.0
    };
    Some(raw.mul_add(slope, header.scl_inter))
}

#[allow(clippy::too_many_arguments)]
fn average_nifti_block(
    data: &[u8],
    header: &NiftiHeader,
    start_x: usize,
    start_y: usize,
    start_z: usize,
    factor: usize,
    dim_x: usize,
    dim_y: usize,
    dim_z: usize,
) -> Option<f32> {
    let end_x = start_x.saturating_add(factor).min(dim_x);
    let end_y = start_y.saturating_add(factor).min(dim_y);
    let end_z = start_z.saturating_add(factor).min(dim_z);
    let mut sum = 0.0_f64;
    let mut count = 0_u32;

    for z in start_z..end_z {
        for y in start_y..end_y {
            for x in start_x..end_x {
                let voxel_index = voxel_linear_index(x, y, z, dim_x, dim_y)?;
                let value = sample_nifti_value(data, header, voxel_index)?;
                if value.is_finite() {
                    sum += f64::from(value);
                    count += 1;
                }
            }
        }
    }

    if count == 0 {
        Some(0.0)
    } else {
        Some((sum / f64::from(count)) as f32)
    }
}

fn read_i16_value(bytes: &[u8], little: bool) -> Option<i16> {
    let bytes: [u8; 2] = bytes.get(..2)?.try_into().ok()?;
    Some(if little {
        i16::from_le_bytes(bytes)
    } else {
        i16::from_be_bytes(bytes)
    })
}

fn read_u16_value(bytes: &[u8], little: bool) -> Option<u16> {
    let bytes: [u8; 2] = bytes.get(..2)?.try_into().ok()?;
    Some(if little {
        u16::from_le_bytes(bytes)
    } else {
        u16::from_be_bytes(bytes)
    })
}

fn read_i32_value(bytes: &[u8], little: bool) -> Option<i32> {
    let bytes: [u8; 4] = bytes.get(..4)?.try_into().ok()?;
    Some(if little {
        i32::from_le_bytes(bytes)
    } else {
        i32::from_be_bytes(bytes)
    })
}

fn read_u32_value(bytes: &[u8], little: bool) -> Option<u32> {
    let bytes: [u8; 4] = bytes.get(..4)?.try_into().ok()?;
    Some(if little {
        u32::from_le_bytes(bytes)
    } else {
        u32::from_be_bytes(bytes)
    })
}

fn read_i64_value(bytes: &[u8], little: bool) -> Option<i64> {
    let bytes: [u8; 8] = bytes.get(..8)?.try_into().ok()?;
    Some(if little {
        i64::from_le_bytes(bytes)
    } else {
        i64::from_be_bytes(bytes)
    })
}

fn read_u64_value(bytes: &[u8], little: bool) -> Option<u64> {
    let bytes: [u8; 8] = bytes.get(..8)?.try_into().ok()?;
    Some(if little {
        u64::from_le_bytes(bytes)
    } else {
        u64::from_be_bytes(bytes)
    })
}

fn read_f32_value(bytes: &[u8], little: bool) -> Option<f32> {
    let bytes: [u8; 4] = bytes.get(..4)?.try_into().ok()?;
    Some(if little {
        f32::from_le_bytes(bytes)
    } else {
        f32::from_be_bytes(bytes)
    })
}

fn read_f64_value(bytes: &[u8], little: bool) -> Option<f64> {
    let bytes: [u8; 8] = bytes.get(..8)?.try_into().ok()?;
    Some(if little {
        f64::from_le_bytes(bytes)
    } else {
        f64::from_be_bytes(bytes)
    })
}

fn scale_slice_to_gray(values: &[f32]) -> Vec<u8> {
    let mut finite = values
        .iter()
        .copied()
        .filter(|value| value.is_finite())
        .collect::<Vec<_>>();
    if finite.is_empty() {
        return vec![0; values.len()];
    }

    finite.sort_by(|left, right| left.total_cmp(right));
    let mut low = percentile(&finite, 0.01);
    let mut high = percentile(&finite, 0.995);
    if high <= low {
        low = *finite.first().unwrap_or(&0.0);
        high = *finite.last().unwrap_or(&1.0);
    }
    let range = (high - low).max(f32::EPSILON);

    values
        .iter()
        .map(|value| {
            if !value.is_finite() {
                return 0;
            }
            (((value - low) / range) * 255.0).clamp(0.0, 255.0) as u8
        })
        .collect()
}

fn percentile(sorted: &[f32], quantile: f32) -> f32 {
    if sorted.is_empty() {
        return 0.0;
    }
    let index = ((sorted.len() - 1) as f32 * quantile.clamp(0.0, 1.0)).round() as usize;
    sorted[index]
}

fn should_letterbox_preview(size: &str) -> bool {
    !size.starts_with('!') && requested_size_bound(size).is_some()
}

fn requested_image_size(size: &str, native_width: usize, native_height: usize) -> (usize, usize) {
    const MAX_PREVIEW_DIMENSION: usize = 1024;
    let native_width = native_width.max(1);
    let native_height = native_height.max(1);
    let aspect = native_height as f64 / native_width as f64;
    let clamp_dim = |value: usize| value.clamp(1, MAX_PREVIEW_DIMENSION);

    if size == "full" || size == "max" {
        return (clamp_dim(native_width), clamp_dim(native_height));
    }

    if let Some(rest) = size.strip_prefix('!') {
        let Some((max_width, max_height)) = parse_size_pair(rest) else {
            return (clamp_dim(native_width), clamp_dim(native_height));
        };
        let scale = (max_width as f64 / native_width as f64)
            .min(max_height as f64 / native_height as f64)
            .max(0.0);
        let width = (native_width as f64 * scale).round().max(1.0) as usize;
        let height = (native_height as f64 * scale).round().max(1.0) as usize;
        return (clamp_dim(width), clamp_dim(height));
    }

    let (width_text, height_text) = size.split_once(',').unwrap_or((size, ""));
    match (
        width_text.parse::<usize>().ok(),
        height_text.parse::<usize>().ok(),
    ) {
        (Some(width), Some(height)) => (clamp_dim(width), clamp_dim(height)),
        (Some(width), None) => {
            let height = (width as f64 * aspect).round().max(1.0) as usize;
            (clamp_dim(width), clamp_dim(height))
        }
        (None, Some(height)) => {
            let width = (height as f64 / aspect).round().max(1.0) as usize;
            (clamp_dim(width), clamp_dim(height))
        }
        _ => (clamp_dim(native_width), clamp_dim(native_height)),
    }
}

fn parse_size_pair(value: &str) -> Option<(usize, usize)> {
    let (width, height) = value.split_once(',')?;
    Some((width.parse().ok()?, height.parse().ok()?))
}

fn resize_gray_letterboxed(
    gray: &[u8],
    source_width: usize,
    source_height: usize,
    output_width: usize,
    output_height: usize,
) -> Option<Vec<u8>> {
    const PREVIEW_BACKGROUND_GRAY: u8 = 5;

    if source_width == 0 || source_height == 0 || output_width == 0 || output_height == 0 {
        return None;
    }

    if gray.len() != source_width.checked_mul(source_height)? {
        return None;
    }

    let mut output = vec![PREVIEW_BACKGROUND_GRAY; output_width.checked_mul(output_height)?];
    let padding = preview_canvas_padding(output_width, output_height);
    let inner_width = output_width.saturating_sub(padding * 2).max(1);
    let inner_height = output_height.saturating_sub(padding * 2).max(1);
    let scale = (inner_width as f64 / source_width.max(1) as f64)
        .min(inner_height as f64 / source_height.max(1) as f64)
        .max(f64::EPSILON);
    let target_width =
        ((source_width as f64 * scale).round() as usize).clamp(1, inner_width.max(1));
    let target_height =
        ((source_height as f64 * scale).round() as usize).clamp(1, inner_height.max(1));
    let offset_x = (output_width.saturating_sub(target_width)) / 2;
    let offset_y = (output_height.saturating_sub(target_height)) / 2;

    for y in 0..target_height {
        let source_y = y * source_height / target_height;
        for x in 0..target_width {
            let source_x = x * source_width / target_width;
            let target_x = offset_x + x;
            let target_y = offset_y + y;
            output[target_y * output_width + target_x] = gray[source_y * source_width + source_x];
        }
    }

    Some(output)
}

fn preview_canvas_padding(width: usize, height: usize) -> usize {
    let side = width.min(height);
    if side < 32 {
        return 0;
    }

    let max_padding = side.saturating_sub(1) / 2;
    ((side as f64 * 0.06).round() as usize)
        .max(2)
        .min(max_padding)
}

fn resize_gray_nearest(
    gray: &[u8],
    source_width: usize,
    source_height: usize,
    output_width: usize,
    output_height: usize,
) -> Option<Vec<u8>> {
    if gray.len() != source_width.checked_mul(source_height)? {
        return None;
    }

    let mut output = vec![0_u8; output_width.checked_mul(output_height)?];
    for y in 0..output_height {
        let source_y = y * source_height / output_height;
        for x in 0..output_width {
            let source_x = x * source_width / output_width;
            output[y * output_width + x] = gray[source_y * source_width + source_x];
        }
    }
    Some(output)
}

fn gray_bmp(width: usize, height: usize, gray: &[u8]) -> Vec<u8> {
    let row_stride = (width * 3).div_ceil(4) * 4;
    let pixel_bytes = row_stride * height;
    let file_size = 14 + 40 + pixel_bytes;
    let mut bytes = Vec::with_capacity(file_size);

    bytes.extend_from_slice(b"BM");
    bytes.extend_from_slice(&(file_size as u32).to_le_bytes());
    bytes.extend_from_slice(&[0, 0, 0, 0]);
    bytes.extend_from_slice(&(54_u32).to_le_bytes());
    bytes.extend_from_slice(&(40_u32).to_le_bytes());
    bytes.extend_from_slice(&(width as i32).to_le_bytes());
    bytes.extend_from_slice(&(height as i32).to_le_bytes());
    bytes.extend_from_slice(&(1_u16).to_le_bytes());
    bytes.extend_from_slice(&(24_u16).to_le_bytes());
    bytes.extend_from_slice(&(0_u32).to_le_bytes());
    bytes.extend_from_slice(&(pixel_bytes as u32).to_le_bytes());
    bytes.extend_from_slice(&(2835_i32).to_le_bytes());
    bytes.extend_from_slice(&(2835_i32).to_le_bytes());
    bytes.extend_from_slice(&(0_u32).to_le_bytes());
    bytes.extend_from_slice(&(0_u32).to_le_bytes());

    let padding = row_stride - width * 3;
    for y in (0..height).rev() {
        let row_start = y * width;
        for x in 0..width {
            let value = gray[row_start + x];
            bytes.extend_from_slice(&[value, value, value]);
        }
        bytes.extend(std::iter::repeat_n(0, padding));
    }

    bytes
}

fn slice_dims(volume: &VolumeEntry, axis: &str) -> Option<(u16, u16)> {
    match axis {
        "axial" => Some((volume.shape[0], volume.shape[1])),
        "coronal" => Some((volume.shape[0], volume.shape[2])),
        "sagittal" => Some((volume.shape[1], volume.shape[2])),
        _ => None,
    }
}

fn slice_count(volume: &VolumeEntry, axis: &str) -> Option<u16> {
    match axis {
        "axial" => Some(volume.shape[2]),
        "coronal" => Some(volume.shape[1]),
        "sagittal" => Some(volume.shape[0]),
        _ => None,
    }
}

fn preview_svg(
    volume: &VolumeEntry,
    axis: &str,
    slice: u16,
    width: u16,
    height: u16,
    path: &ImagePath,
) -> String {
    let seed = volume.id.bytes().fold(u32::from(slice), |acc, value| {
        acc.wrapping_add(u32::from(value))
    });
    let cx = 50 + (seed % 30);
    let cy = 50 + ((seed / 3) % 28);
    let rx = 28 + ((seed / 5) % 12);
    let ry = 34 + ((seed / 7) % 10);
    let path_summary = format!(
        "{} {} {} {}",
        path.region, path.size, path.rotation, path.quality_format
    );

    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 100 100">
  <defs>
    <radialGradient id="brain" cx="48%" cy="45%" r="58%">
      <stop offset="0" stop-color="#e9f2ef"/>
      <stop offset="0.48" stop-color="#8ca9a2"/>
      <stop offset="1" stop-color="#182625"/>
    </radialGradient>
  </defs>
  <rect width="100" height="100" fill="#050808"/>
  <ellipse cx="{cx}" cy="{cy}" rx="{rx}" ry="{ry}" fill="url(#brain)" opacity="0.94"/>
  <path d="M28 53 C39 44, 48 63, 59 50 S77 56, 82 42" fill="none" stroke="#263d3a" stroke-width="2" opacity="0.55"/>
  <path d="M24 62 C36 72, 48 60, 62 72 S78 65, 84 72" fill="none" stroke="#d8e8e3" stroke-width="1.2" opacity="0.38"/>
  <text x="7" y="12" fill="#6ad3bd" font-size="5" font-family="monospace">{axis} {slice}</text>
  <text x="7" y="92" fill="#91a09e" font-size="4" font-family="monospace">{}</text>
</svg>"##,
        escape_xml(&path_summary)
    )
}

fn url_component(value: &str) -> String {
    value.replace('/', "%2F").replace(' ', "%20")
}

fn escape_xml(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

// These tests use desktop-only pieces (the `headless` module, tower), so they
// run in the desktop crate; neurovue-web (cfg neurovue_web) skips them.
#[cfg(all(test, not(neurovue_web)))]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};

    /// A fresh, empty scratch dir under the system temp dir.
    fn scratch_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("neurovue-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn glob_match_handles_stars_and_question_marks() {
        assert!(glob_match("*_T1w.nii*", "sub-01_T1w.nii.gz"));
        assert!(glob_match("sub-0?_*", "sub-07_bold.nii"));
        assert!(!glob_match("*_T1w.nii*", "sub-01_bold.nii.gz"));
        assert!(!glob_match("sub-0?", "sub-010"));
    }

    #[cfg(unix)]
    #[test]
    fn a_sidecar_we_may_not_read_is_left_out() {
        use std::os::unix::fs::PermissionsExt;
        let dir = scratch_dir("unreadable-sidecar");
        let sidecar = dir.join("sub-01_T1w.json");
        fs::write(&sidecar, "{}").unwrap();
        let scan = dir.join("sub-01_T1w.nii.gz");
        assert_eq!(find_json_sidecars(&scan, &dir), [sidecar.clone()]);
        fs::set_permissions(&sidecar, fs::Permissions::from_mode(0o000)).unwrap();
        assert!(find_json_sidecars(&scan, &dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn headless_review_writes_patch_state_bundle_and_provenance() {
        let dir = scratch_dir("headless-review");
        let bids = dir.join("ds");
        fs::create_dir_all(&bids).unwrap();
        fs::write(
            bids.join("dataset_description.json"),
            r#"{"Name":"Tiny","BIDSVersion":"1.9.0"}"#,
        )
        .unwrap();
        write_nifti(&bids.join("sub-01/anat/sub-01_T1w.nii.gz"), [4, 4, 4], 7);
        write_nifti(&bids.join("sub-01/func/sub-01_bold.nii.gz"), [4, 4, 4], 9);
        let session = dir.join("session");
        fs::create_dir_all(&session).unwrap();
        let plane = json!({"id": "a", "label": "A", "enabled": true, "depth": 0.2, "azimuth": 0, "elevation": 0});
        let context = json!({
            "step": "review",
            "inputs": {
                "bids_dir": bids,
                "match": "*_T1w.nii*",
                "clip_planes": [plane, {"id": "b", "enabled": false}],
                "bundle": true,
            },
        });
        fs::write(session.join("context.json"), context.to_string()).unwrap();

        let outputs = crate::headless::review(session.clone()).unwrap();

        let out = session.join("outputs/review");
        assert_eq!(outputs.as_object().unwrap().len(), 3);
        let patch: Value =
            serde_json::from_slice(&fs::read(out.join("correction.patch.json")).unwrap()).unwrap();
        assert_eq!(patch["backend"], "headless");
        assert_eq!(patch["clipPlanes"], json!([plane]));
        assert!(patch["asset"]["manifest"]
            .as_str()
            .unwrap()
            .ends_with("sub-01_T1w.nii.gz"));
        let state: Value =
            serde_json::from_slice(&fs::read(out.join("review.state.json")).unwrap()).unwrap();
        assert_eq!(state["dataset"]["name"], "Tiny");
        assert_eq!(state["volumes"].as_array().unwrap().len(), 1);
        assert_eq!(state["view"]["app"]["layers"]["base"], patch["asset"]["id"]);
        let bundle = fs::read(out.join("review.nvb")).unwrap();
        assert_eq!(&bundle[30..38], b"mimetype");
        assert_eq!(&bundle[38..38 + BUNDLE_MIME.len()], BUNDLE_MIME.as_bytes());
        let read = read_unzipped(&out.join("review.nvb"), &dir.join("unzipped"));
        assert_eq!(read["allVerified"], true);
        assert_eq!(read["manifest"]["nvbundle"], "2");
        assert_eq!(read["manifest"]["resources"][0]["kind"], "volume");
        assert_eq!(read["manifest"]["views"][0]["data"], "views/v1.json");
        assert_eq!(
            read["view"]["panes"]["main"]["document"]["volumes"][0]["url"],
            patch["asset"]["id"]
        );
        assert!(read["verification"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["data"] == "views/v1.json"));
        let provenance = fs::read_to_string(session.join("provenance.jsonl")).unwrap();
        let line: Value = serde_json::from_str(provenance.lines().last().unwrap()).unwrap();
        assert_eq!(line["action"], "review.headless");
        assert_eq!(line["step"], "review");
        assert_eq!(line["outputs"], outputs);
    }

    /// Unzip a bundle into `dir` and read it in place, so tests stay out of the
    /// app's imports directory.
    fn read_unzipped(zip_path: &FsPath, dir: &FsPath) -> Value {
        ZipArchive::new(File::open(zip_path).unwrap())
            .unwrap()
            .extract(dir)
            .unwrap();
        read_bundle(dir).unwrap()
    }

    #[test]
    fn a_bundle_naming_a_file_outside_itself_is_refused() {
        let dir = scratch_dir("bundle-escape");
        let bundle = dir.join("b");
        fs::create_dir_all(bundle.join("data")).unwrap();
        fs::write(dir.join("x.gii"), b"outside").unwrap();
        for data in ["../x.gii", "%2e%2e/x.gii", "data/%2E%2E/%2e%2e/x.gii", "%2Fetc/x.gii", "/etc/x.gii"] {
            let manifest = json!({
                "nvbundle": "2",
                "resources": [{ "id": "m", "kind": "mesh", "data": data }],
            });
            fs::write(bundle.join("manifest.json"), manifest.to_string()).unwrap();
            let error = read_bundle(&bundle).unwrap_err();
            assert!(error.contains("outside itself"), "{data}: {error}");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn other_formats_and_unknown_required_extensions_are_refused() {
        let check = |manifest: Value| check_manifest(&manifest).unwrap_err();
        assert!(check(json!({ "nvbundle": "3" })).contains("newer NeuroVue"));
        assert!(check(json!({ "nvbundle": "1", "volumes": [] })).contains("old format"));
        let required = json!({ "nvbundle": "2", "extensionsRequired": ["org.lab.warp"] });
        assert!(check(required).contains("org.lab.warp"));
        assert!(check_manifest(&json!({ "nvbundle": "nvd" })).is_err());
        assert!(check_manifest(&json!({ "nvbundle": "2", "resources": [], "x-later": true })).is_ok());
        assert!(check(json!({ "nvbundle": "2" })).contains("pre-release"));
        let slide = |url: &str| {
            check_manifest(&json!({
                "nvbundle": "2",
                "extensionsRequired": [SLIDES_EXTENSION],
                "resources": [{ "id": "slide1", "kind": "slide", "url": url }],
            }))
        };
        assert!(slide("https://example.org/a.zarr").is_ok());
        assert!(slide("https://[::1]:8443/a.zarr").is_ok());
        for bad in ["file:///etc/passwd", "https:///a.zarr", "https://user@x.org/a", "https://x.org:99999/a"] {
            assert!(slide(bad).is_err(), "{bad}");
        }
        let deck = json!({
            "nvbundle": "2",
            "resources": [{ "id": "slide1", "kind": "slide", "url": "https://x.org/a" }],
            "views": [{}, {}],
        });
        assert!(check_manifest(&deck).is_err());
    }

    #[test]
    fn a_slide_view_travels_as_a_linked_resource() {
        let dir = scratch_dir("bundle-slide");
        write_nifti(&dir.join("t1.nii.gz"), [4, 4, 4], 7);
        let handle = open_offline(&json!({ "volumes": [dir.join("t1.nii.gz")] })).unwrap();
        let url = "https://example.org/slide.ome.zarr";
        let shapes = json!([{ "tool": "arrow", "points": [{ "x": 1.5, "y": 2 }, { "x": 3, "y": 4 }], "label": "" }]);
        let view = |url: &str| BundleView {
            title: String::new(),
            notes: String::new(),
            pane: json!({ "app": { "slide": {
                "url": url, "center": [10, 20], "extent": [300, 200], "shapes": shapes,
            } } }),
            thumbnail: None,
            layout: None,
        };
        let out = dir.join("slide.nvb");
        export_bundle(&handle, &out, &[], &[], &[view(url)], "2026-12-11T00:00:00Z").unwrap();
        let read = read_unzipped(&out, &dir.join("unzipped"));
        assert_eq!(read["allVerified"], true);
        assert_eq!(read["manifest"]["extensionsRequired"], json!([SLIDES_EXTENSION]));
        assert_eq!(
            read["manifest"]["resources"],
            json!([{ "id": "slide1", "kind": "slide", "url": url }])
        );
        let slide = &read["view"]["panes"]["main"]["app"]["slide"];
        assert_eq!(slide["resource"], "slide1");
        assert_eq!(slide["extent"], json!([300, 200]));
        assert_eq!(slide["shapes"], shapes);
        assert!(slide.get("url").is_none());
        let http = export_bundle(&handle, &out, &[], &[], &[view("http://a/b")], "t");
        assert!(http.is_err());
        let deck = export_bundle(&handle, &out, &[], &[], &[view(url), view(url)], "t");
        assert!(deck.is_err());
    }

    #[test]
    fn deck_steps_travel_with_their_parts_and_thumbnails() {
        let dir = scratch_dir("bundle-deck");
        write_nifti(&dir.join("t1.nii.gz"), [4, 4, 4], 7);
        let handle = open_offline(&json!({ "volumes": [dir.join("t1.nii.gz")] })).unwrap();
        let ids: Vec<String> = lock_recover(&handle.volumes)
            .iter()
            .map(|v| v.id.clone())
            .collect();
        let part = |kind: &str, id: &str, name: &str, bytes: &[u8]| BundlePart {
            sha256: stage_bundle_part(bytes).unwrap(),
            kind: kind.to_string(),
            id: id.to_string(),
            name: name.to_string(),
            base: (kind == "drawing").then(|| ids[0].clone()),
        };
        let parts = [
            part("drawing", "s1_drawing", "t1_drawing.nii", b"labels"),
            part("mesh", "mesh-1", "lh.pial", b"surface"),
            // Step 2 shows the same mesh and an unchanged drawing.
            part("mesh", "mesh-2", "lh.pial", b"surface"),
            part("drawing", "s2_drawing", "t1_drawing.nii", b"labels"),
            part("mesh", "mesh-3", "lh.pial", b"other surface"),
        ];
        let png = b"\x89PNG\r\n\x1a\nstart";
        let step = |title: &str, thumb: &[u8]| BundleView {
            title: title.to_string(),
            notes: format!("{title} notes"),
            pane: json!({ "app": { "drawing": format!("{title}_drawing") } }),
            thumbnail: Some(stage_bundle_part(thumb).unwrap()),
            layout: None,
        };
        // Step 2 shows two viewers.
        let mut two_panes = step("s2", b"\x89PNG\r\n\x1a\nnext");
        two_panes.layout = Some(PaneLayout {
            focus: "a".into(),
            panes: json!({ "b": { "app": { "viewMode": "render" } } })
                .as_object()
                .unwrap()
                .clone(),
            layout: json!({ "type": "row", "weights": [1, 1], "children": ["a", "b"] }),
            sync: json!([{ "kind": "crosshair", "members": ["a", "b"] }]),
        });
        let views = [step("s1", png), two_panes];
        let zip_path = dir.join("deck.nvb");
        let export = |parts: &[BundlePart], views: &[BundleView]| {
            export_bundle(
                &handle,
                &zip_path,
                &ids,
                parts,
                views,
                "2026-11-23T00:00:00Z",
            )
        };
        export(&parts, &views).unwrap();

        // Quick Look's walker: the start thumbnail is entry 2, at a fixed offset.
        let bytes = fs::read(&zip_path).unwrap();
        let second = 30 + 8 + BUNDLE_MIME.len();
        let name_len = u16::from_le_bytes([bytes[second + 26], bytes[second + 27]]) as usize;
        let extra_len = u16::from_le_bytes([bytes[second + 28], bytes[second + 29]]) as usize;
        assert_eq!(
            &bytes[second + 30..second + 30 + name_len],
            b"thumbs/v1.png"
        );
        let data = second + 30 + name_len + extra_len;
        assert_eq!(&bytes[data..data + png.len()], png);

        let read = read_bundle(&zip_path).unwrap();
        assert_eq!(read["allVerified"], true);
        let steps = read["views"].as_array().unwrap();
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[1]["title"], "s2");
        assert_eq!(steps[1]["notes"], "s2 notes");
        let two = &steps[1]["view"];
        assert_eq!(two["panes"]["a"]["app"]["drawing"], "s2_drawing");
        assert_eq!(two["panes"]["b"]["app"]["viewMode"], "render");
        assert_eq!(two["focus"], "a");
        assert_eq!(two["layout"]["children"], json!(["a", "b"]));
        assert!(steps[0]["thumbnail"]
            .as_str()
            .unwrap()
            .starts_with("data:image/png;base64,"));
        assert_eq!(read["view"], steps[0]["view"]);
        let resources = read["manifest"]["resources"].as_array().unwrap();
        let by_id = |id: &str| resources.iter().find(|r| r["id"] == id).unwrap();
        assert_eq!(by_id("s1_drawing")["data"], "drawings/t1_drawing.nii");
        assert_eq!(by_id("s2_drawing")["data"], "drawings/t1_drawing.nii");
        assert_eq!(by_id("s1_drawing")["base"], ids[0].as_str());
        assert_eq!(by_id("mesh-1")["data"], "meshes/lh.pial");
        assert_eq!(by_id("mesh-2")["data"], "meshes/lh.pial");
        assert_eq!(by_id("mesh-3")["data"], "meshes/1-lh.pial");
        let root = FsPath::new(read["bundlePath"].as_str().unwrap());
        assert_eq!(
            fs::read(root.join("meshes/1-lh.pial")).unwrap(),
            b"other surface"
        );
        let crate_text = fs::read(root.join("ro-crate-metadata.json")).unwrap();
        let crate_doc: Value = serde_json::from_slice(&crate_text).unwrap();
        let graph = crate_doc["@graph"].as_array().unwrap();
        let has_part: Vec<&str> = graph[1]["hasPart"]
            .as_array()
            .unwrap()
            .iter()
            .map(|part| part["@id"].as_str().unwrap())
            .collect();
        // Every carried file once, shared copies included.
        for path in [
            "manifest.json",
            "meshes/lh.pial",
            "meshes/1-lh.pial",
            "drawings/t1_drawing.nii",
            "views/v2.json",
            "thumbs/v1.png",
        ] {
            assert_eq!(has_part.iter().filter(|id| **id == path).count(), 1, "{path}");
        }
        for id in &has_part {
            assert!(graph.iter().any(|entity| entity["@id"] == *id && entity["@type"] == "File"));
        }

        let key = share_cache_key(&handle, &ids, &parts, &views);
        let mut redrawn = parts.clone();
        redrawn[0] = part("drawing", "s1_drawing", "t1_drawing.nii", b"more");
        assert_ne!(key, share_cache_key(&handle, &ids, &redrawn, &views));
        let mut renoted = views.clone();
        renoted[1].notes = "edited".to_string();
        assert_ne!(key, share_cache_key(&handle, &ids, &parts, &renoted));
        let reordered = [views[1].clone(), views[0].clone()];
        assert_ne!(key, share_cache_key(&handle, &ids, &parts, &reordered));

        let mut forged = parts[1].clone();
        forged.sha256 = "../../etc/passwd".to_string();
        assert!(export(&[forged], &views).is_err());
        let mut forged_thumb = views.clone();
        forged_thumb[0].thumbnail = Some("../../etc/passwd".to_string());
        assert!(export(&parts, &forged_thumb).is_err());
    }

    #[test]
    fn drawing_bundles_read_back_with_their_base() {
        let dir = scratch_dir("bundle-drawing");
        let base = json!({ "id": "t1", "sha256": "abc", "label": "T1" });
        let zip_path = dir.join("drawing.nvb");
        export_drawing_bundle(&zip_path, b"labels", &base, "2026-11-23T00:00:00Z").unwrap();
        let read = read_unzipped(&zip_path, &dir.join("unzipped"));
        assert_eq!(read["allVerified"], true);
        assert_eq!(read["manifest"]["kind"], "drawing");
        assert_eq!(read["manifest"]["base"], base);
        assert_eq!(read["manifest"]["resources"][0]["kind"], "drawing");
        assert!(read["view"].is_null());
    }

    #[test]
    fn document_volume_stem_strips_niivue_decorations() {
        assert_eq!(document_volume_stem("mni152.nii.gz L0", 0), "mni152");
        assert_eq!(
            document_volume_stem("Overlay / spmMotor.nii.gz L0", 1),
            "spmMotor"
        );
        assert_eq!(document_volume_stem("brain L1x.nii", 0), "brain-L1x");
        assert_eq!(document_volume_stem(" / ", 3), "volume-3");
    }

    #[test]
    fn cbor_documents_read_like_json_ones() {
        use ciborium::Value as Cbor;
        let cbor = Cbor::Map(vec![
            (Cbor::Text("calMin".into()), Cbor::Float(3.0)),
            (Cbor::Text("calMinNeg".into()), Cbor::Float(f64::NAN)),
            (
                Cbor::Text("dims".into()),
                Cbor::Array(vec![Cbor::Integer(3.into())]),
            ),
            (Cbor::Text("img".into()), Cbor::Bytes(vec![1, 2])),
            (
                Cbor::Text("lut".into()),
                Cbor::Tag(85, Box::new(Cbor::Bytes(vec![0, 0, 128, 63]))),
            ),
        ]);
        assert_eq!(
            cbor_to_document_json(cbor),
            json!({
                "calMin": 3.0,
                "calMinNeg": { "$num": "NaN" },
                "dims": [3],
                "img": { "$ta": "Uint8Array", "b64": "AQI=" },
                "lut": { "$ta": "Uint8Array", "b64": "AACAPw==" },
            })
        );
    }

    #[test]
    fn document_volume_nifti_writes_a_nifti1_header() {
        use base64::Engine;
        let volume = json!({
            "data": {
                "hdr": {
                    "dims": [3, 2, 1, 1, 1, 1, 1, 1],
                    "pixDims": [1, 2, 2, 2, 0, 0, 0, 0],
                    "datatypeCode": 2,
                    "numBitsPerVoxel": 8,
                    "scl_slope": 1,
                    "sform_code": 2,
                    "affine": [[2, 0, 0, -1], [0, 2, 0, -2], [0, 0, 2, -3], [0, 0, 0, 1]],
                },
                "img": {
                    "$ta": "Uint8Array",
                    "b64": base64::engine::general_purpose::STANDARD.encode([7u8, 9]),
                },
            },
        });
        let nifti = document_volume_nifti(&volume).unwrap();
        assert_eq!(nifti.len(), 354);
        assert_eq!(i32::from_le_bytes(nifti[0..4].try_into().unwrap()), 348);
        assert_eq!(i16::from_le_bytes(nifti[42..44].try_into().unwrap()), 2);
        assert_eq!(i16::from_le_bytes(nifti[70..72].try_into().unwrap()), 2);
        assert_eq!(
            f32::from_le_bytes(nifti[108..112].try_into().unwrap()),
            352.0
        );
        assert_eq!(
            f32::from_le_bytes(nifti[292..296].try_into().unwrap()),
            -1.0
        );
        assert_eq!(&nifti[344..348], b"n+1\0");
        assert_eq!(&nifti[352..], &[7, 9]);
    }

    #[cfg(unix)]
    #[test]
    fn symlink_loops_are_walked_once() {
        let root = scratch_dir("symlink-loop");
        fs::create_dir_all(root.join("a")).unwrap();
        fs::write(root.join("a/brain.nii"), nifti_bytes([2, 2, 2], 0)).unwrap();
        // a/loop -> .. and a/self -> . would recurse forever without the visited set.
        std::os::unix::fs::symlink("..", root.join("a/loop")).unwrap();
        std::os::unix::fs::symlink(".", root.join("a/self")).unwrap();

        let mut paths = Vec::new();
        collect_nifti_paths(&root, &mut paths, &mut HashSet::new());
        assert_eq!(paths, vec![root.join("a/brain.nii")]);
        let _ = fs::remove_dir_all(&root);
    }

    /// A minimal uint8 NIfTI-1 volume; `fill` makes otherwise-equal files differ.
    fn nifti_bytes(shape: [i16; 3], fill: u8) -> Vec<u8> {
        let mut header = [0_u8; 348];
        header[0..4].copy_from_slice(&348_i32.to_le_bytes());
        header[40..42].copy_from_slice(&3_i16.to_le_bytes());
        for (axis, dim) in shape.iter().enumerate() {
            let offset = 42 + axis * 2;
            header[offset..offset + 2].copy_from_slice(&dim.to_le_bytes());
        }
        header[70..72].copy_from_slice(&2_i16.to_le_bytes());
        header[72..74].copy_from_slice(&8_i16.to_le_bytes());
        for offset in [80, 84, 88] {
            header[offset..offset + 4].copy_from_slice(&1.0_f32.to_le_bytes());
        }
        header[108..112].copy_from_slice(&352.0_f32.to_le_bytes());
        header[112..116].copy_from_slice(&1.0_f32.to_le_bytes());
        header[344..348].copy_from_slice(b"n+1\0");
        let mut bytes = header.to_vec();
        bytes.extend_from_slice(&[0_u8; 4]);
        let voxels = shape.iter().map(|dim| *dim as usize).product::<usize>();
        bytes.extend(std::iter::repeat(fill).take(voxels));
        bytes
    }

    #[test]
    fn a_freesurfer_segmentation_keeps_its_name_and_labels() {
        let mut bytes = nifti_bytes([64, 64, 64], 10);
        bytes[68..70].copy_from_slice(&1002_i16.to_le_bytes());
        bytes[328..338].copy_from_slice(b"freesurfer");
        // 10 only at each block's corner; its centre, where the level puts the
        // voxel, is all 50.
        for (index, voxel) in bytes[352..].iter_mut().enumerate() {
            *voxel = if index % 4 == 0 { 10 } else { 50 };
        }
        let dir = scratch_dir("labels");
        let path = dir.join("aseg.nii");
        fs::write(&path, bytes).unwrap();
        let volume = volume_entry(&path, &dir).unwrap();
        assert_eq!(volume.intent_name, "freesurfer");

        let locks = PyramidLocks::default();
        let level = ensure_downsampled_nifti(&volume, 2, &locks, Some(&dir)).unwrap();
        let level = decode_nifti_voxels(&level).unwrap();
        for index in 0..16 * 16 * 16 {
            let label = sample_nifti_value(&level.data, &level.header, index);
            assert_eq!(label, Some(50.0));
        }
        let _ = fs::remove_dir_all(dataset_cache_dir(Some(&dir)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_drawing_on_a_block_is_padded_out_to_its_source() {
        // sform_code 1, scaled axes, origin `at`.
        fn with_sform(mut bytes: Vec<u8>, at: [f32; 3]) -> Vec<u8> {
            bytes[254..256].copy_from_slice(&1_i16.to_le_bytes());
            for (row, origin) in at.iter().enumerate() {
                let mut srow = [0.0_f32; 4];
                srow[row] = 2.0;
                srow[3] = *origin;
                for (col, value) in srow.iter().enumerate() {
                    let offset = 280 + row * 16 + col * 4;
                    bytes[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
                }
            }
            bytes
        }
        let dir = scratch_dir("drawing-on-block");
        let base = dir.join("base.nii");
        let drawing = dir.join("drawing.nii");
        fs::write(
            &base,
            with_sform(nifti_bytes([4, 5, 6], 0), [-10.0, 0.0, 0.0]),
        )
        .unwrap();
        // A 2x2x2 block starting at voxel (1, 2, 3).
        fs::write(
            &drawing,
            with_sform(nifti_bytes([2, 2, 2], 7), [-8.0, 4.0, 6.0]),
        )
        .unwrap();

        let out = drawing_on_base_grid(&drawing, &base).unwrap();
        let header = parse_nifti_header(out[..348].try_into().unwrap()).unwrap();
        assert_eq!(header.shape, [4, 5, 6]);
        let voxels = &out[352..];
        assert_eq!(voxels.len(), 4 * 5 * 6);
        assert_eq!(voxels.iter().filter(|v| **v == 7).count(), 8);
        assert_eq!(voxels[(3 * 5 + 2) * 4 + 1], 7);
        assert_eq!(voxels[(4 * 5 + 3) * 4 + 2], 7);

        // Its focus is the ink's busiest slices, in the base's mm.
        let mut one = out.clone();
        one[352..].fill(0);
        assert_eq!(drawing_focus_mm(&one), None);
        one[352 + (3 * 5 + 2) * 4 + 1] = 1;
        assert_eq!(drawing_focus_mm(&one), Some([-8.0, 4.0, 6.0]));

        // Off by half a voxel: not a block of it.
        fs::write(
            &drawing,
            with_sform(nifti_bytes([2, 2, 2], 7), [-9.0, 4.0, 6.0]),
        )
        .unwrap();
        assert!(drawing_on_base_grid(&drawing, &base).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    fn write_nifti(path: &FsPath, shape: [i16; 3], fill: u8) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let bytes = nifti_bytes(shape, fill);
        if path.to_string_lossy().ends_with(".gz") {
            let mut encoder = GzEncoder::new(File::create(path).unwrap(), Compression::fast());
            encoder.write_all(&bytes).unwrap();
            encoder.finish().unwrap();
        } else {
            fs::write(path, bytes).unwrap();
        }
    }

    #[test]
    fn plain_nifti_read_stops_at_the_declared_extent() {
        let dir = scratch_dir("nifti-appended");
        let path = dir.join("padded.nii");
        write_nifti(&path, [4, 4, 4], 7);
        // A valid header followed by far more data than it declares.
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(&vec![0u8; 3 << 20]).unwrap();
        drop(file);
        let (_, bytes) = read_nifti_file(&path).unwrap();
        assert!(bytes.len() <= 64 * 16 + (1 << 20));
        let _ = fs::remove_dir_all(&dir);
    }

    /// A 2x2x2 64-bit integer volume, in either byte order.
    fn int64_nifti(datatype: i16, values: [u64; 8], little: bool) -> Vec<u8> {
        let mut header: [u8; 348] = nifti_bytes([2, 2, 2], 0)[..348].try_into().unwrap();
        header[70..72].copy_from_slice(&datatype.to_le_bytes());
        header[72..74].copy_from_slice(&64_i16.to_le_bytes());
        header[254..256].copy_from_slice(&1_i16.to_le_bytes());
        for (offset, value) in [(280, -1.0_f32), (300, 1.0), (320, 1.0)] {
            header[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
        }
        if !little {
            header[0..4].reverse();
            for range in [40..48, 70..74, 252..256] {
                header[range].chunks_exact_mut(2).for_each(<[u8]>::reverse);
            }
            for range in [80..92, 108..120, 280..328] {
                header[range].chunks_exact_mut(4).for_each(<[u8]>::reverse);
            }
        }
        let mut bytes = header.to_vec();
        bytes.extend_from_slice(&[0; 4]);
        for value in values {
            bytes.extend(if little {
                value.to_le_bytes()
            } else {
                value.to_be_bytes()
            });
        }
        bytes
    }

    #[test]
    fn int64_voxels_are_narrowed_to_a_type_niivue_reads() {
        let labels = [0, 1, 2, 3, 4, 5, -7_i64 as u64, 312_782_640];
        for little in [true, false] {
            let mut bytes = int64_nifti(1024, labels, little);
            let narrowed = if little {
                narrow_int64::<true, true>(&mut bytes, 352)
            } else {
                narrow_int64::<true, false>(&mut bytes, 352)
            };
            assert_eq!(narrowed, Some((8, 32)));
            let read: Vec<i32> = bytes[352..]
                .chunks_exact(4)
                .map(|raw| read_i32_value(raw, little).unwrap())
                .collect();
            assert_eq!(read, [0, 1, 2, 3, 4, 5, -7, 312_782_640]);
        }

        // Read as signed, this would be negative.
        let mut bytes = int64_nifti(1280, [1 << 63; 8], true);
        assert_eq!(
            narrow_int64::<false, true>(&mut bytes, 352),
            Some((64, 64))
        );
        assert_eq!(
            read_f64_value(&bytes[352..], true),
            Some(2.0_f64.powi(63))
        );
    }

    #[test]
    fn previews_put_the_patients_right_on_the_right() {
        let dir = scratch_dir("preview-sides");
        for little in [true, false] {
            // Voxel x runs right to left; only the first (rightmost) is bright.
            let path = dir.join(format!("las-{little}.nii"));
            fs::write(&path, int64_nifti(1024, [9, 0, 9, 0, 9, 0, 9, 0], little)).unwrap();
            let decoded = decode_nifti_voxels(&path).unwrap();
            assert_eq!(decoded.header.flipped, [true, false, false]);

            // A level is little-endian whatever its source was.
            let source: [u8; 348] = fs::read(&path).unwrap()[..348].try_into().unwrap();
            let level = dir.join("level.nii");
            write_nifti_f32(&level, &source, [1, 1, 1], [2.0; 3], &[0.0]).unwrap();
            let level = decode_nifti_voxels(&level).unwrap();
            assert_eq!(level.header.flipped, [true, false, false]);

            let volume = volume_entry(&path, &dir).unwrap();
            let full = ImageRegion {
                x: 0,
                y: 0,
                width: 2,
                height: 2,
            };
            let bmp = render_slice_bmp(
                &volume,
                "axial",
                0,
                full,
                "full",
                Some(0),
                &Default::default(),
                &Default::default(),
                None,
            )
            .unwrap();
            // The last row: two 3-byte pixels, padded to 8.
            let row = &bmp[bmp.len() - 8..];
            assert!(row[0] < row[3], "{row:?}");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn long_bids_names_still_get_a_pyramid() {
        let dir = scratch_dir("long-name");
        let path = dir.join(format!("sub-01_{}_bold.nii", "desc-preproc_".repeat(16)));
        write_nifti(&path, [4, 4, 4], 7);
        let header = parse_nifti_header(&peek_nifti_header_bytes(&path).unwrap()).unwrap();
        let signature = source_cache_signature(&volume_id(&path, &dir), &path, &header).unwrap();
        assert!(signature.len() <= 255, "{}", signature.len());
        let _ = fs::remove_dir_all(&dir);
    }

    fn manifest_urls(volume: &VolumeEntry) -> Vec<String> {
        let base = "http://127.0.0.1:1234";
        let encoded = url_component(&volume.id);
        let mut urls = vec![
            raw_volume_url(base, &encoded, volume),
            volume_metadata_url(base, &encoded, volume),
        ];
        urls.extend(
            volume_levels(base, &encoded, volume)
                .iter()
                .map(|level| level["raw"].as_str().unwrap().to_string()),
        );
        urls
    }

    #[test]
    fn same_layout_datasets_get_distinct_urls_and_cache_keys() {
        let root_a = scratch_dir("dataset-a");
        let root_b = scratch_dir("dataset-b");
        let relative = "sub-01/anat/sub-01_T1w.nii.gz";
        write_nifti(&root_a.join(relative), [16, 16, 16], 1);
        // Same relative path and the same bytes: only the dataset root differs.
        write_nifti(&root_b.join(relative), [16, 16, 16], 1);

        let a = discover_volumes_in_root(&root_a, 16).volumes;
        let b = discover_volumes_in_root(&root_b, 16).volumes;
        assert_eq!(a.len(), 1);
        assert_eq!(b.len(), 1);
        assert_eq!(a[0].id, b[0].id, "ids are dataset-relative by design");

        assert_ne!(volume_url_token(&a[0]), volume_url_token(&b[0]));
        assert_ne!(source_signature(&a[0]), source_signature(&b[0]));
        let urls_a = manifest_urls(&a[0]);
        let urls_b = manifest_urls(&b[0]);
        assert!(urls_a.len() > 1, "expected pyramid level URLs too");
        for url in &urls_a {
            assert!(!urls_b.contains(url), "{url} is shared across datasets");
            assert!(url.contains(&volume_url_token(&a[0])));
        }

        // Rewriting the file in place yields a new token on the next discovery.
        write_nifti(&root_a.join(relative), [16, 16, 16], 2);
        let a_rewritten = discover_volumes_in_root(&root_a, 16).volumes;
        assert_ne!(volume_url_token(&a[0]), volume_url_token(&a_rewritten[0]));

        let _ = fs::remove_dir_all(&root_a);
        let _ = fs::remove_dir_all(&root_b);
    }

    #[test]
    fn colliding_ids_are_disambiguated_and_resolve_to_their_own_file() {
        let root = scratch_dir("collisions");
        write_nifti(&root.join("sub-01/brain.nii"), [20, 20, 20], 1);
        write_nifti(&root.join("sub-01/brain.nii.gz"), [12, 12, 12], 2);
        write_nifti(&root.join("sub-01__brain.nii.gz"), [10, 10, 10], 3);
        write_nifti(&root.join("sub-02/anat/sub-02_T1w.nii.gz"), [8, 8, 8], 4);

        let volumes = discover_volumes_in_root(&root, 16).volumes;
        assert_eq!(volumes.len(), 4);
        let ids: HashSet<_> = volumes.iter().map(|volume| volume.id.as_str()).collect();
        assert_eq!(ids.len(), 4, "ids must be unique: {ids:?}");

        let id_for = |relative: &str| -> String {
            volumes
                .iter()
                .find(|volume| volume.source_path.as_deref() == Some(&*root.join(relative)))
                .unwrap()
                .id
                .clone()
        };
        // First in relative-path order keeps the old plain id.
        assert_eq!(id_for("sub-01/brain.nii"), "sub-01__brain");
        assert_eq!(
            id_for("sub-01/brain.nii.gz"),
            format!("sub-01__brain~{:08x}", fnv1a_32(b"sub-01/brain.nii.gz"))
        );
        assert_eq!(
            id_for("sub-01__brain.nii.gz"),
            format!("sub-01__brain~{:08x}", fnv1a_32(b"sub-01__brain.nii.gz"))
        );

        // Each id resolves (the find_volume lookup) to its own file and bytes.
        for (relative, shape) in [
            ("sub-01/brain.nii", [20, 20, 20]),
            ("sub-01/brain.nii.gz", [12, 12, 12]),
            ("sub-01__brain.nii.gz", [10, 10, 10]),
        ] {
            let id = id_for(relative);
            let found = volume_by_id(&volumes, &id).unwrap();
            assert_eq!(found.source_path.as_deref(), Some(&*root.join(relative)));
            assert_eq!(found.shape, shape);
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn non_colliding_ids_match_the_old_scheme() {
        let root = scratch_dir("plain-ids");
        write_nifti(&root.join("sub-01/anat/sub-01_T1w.nii.gz"), [8, 8, 8], 1);
        write_nifti(&root.join("sub-01/func/sub-01_bold.nii"), [8, 8, 8], 2);
        write_nifti(&root.join("mask.nii.gz"), [8, 8, 8], 3);

        let mut ids: Vec<_> = discover_volumes_in_root(&root, 16)
            .volumes
            .into_iter()
            .map(|volume| volume.id)
            .collect();
        ids.sort();
        assert_eq!(
            ids,
            vec![
                "mask".to_string(),
                "sub-01__anat__sub-01_T1w".to_string(),
                "sub-01__func__sub-01_bold".to_string(),
            ]
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn fnv1a_32_matches_reference_vectors() {
        // Shared with bundleVolumeIds() in bundle.ts.
        assert_eq!(fnv1a_32(b""), 0x811c9dc5);
        assert_eq!(fnv1a_32(b"a"), 0xe40c292c);
        assert_eq!(fnv1a_32(b"foobar"), 0xbf9cf968);
    }

    #[test]
    fn bundle_import_dir_stays_inside_imports() {
        let imports = PathBuf::from("/data/imports");
        for name in [
            "...nvb",
            "..nvb",
            ".nvb",
            "a/../..nvb",
            "x.nvb",
        ] {
            let dir = bundle_import_dir_name(&FsPath::new("/inbox").join(name));
            let out_root = imports.join(&dir);
            assert_eq!(
                out_root.parent(),
                Some(imports.as_path()),
                "{name} -> {dir}"
            );
            assert!(!dir.starts_with('.'), "{name} -> {dir}");
        }
        // Same file name in different folders: distinct extraction dirs.
        assert_ne!(
            bundle_import_dir_name(FsPath::new("/a/scan.nvb")),
            bundle_import_dir_name(FsPath::new("/b/scan.nvb"))
        );
        assert!(bundle_import_dir_name(FsPath::new("/a/scan.nvb")).starts_with("scan-"));
    }

    fn test_state() -> AppState {
        AppState {
            base_url: "http://127.0.0.1:4242/t0ken".to_string(),
            volumes: Arc::new(Mutex::new(Vec::new())),
            dataset_root: Arc::new(Mutex::new(None)),
            discovery_stats: Arc::new(Mutex::new(DiscoveryStats::default())),
            preview_cache: Arc::new(Mutex::new(PreviewCache::default())),
            decoded_level_cache: Arc::new(Mutex::new(DecodedLevelCache::default())),
            pyramid_locks: Arc::new(Mutex::new(HashMap::new())),
            patch: Arc::new(Mutex::new(None)),
            render_semaphore: Arc::new(tokio::sync::Semaphore::new(1)),
        }
    }

    async fn status_for_host(host: Option<&str>) -> StatusCode {
        use tower::ServiceExt;
        let mut request = axum::http::Request::builder().uri("/t0ken/api");
        if let Some(host) = host {
            request = request.header(header::HOST, host);
        }
        let request = request.body(axum::body::Body::empty()).unwrap();
        build_router(test_state(), 4242, "/t0ken")
            .oneshot(request)
            .await
            .unwrap()
            .status()
    }

    #[test]
    fn signed_routes_reject_a_stale_token() {
        use tower::ServiceExt;
        let root_a = scratch_dir("stale-a");
        let root_b = scratch_dir("stale-b");
        let relative = "sub-01/anat/sub-01_dseg.nii.gz";
        write_nifti(&root_a.join(relative), [8, 8, 8], 1);
        write_nifti(&root_b.join(relative), [8, 8, 8], 1);
        let a = discover_volumes_in_root(&root_a, 16).volumes.remove(0);
        let b = discover_volumes_in_root(&root_b, 16).volumes.remove(0);
        assert_eq!(a.id, b.id);

        // Dataset B is open; URLs handed out for dataset A must not resolve.
        let state = test_state();
        *state.volumes.lock().unwrap() = vec![b.clone()];
        let base = state.base_url.clone();
        let encoded = url_component(&b.id);
        let runtime = Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            async fn status(state: &AppState, url: &str) -> StatusCode {
                let path = url.strip_prefix("http://127.0.0.1:4242").unwrap();
                let request = axum::http::Request::builder()
                    .uri(path)
                    .header(header::HOST, "127.0.0.1:4242")
                    .body(axum::body::Body::empty())
                    .unwrap();
                build_router(state.clone(), 4242, "/t0ken")
                    .oneshot(request)
                    .await
                    .unwrap()
                    .status()
            }
            for (volume, expected) in [(&b, StatusCode::OK), (&a, StatusCode::NOT_FOUND)] {
                let raw = raw_volume_url(&base, &encoded, volume);
                let metadata = volume_metadata_url(&base, &encoded, volume);
                assert_eq!(status(&state, &raw).await, expected, "{raw}");
                assert_eq!(status(&state, &metadata).await, expected, "{metadata}");
            }
        });

        let _ = fs::remove_dir_all(&root_a);
        let _ = fs::remove_dir_all(&root_b);
    }

    #[test]
    fn served_sources_obey_the_voxel_ceiling() {
        let root = scratch_dir("ceiling");
        let path = root.join("big.nii.gz");
        write_nifti(&path, [16, 16, 16], 1);
        assert_eq!(check_source_ceiling(&path, 16 * 16 * 16), Ok(()));
        assert_eq!(
            check_source_ceiling(&path, 16 * 16 * 16 - 1),
            Err(StatusCode::PAYLOAD_TOO_LARGE)
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// Every platform's packaged webview origin must be allowed: missing one
    /// leaves that platform unable to fetch its own data at all ("failed to
    /// fetch" on every open), which no other test catches because the origin
    /// only matters against a live webview. Asserts on `packaged_origins`, not
    /// `app_origins`, so a NEUROVUE_ALLOWED_ORIGINS set in the environment
    /// can't mask a missing entry.
    #[test]
    fn cors_allows_every_packaged_webview_origin() {
        let origins = packaged_origins();
        for origin in [
            // macOS, iOS, Linux.
            "tauri://localhost",
            // Windows and Android under Tauri v2.
            "http://tauri.localhost",
            // The Tauri v1 spelling on Windows.
            "https://tauri.localhost",
        ] {
            assert!(
                origins.contains(&origin),
                "{origin} is not in the CORS allowlist"
            );
        }
    }

    #[test]
    fn router_requires_the_launch_token() {
        use tower::ServiceExt;
        let runtime = Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            let request = axum::http::Request::builder()
                .uri("/api")
                .header(header::HOST, "127.0.0.1:4242")
                .body(axum::body::Body::empty())
                .unwrap();
            let response = build_router(test_state(), 4242, "/t0ken")
                .oneshot(request)
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::NOT_FOUND);
        });
    }

    #[test]
    fn router_rejects_foreign_hosts() {
        let runtime = Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            assert_eq!(
                status_for_host(Some("127.0.0.1:4242")).await,
                StatusCode::OK
            );
            assert_eq!(
                status_for_host(Some("localhost:4242")).await,
                StatusCode::OK
            );
            for host in [
                Some("attacker.rebind.example:4242"),
                Some("127.0.0.1:4243"),
                Some("127.0.0.1"),
                Some("127.0.0.1.attacker.example:4242"),
                None,
            ] {
                assert_eq!(
                    status_for_host(host).await,
                    StatusCode::FORBIDDEN,
                    "{host:?}"
                );
            }
        });
    }

    #[test]
    fn volume_cap_keeps_the_first_files_in_relative_path_order() {
        let root = scratch_dir("truncation");
        // Created in reverse so creation order can't line up with sort order.
        for subject in (1..=20).rev() {
            let relative = format!("sub-{subject:02}/anat/sub-{subject:02}_T1w.nii.gz");
            write_nifti(&root.join(relative), [4, 4, 4], subject as u8);
        }
        // An unreadable stub sorts first: skipped, it doesn't use up a slot.
        fs::write(root.join("aaa-stub.nii"), b"not a nifti").unwrap();

        let capped = discover_volumes_in_root(&root, 5);
        let labels: Vec<_> = capped
            .volumes
            .iter()
            .map(|volume| volume.label.clone())
            .collect();
        let expected: Vec<_> = (1..=5)
            .map(|subject| {
                FsPath::new(&format!("sub-{subject:02}"))
                    .join("anat")
                    .join(format!("sub-{subject:02}_T1w.nii.gz"))
                    .display()
                    .to_string()
            })
            .collect();
        assert_eq!(labels, expected);
        assert_eq!(capped.stats.total_discovered, 21);
        assert!(capped.stats.truncated);

        // Same answer every time.
        let again = discover_volumes_in_root(&root, 5);
        let again_ids: Vec<_> = again
            .volumes
            .iter()
            .map(|volume| volume.id.clone())
            .collect();
        let capped_ids: Vec<_> = capped
            .volumes
            .iter()
            .map(|volume| volume.id.clone())
            .collect();
        assert_eq!(again_ids, capped_ids);

        let all = discover_volumes_in_root(&root, 50);
        assert_eq!(all.volumes.len(), 20);
        assert_eq!(all.stats.total_discovered, 21);
        assert!(!all.stats.truncated);
    }

    #[test]
    fn same_named_scans_keep_their_own_blocks() {
        let root = scratch_dir("same-named-blocks");
        for (subject, fill) in [("sub-01", 1), ("sub-02", 2)] {
            let dir = root.join(subject);
            fs::create_dir(&dir).unwrap();
            fs::write(dir.join("brain.nii"), nifti_bytes([4, 4, 4], fill)).unwrap();
        }
        let handle = new_handle(VolumeDiscovery {
            root: None,
            volumes: Vec::new(),
            stats: DiscoveryStats::default(),
        });
        open_dataset_root(&handle, &root).unwrap();
        let corners = [[-100.0; 3], [100.0; 3]];
        let blocks = ["sub-01__brain", "sub-02__brain"].map(|id| {
            let block = crop_block(&handle, id, &corners).unwrap();
            let volumes = lock_recover(&handle.volumes);
            let volume = volumes.iter().find(|volume| volume.id == block).unwrap();
            volume.source_path.clone().unwrap()
        });
        let voxels = blocks.each_ref().map(|path| fs::read(path).unwrap()[352]);
        for path in &blocks {
            let _ = fs::remove_file(path);
        }
        let _ = fs::remove_dir_all(&root);
        assert_eq!(voxels, [1, 2]);
    }

    #[test]
    fn block_box_maps_edge_corners_to_whole_voxels() {
        // 2 mm voxels, voxel [0,0,0] at (-10, -20, -30) mm.
        let affine = [
            [2.0, 0.0, 0.0, -10.0],
            [0.0, 2.0, 0.0, -20.0],
            [0.0, 0.0, 2.0, -30.0],
        ];
        // Edges of voxels 4..7, 0..5, 2..3 (half a voxel past the centres).
        let corners: Vec<[f64; 3]> = (0..8)
            .map(|bits: usize| {
                let pick = |axis: usize, low: f64, high: f64| {
                    if bits >> axis & 1 == 1 {
                        high
                    } else {
                        low
                    }
                };
                [
                    pick(0, -10.0 + 2.0 * 3.5, -10.0 + 2.0 * 6.5),
                    pick(1, -20.0 - 1.0, -20.0 + 2.0 * 4.5),
                    pick(2, -30.0 + 2.0 * 1.5, -30.0 + 2.0 * 2.5),
                ]
            })
            .collect();
        assert_eq!(
            block_voxel_box(&affine, &corners, [10, 10, 10]),
            Some(([4, 0, 2], [3, 5, 1]))
        );
        // Clamped to the volume, and None when it misses entirely.
        let past_end: Vec<[f64; 3]> = vec![[-10.0, -20.0, -30.0], [100.0, 100.0, 100.0]];
        assert_eq!(
            block_voxel_box(&affine, &past_end, [10, 10, 10]),
            Some(([0, 0, 0], [10, 10, 10]))
        );
        assert_eq!(
            block_voxel_box(&affine, &[[500.0, 500.0, 500.0]; 2], [10, 10, 10]),
            None
        );
    }

    #[test]
    fn repositioned_grid_moves_both_affines_to_the_new_first_voxel() {
        let mut header = [0u8; 348];
        header[0..4].copy_from_slice(&348i32.to_le_bytes());
        put_header_f32(&mut header, 76, 1.0, true);
        for (offset, value) in [(80, 2.0), (84, 3.0), (88, 4.0)] {
            put_header_f32(&mut header, offset, value, true);
        }
        // Identity rotation (b = c = d = 0), offset (1, 2, 3).
        for (offset, value) in [(268, 1.0), (272, 2.0), (276, 3.0)] {
            put_header_f32(&mut header, offset, value, true);
        }
        let srow = [
            [2.0, 0.0, 0.0, 1.0],
            [0.0, 3.0, 0.0, 2.0],
            [0.0, 0.0, 4.0, 3.0],
        ];
        for (row, values) in srow.iter().enumerate() {
            for (col, value) in values.iter().enumerate() {
                put_header_f32(&mut header, 280 + (row * 4 + col) * 4, *value, true);
            }
        }
        put_header_i16(&mut header, 252, 1, true);
        put_header_i16(&mut header, 254, 2, true);

        reposition_nifti_grid(&mut header, [10.0, 0.0, 1.0], 2.0);
        let qform = qform_affine(&header, true);
        assert_eq!([qform[0][3], qform[1][3], qform[2][3]], [21.0, 2.0, 7.0]);
        let sform = sform_affine(&header, true);
        assert_eq!(sform[0], [4.0, 0.0, 0.0, 21.0]);
        assert_eq!(sform[2], [0.0, 0.0, 8.0, 7.0]);
        // sform_code (2) >= qform_code (1): NiiVue reads the sform.
        assert_eq!(nifti_affine(&header), sform);
    }

    #[test]
    fn desktop_counts_one_frame_toward_the_voxel_ceiling() {
        // A 4D header: 64 x 64 x 40 spatial, 300 time points.
        let mut header = [0u8; 348];
        header[0..4].copy_from_slice(&348i32.to_le_bytes());
        for (index, value) in [4i16, 64, 64, 40, 300].into_iter().enumerate() {
            header[40 + 2 * index..42 + 2 * index].copy_from_slice(&value.to_le_bytes());
        }
        assert_eq!(nifti_frame_count(&header), Some(300));
        assert_eq!(source_frames(&header), Some(1));
    }
}
