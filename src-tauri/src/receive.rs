// Send to iPad: a Mac on the same network offers a file, the person accepts
// or declines it here, and only then is it uploaded and opened. Unlike the
// volume server (127.0.0.1 only) this listens on the network, so nothing is
// written until the person has said yes, and only file types the page opens
// are offered at all. Connections arrive over TLS (tls.rs), each with the
// code both ends show.
//
// POST /offer {name, from, size} waits for the answer (up to OFFER_TIMEOUT)
// and returns a one-time upload token; PUT /upload/:token streams the file
// into the inbox and hands it to opened.rs like any other received file.
// Only macOS and iOS receive for now: their TLS is the OS's.
#![cfg_attr(not(any(target_os = "macos", target_os = "ios")), allow(dead_code))]

use axum::{
    body::Body,
    extract::{Path, State},
    http::StatusCode,
    routing::{post, put},
    Extension, Json, Router,
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path as FsPath, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::{Emitter, EventTarget, Manager};
use tokio::{io::AsyncWriteExt, sync::oneshot};

/// Asks the launch window to accept or decline an offer.
const OFFER_EVENT: &str = "neurovue-send-offered";
/// Tells the launch window an offer it was asked about is gone (answered,
/// timed out, or the sender gave up).
const OFFER_CLOSED_EVENT: &str = "neurovue-send-offer-closed";
/// Tells it an accepted file never arrived: the sender didn't confirm the
/// code, or its upload failed.
const LOST_EVENT: &str = "neurovue-send-lost";
const OFFER_TIMEOUT: Duration = Duration::from_secs(120);
/// For a request's head, and an offer's body: both arrive at once from a
/// real sender, so a slow one is holding the connection open.
const REQUEST_WAIT: Duration = Duration::from_secs(10);
/// An accepted offer's token lasts while its sender confirms the code (send.rs
/// ANSWER_WAIT) and reconnects.
const UPLOAD_WAIT: Duration = Duration::from_secs(180);
/// Connections served at once. A sender uses one at a time; the cap bounds
/// the sockets and file descriptors a flood of peers can take.
const MAX_CONNECTIONS: usize = 16;
/// An upload that sends nothing for this long has stalled or gone.
const UPLOAD_STALL: Duration = Duration::from_secs(30);
/// What the page can open; checked longest first so .nii.gz isn't read as .gz.
const EXTENSIONS: [&str; 4] = [".nvb", ".nii.gz", ".nvd", ".nii"];

#[derive(Deserialize)]
struct OfferRequest {
    name: String,
    from: String,
    size: u64,
}

/// What the TLS layer knows about the connection a request came on.
#[derive(Clone)]
struct Session {
    peer: String,
    /// Shown on the sender too: a match means no one sits in between.
    code: String,
}

#[derive(Clone, Serialize)]
struct OfferEvent {
    id: String,
    name: String,
    from: String,
    size: u64,
    code: String,
    address: String,
}

struct Pending {
    id: String,
    answer: oneshot::Sender<bool>,
}

struct Upload {
    offer: String,
    name: String,
    size: u64,
    expires: Instant,
}

pub(crate) struct Receiver {
    app: tauri::AppHandle,
    inbox: PathBuf,
    /// One offer at a time: the page shows one prompt.
    pending: Mutex<Option<Pending>>,
    /// Accepted offers, by upload token, until their upload starts.
    uploads: Mutex<HashMap<String, Upload>>,
    /// Listening now; replacing it stops the one before.
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    listening: Mutex<Option<crate::tls::Listener>>,
}

impl Receiver {
    fn report_lost(&self, offer: &str) {
        let _ = self.app.emit_to(
            EventTarget::webview_window(crate::MAIN_WINDOW),
            LOST_EVENT,
            offer,
        );
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Starts listening on the network and returns the port, for advertising.
/// Called again, it replaces the listener before (see `live_port`).
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub(crate) fn start(app: &tauri::AppHandle) -> std::io::Result<u16> {
    let existing = app
        .try_state::<Arc<Receiver>>()
        .map(|state| state.inner().clone());
    let receiver = existing.clone().unwrap_or_else(|| {
        Arc::new(Receiver {
            app: app.clone(),
            inbox: crate::volumetric_server::data_root().join("received"),
            pending: Mutex::new(None),
            uploads: Mutex::new(HashMap::new()),
            listening: Mutex::new(None),
        })
    });
    if existing.is_none() {
        // A quit mid-upload leaves its .part behind; no upload runs yet.
        let entries = std::fs::read_dir(&receiver.inbox).into_iter().flatten();
        for path in entries.flatten().map(|entry| entry.path()) {
            if path.extension().is_some_and(|ext| ext == "part") {
                let _ = std::fs::remove_file(path);
            }
        }
    }
    let router = Router::new()
        .route("/offer", post(offer))
        .route("/upload/:token", put(upload))
        .with_state(receiver.clone());
    let live = Arc::new(tokio::sync::Semaphore::new(MAX_CONNECTIONS));
    let listener = crate::tls::listen(move |accepted| {
        // Over the cap, dropping the connection closes it.
        let Ok(permit) = live.clone().try_acquire_owned() else {
            return;
        };
        let router = router.clone();
        tauri::async_runtime::spawn(async move {
            serve(router, accepted).await;
            drop(permit);
        });
    })?;
    let port = listener.port;
    lock(&receiver.listening).replace(listener);
    // Managed only once listening: lib.rs reads that as running.
    if existing.is_none() {
        app.manage(receiver);
    }
    Ok(port)
}

#[cfg(not(any(target_os = "macos", target_os = "ios")))]
pub(crate) fn start(_app: &tauri::AppHandle) -> std::io::Result<u16> {
    Err(std::io::Error::other("Send to iPad needs macOS or iOS"))
}

/// Serves one TLS connection's requests.
#[cfg(any(target_os = "macos", target_os = "ios"))]
async fn serve(router: Router, accepted: crate::tls::Accepted) {
    let stream = std::os::unix::net::UnixStream::from(accepted.stream);
    let Ok(stream) = stream
        .set_nonblocking(true)
        .and_then(|()| tokio::net::UnixStream::from_std(stream))
    else {
        return;
    };
    let session = Session {
        peer: accepted.peer,
        code: accepted.code,
    };
    let service = hyper_util::service::TowerToHyperService::new(router.layer(Extension(session)));
    // Without a timer hyper's header timeout never fires.
    if let Err(error) = hyper::server::conn::http1::Builder::new()
        .timer(hyper_util::rt::TokioTimer::new())
        .header_read_timeout(REQUEST_WAIT)
        .serve_connection(hyper_util::rt::TokioIo::new(stream), service)
        .await
    {
        eprintln!("NeuroVue receive: {error}");
    }
}

/// The port this device receives on, if it still listens: iOS can take a
/// suspended app's listener.
#[cfg(target_os = "ios")]
pub(crate) fn live_port(app: &tauri::AppHandle) -> Option<u16> {
    let receiver = app.try_state::<Arc<Receiver>>()?;
    let listening = lock(&receiver.listening);
    listening
        .as_ref()
        .filter(|listener| listener.alive())
        .map(|listener| listener.port)
}

/// The page's answer to the offer it was shown; false if that offer is gone.
#[tauri::command]
pub(crate) fn answer_send_offer(app: tauri::AppHandle, id: String, accept: bool) -> bool {
    let Some(receiver) = app.try_state::<Arc<Receiver>>() else {
        return false;
    };
    let mut pending = lock(&receiver.pending);
    if pending.as_ref().is_some_and(|offer| offer.id == id) {
        if let Some(offer) = pending.take() {
            return offer.answer.send(accept).is_ok();
        }
    }
    false
}

/// Clears the offer and closes its prompt however the request ends,
/// including the sender hanging up mid-wait.
struct OfferGuard<'a> {
    receiver: &'a Receiver,
    id: String,
}

impl Drop for OfferGuard<'_> {
    fn drop(&mut self) {
        let mut pending = lock(&self.receiver.pending);
        if pending.as_ref().is_some_and(|offer| offer.id == self.id) {
            pending.take();
        }
        drop(pending);
        let _ = self.receiver.app.emit_to(
            EventTarget::webview_window(crate::MAIN_WINDOW),
            OFFER_CLOSED_EVENT,
            &self.id,
        );
    }
}

/// Reports an accepted offer's file as lost unless it `arrived`, however the
/// upload ends, including the sender hanging up partway.
struct UploadGuard<'a> {
    receiver: &'a Receiver,
    offer: String,
    arrived: bool,
}

impl Drop for UploadGuard<'_> {
    fn drop(&mut self) {
        if !self.arrived {
            self.receiver.report_lost(&self.offer);
        }
    }
}

async fn offer(
    State(receiver): State<Arc<Receiver>>,
    Extension(session): Extension<Session>,
    body: Body,
) -> Result<Json<Value>, StatusCode> {
    let body = tokio::time::timeout(REQUEST_WAIT, axum::body::to_bytes(body, 4096))
        .await
        .map_err(|_| StatusCode::REQUEST_TIMEOUT)?
        .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?;
    let request: OfferRequest =
        serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
    let name = offered_name(&request.name).ok_or(StatusCode::UNSUPPORTED_MEDIA_TYPE)?;
    let id = random_token().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let (answer, answered) = oneshot::channel();
    {
        let mut pending = lock(&receiver.pending);
        if pending.is_some() {
            return Err(StatusCode::CONFLICT);
        }
        *pending = Some(Pending {
            id: id.clone(),
            answer,
        });
    }
    let _guard = OfferGuard {
        receiver: &receiver,
        id: id.clone(),
    };
    receiver
        .app
        .emit_to(
            EventTarget::webview_window(crate::MAIN_WINDOW),
            OFFER_EVENT,
            OfferEvent {
                id: id.clone(),
                name: name.clone(),
                from: request.from.chars().take(80).collect(),
                size: request.size,
                code: session.code,
                address: session.peer,
            },
        )
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;

    match tokio::time::timeout(OFFER_TIMEOUT, answered).await {
        Ok(Ok(true)) => {}
        Ok(_) => return Err(StatusCode::FORBIDDEN),
        Err(_) => return Err(StatusCode::REQUEST_TIMEOUT),
    }
    let token = random_token().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let now = Instant::now();
    let mut uploads = lock(&receiver.uploads);
    uploads.retain(|_, upload| upload.expires > now);
    uploads.insert(
        token.clone(),
        Upload {
            offer: id.clone(),
            name,
            size: request.size,
            expires: now + UPLOAD_WAIT,
        },
    );
    drop(uploads);
    let waiting = receiver.clone();
    let unused = token.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(UPLOAD_WAIT).await;
        if lock(&waiting.uploads).remove(&unused).is_some() {
            waiting.report_lost(&id);
        }
    });
    Ok(Json(json!({ "token": token })))
}

async fn upload(
    State(receiver): State<Arc<Receiver>>,
    Path(token): Path<String>,
    body: Body,
) -> StatusCode {
    let Some(upload) = lock(&receiver.uploads).remove(&token) else {
        return StatusCode::NOT_FOUND;
    };
    let mut guard = UploadGuard {
        receiver: &receiver,
        offer: upload.offer,
        arrived: false,
    };
    if upload.expires <= Instant::now() {
        return StatusCode::NOT_FOUND;
    }
    let _background = crate::background::BackgroundTask::begin("Receive");
    if let Err(error) = tokio::fs::create_dir_all(&receiver.inbox).await {
        eprintln!("NeuroVue receive: inbox: {error}");
        return StatusCode::INTERNAL_SERVER_ERROR;
    }
    let Ok((dest, part, file)) = reserve_part(&receiver.inbox, &upload.name) else {
        return StatusCode::INTERNAL_SERVER_ERROR;
    };
    match write_body(file.into(), body, upload.size).await {
        Ok(()) => {}
        Err(status) => {
            let _ = tokio::fs::remove_file(&part).await;
            return status;
        }
    }
    if tokio::fs::rename(&part, &dest).await.is_err() {
        let _ = tokio::fs::remove_file(&part).await;
        return StatusCode::INTERNAL_SERVER_ERROR;
    }
    guard.arrived = true;
    crate::opened::receive_paths(&receiver.app, vec![dest.to_string_lossy().into_owned()]);
    StatusCode::OK
}

/// Streams `body` to `file`, refusing anything but exactly `size` bytes.
async fn write_body(mut file: tokio::fs::File, body: Body, size: u64) -> Result<(), StatusCode> {
    let mut written: u64 = 0;
    let mut stream = body.into_data_stream();
    while let Some(chunk) = tokio::time::timeout(UPLOAD_STALL, stream.next())
        .await
        .map_err(|_| StatusCode::REQUEST_TIMEOUT)?
    {
        let chunk = chunk.map_err(|_| StatusCode::BAD_REQUEST)?;
        written += chunk.len() as u64;
        if written > size {
            return Err(StatusCode::PAYLOAD_TOO_LARGE);
        }
        file.write_all(&chunk)
            .await
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    }
    if written != size {
        return Err(StatusCode::BAD_REQUEST);
    }
    file.flush()
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

/// The offered file's name made safe to write: no directories, only plain
/// characters, and an extension the page opens.
fn offered_name(name: &str) -> Option<String> {
    let base = FsPath::new(name).file_name()?.to_str()?;
    let (stem, extension) = split_extension(base)?;
    let cleaned: String = stem
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let stem = cleaned.trim_start_matches(['-', '.']);
    if stem.trim_end_matches(['-', '.']).is_empty() {
        return None;
    }
    // In bytes, so "-2" and ".part" still fit in a 255-byte file name.
    let mut end = stem.len().min(120);
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    Some(format!("{}{extension}", &stem[..end]))
}

/// `name` as (stem, extension) for one of EXTENSIONS, ignoring case.
fn split_extension(name: &str) -> Option<(&str, &str)> {
    let lower = name.to_ascii_lowercase();
    EXTENSIONS
        .iter()
        .find(|extension| lower.ends_with(*extension))
        .map(|extension| name.split_at(name.len() - extension.len()))
}

/// `dir/name`, then `dir/stem-2.ext` and so on. Other picked types are numbered
/// before the first dot, which keeps `.tt.gz` and `.iwi.cbor` whole.
fn candidate_paths<'a>(dir: &'a FsPath, name: &'a str) -> impl Iterator<Item = PathBuf> + 'a {
    let (stem, extension) = split_extension(name)
        .unwrap_or_else(|| name.split_at(name.find('.').unwrap_or(name.len())));
    std::iter::once(dir.join(name))
        .chain((2..).map(move |n| dir.join(format!("{stem}-{n}{extension}"))))
}

/// `dir/name`, or `dir/stem-2.ext` and so on if that's taken.
pub(crate) fn unused_path(dir: &FsPath, name: &str) -> PathBuf {
    candidate_paths(dir, name)
        .find(|path| !path.exists())
        .expect("an unused name")
}

/// An unused final path and its newly created `.part` sibling; creating the
/// part exclusively keeps overlapping uploads of one name apart.
fn reserve_part(dir: &FsPath, name: &str) -> std::io::Result<(PathBuf, PathBuf, std::fs::File)> {
    for dest in candidate_paths(dir, name).filter(|path| !path.exists()) {
        let part = PathBuf::from(format!("{}.part", dest.display()));
        match std::fs::File::create_new(&part) {
            Ok(file) => return Ok((dest, part, file)),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    unreachable!("candidate paths never run out")
}

fn random_token() -> std::io::Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(std::io::Error::other)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(any(target_os = "macos", target_os = "ios"))]
    #[test]
    fn requests_over_tls_see_the_session_code() {
        use std::io::{Read, Write};
        let router = Router::new().route(
            "/offer",
            post(|Extension(session): Extension<Session>| async move { session.code }),
        );
        let (_listener, address) = serving(router);
        let mut sender = crate::tls::connect(address, None, Duration::from_secs(5)).unwrap();
        sender
            .stream
            .write_all(b"POST /offer HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .unwrap();
        let mut response = String::new();
        sender.stream.read_to_string(&mut response).unwrap();
        assert!(response.starts_with("HTTP/1.1 200"), "{response}");
        assert!(response.ends_with(&sender.code), "{response}");
    }

    #[cfg(any(target_os = "macos", target_os = "ios"))]
    fn serving(router: Router) -> (crate::tls::Listener, std::net::SocketAddr) {
        let listener = crate::tls::listen(move |accepted| {
            tauri::async_runtime::spawn(serve(router.clone(), accepted));
        })
        .unwrap();
        let address = std::net::SocketAddr::from(([127, 0, 0, 1], listener.port));
        (listener, address)
    }

    #[cfg(any(target_os = "macos", target_os = "ios"))]
    #[test]
    fn a_silent_connection_is_closed() {
        use std::io::Read;
        let (_listener, address) = serving(Router::new());
        let mut silent = crate::tls::connect(address, None, Duration::from_secs(5)).unwrap();
        silent
            .stream
            .set_read_timeout(Some(Duration::from_secs(20)))
            .unwrap();
        let started = Instant::now();
        // EOF, not the read timeout: the receiver hung up.
        assert_eq!(silent.stream.read(&mut [0; 1]).unwrap(), 0);
        assert!(started.elapsed() < Duration::from_secs(15));
    }

    #[cfg(any(target_os = "macos", target_os = "ios"))]
    #[test]
    fn nothing_is_uploaded_until_the_code_is_confirmed() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let uploads = Arc::new(AtomicUsize::new(0));
        let counted = uploads.clone();
        let router = Router::new()
            .route("/offer", post(|| async { Json(json!({ "token": "t" })) }))
            .route(
                "/upload/:token",
                put(move |body: Body| async move {
                    let _ = axum::body::to_bytes(body, 1024).await;
                    counted.fetch_add(1, Ordering::SeqCst);
                    StatusCode::OK
                }),
            );
        let (_listener, address) = serving(router);
        let dir = std::env::temp_dir().join(format!("nv-send-{}", random_token().unwrap()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("anat.nvb");
        std::fs::write(&path, b"bundle").unwrap();

        let shown = Mutex::new(String::new());
        let declined = crate::send::send_file(&[address], "iPad", &path, "Mac", |code| {
            *lock(&shown) = code.to_string();
            false
        });
        assert!(declined.is_err());
        assert_eq!(lock(&shown).len(), 6);
        assert_eq!(uploads.load(Ordering::SeqCst), 0);

        crate::send::send_file(&[address], "iPad", &path, "Mac", |_| true).unwrap();
        assert_eq!(uploads.load(Ordering::SeqCst), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn a_stalled_upload_gives_up() {
        let dir = std::env::temp_dir().join(format!("nv-receive-{}", random_token().unwrap()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = std::fs::File::create(dir.join("x.part")).unwrap();
        let silent = futures_util::stream::pending::<Result<axum::body::Bytes, std::io::Error>>();
        let written = write_body(file.into(), Body::from_stream(silent), 10).await;
        assert_eq!(written, Err(StatusCode::REQUEST_TIMEOUT));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn offered_names_keep_only_openable_files() {
        assert_eq!(
            offered_name("anat.nvb").as_deref(),
            Some("anat.nvb")
        );
        assert_eq!(
            offered_name("../../etc/T1w.nii.gz").as_deref(),
            Some("T1w.nii.gz")
        );
        assert_eq!(
            offered_name("Motor Demo.nvd").as_deref(),
            Some("Motor-Demo.nvd")
        );
        assert_eq!(offered_name("notes.txt"), None);
        assert_eq!(offered_name(".nvb"), None);
        assert_eq!(offered_name("archive.gz"), None);
        // Long names keep their extension and fit a file name with "-2.part".
        let long = offered_name(&format!("{}.nii.gz", "é".repeat(200))).unwrap();
        assert!(long.ends_with(".nii.gz") && long.len() + 7 <= 255, "{long}");
    }

    #[test]
    fn taken_names_get_a_number_before_the_extension() {
        let dir = std::env::temp_dir().join(format!("nv-receive-{}", random_token().unwrap()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("T1w.nii.gz"), b"").unwrap();
        assert_eq!(unused_path(&dir, "T1w.nii.gz"), dir.join("T1w-2.nii.gz"));
        std::fs::write(dir.join("tract.tt.gz"), b"").unwrap();
        assert_eq!(unused_path(&dir, "tract.tt.gz"), dir.join("tract-2.tt.gz"));
        assert_eq!(
            unused_path(&dir, "anat.nvb"),
            dir.join("anat.nvb")
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn overlapping_uploads_reserve_distinct_paths() {
        let dir = std::env::temp_dir().join(format!("nv-receive-{}", random_token().unwrap()));
        std::fs::create_dir_all(&dir).unwrap();
        let (dest_a, part_a, _) = reserve_part(&dir, "T1w.nii.gz").unwrap();
        let (dest_b, part_b, _) = reserve_part(&dir, "T1w.nii.gz").unwrap();
        assert_eq!(dest_a, dir.join("T1w.nii.gz"));
        assert_eq!(dest_b, dir.join("T1w-2.nii.gz"));
        assert_ne!(part_a, part_b);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
