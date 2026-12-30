// The MCP server inside the app: mcp-server/main.ts on QuickJS, with the
// HTTP and WebSocket listener here. It runs on a thread and ends with the app.
//
// Clients POST to /mcp and get one JSON answer; NeuroVue's windows connect to
// /app.

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use rquickjs::function::Async;
use rquickjs::{AsyncContext, AsyncRuntime, CatchResultExt, Ctx, Function, Object, Promise};
use std::collections::HashMap;
use std::net::TcpListener;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{mpsc, oneshot, Notify};

const SCRIPT: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/binaries/neurovue-mcp.js"
));
/// The webview's origin (mcp-server/server.ts); a dev build loads from loopback.
const WEBVIEW_ORIGINS: [&str; 2] = ["tauri://localhost", "http://tauri.localhost"];
const MAX_REQUEST: usize = 16 << 20;
/// A screenshot crosses the window's socket as base64.
const MAX_WINDOW_MESSAGE: usize = 64 << 20;

pub(crate) struct Config {
    pub(crate) version: String,
    pub(crate) roots: Vec<String>,
    pub(crate) pipelines: bool,
}

/// A running server; dropping it stops the server and frees the port.
pub(crate) struct Server {
    stop: Arc<Notify>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop.notify_one();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

enum Event {
    Open(u32),
    Receive(u32, String),
    Close(u32),
    Call(String, oneshot::Sender<Result<String, String>>),
}

/// Where text for each window's socket goes.
type Sockets = Arc<Mutex<HashMap<u32, mpsc::UnboundedSender<String>>>>;

#[derive(Clone)]
struct App {
    events: mpsc::UnboundedSender<Event>,
    sockets: Sockets,
    last_socket: Arc<AtomicU32>,
    port: u16,
}

/// Runs the server on a thread of its own; `failed` hears why if it ends before
/// it is dropped.
pub(crate) fn start(
    listener: TcpListener,
    config: Config,
    failed: impl FnOnce(String) + Send + 'static,
) -> std::io::Result<Server> {
    start_script(SCRIPT, listener, config, failed)
}

fn start_script(
    script: &'static str,
    listener: TcpListener,
    config: Config,
    failed: impl FnOnce(String) + Send + 'static,
) -> std::io::Result<Server> {
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let stop = Arc::new(Notify::new());
    let stopped = stop.clone();
    let thread = std::thread::Builder::new()
        .name("neurovue-mcp".into())
        // QuickJS parses and validates on this thread's stack.
        .stack_size(8 << 20)
        .spawn(move || {
            let run = async move {
                let (events, inbox) = mpsc::unbounded_channel();
                let sockets = Sockets::default();
                let app = App {
                    events,
                    sockets: sockets.clone(),
                    last_socket: Arc::default(),
                    port,
                };
                tokio::select! {
                    () = stopped.notified() => Ok(()),
                    result = run_script(script, config, inbox, sockets) => {
                        result.and(Err("its script ended".into()))
                    }
                    result = serve(listener, app) => {
                        Err(result.err().map_or("it stopped listening".into(), |e| e.to_string()))
                    }
                }
            };
            let ended =
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| runtime.block_on(run)))
                    .unwrap_or_else(|_| Err("it crashed".to_string()));
            if let Err(error) = ended {
                eprintln!("NeuroVue: the agent server stopped: {error}");
                failed(error);
            }
        })?;
    Ok(Server {
        stop,
        thread: Some(thread),
    })
}

/// Runs the server's script and feeds it `inbox` until the senders are gone.
async fn run_script(
    script: &str,
    config: Config,
    mut inbox: mpsc::UnboundedReceiver<Event>,
    sockets: Sockets,
) -> Result<(), String> {
    let runtime = AsyncRuntime::new().map_err(|error| error.to_string())?;
    runtime.set_max_stack_size(4 << 20).await;
    let context = AsyncContext::full(&runtime)
        .await
        .map_err(|error| error.to_string())?;
    context
        .with(|ctx| {
            load(&ctx, script, config, sockets)
                .catch(&ctx)
                .map_err(|error| error.to_string())
        })
        .await?;
    let driver = async {
        // A job that throws ends the driver, not the server.
        while let Err(error) = runtime.drive().await {
            eprintln!("NeuroVue: agent server: {error}");
        }
    };
    let events = async {
        while let Some(event) = inbox.recv().await {
            context
                .with(|ctx| {
                    if let Err(error) = handle(&ctx, event).catch(&ctx) {
                        eprintln!("NeuroVue: agent server: {error}");
                    }
                    // A plain call settles promises without waking the driver.
                    ctx.spawn(async {});
                })
                .await;
        }
    };
    tokio::select! {
        () = driver => {}
        () = events => {}
    }
    Ok(())
}

/// Gives the script its `host` (mcp-server/main.ts, quickjs.ts) and runs it.
fn load(ctx: &Ctx<'_>, script: &str, config: Config, sockets: Sockets) -> rquickjs::Result<()> {
    let host = Object::new(ctx.clone())?;
    host.set("version", config.version)?;
    host.set("roots", config.roots)?;
    host.set("pipelines", config.pipelines)?;
    let sleep = |ms: f64| tokio::time::sleep(Duration::from_millis(ms.clamp(0.0, 1e9) as u64));
    host.set("sleep", Function::new(ctx.clone(), Async(sleep))?)?;
    let log = |text: String| eprintln!("neurovue-mcp: {text}");
    host.set("log", Function::new(ctx.clone(), log)?)?;
    host.set("uuid", Function::new(ctx.clone(), uuid)?)?;
    let send = move |socket: u32, text: String| {
        if let Some(window) = sockets.lock().ok().and_then(|s| s.get(&socket).cloned()) {
            let _ = window.send(text);
        }
    };
    host.set("send", Function::new(ctx.clone(), send)?)?;
    ctx.globals().set("host", host)?;
    ctx.eval::<(), _>(script)
}

fn handle<'js>(ctx: &Ctx<'js>, event: Event) -> rquickjs::Result<()> {
    let server: Object = ctx.globals().get("neurovueMcp")?;
    let method = |name: &str| server.get::<_, Function>(name);
    match event {
        Event::Open(socket) => method("open")?.call((socket,)),
        Event::Receive(socket, text) => method("receive")?.call((socket, text)),
        Event::Close(socket) => method("close")?.call((socket,)),
        Event::Call(text, answer) => {
            let promise: Promise = method("call")?.call((text,))?;
            let ctx = ctx.clone();
            ctx.clone().spawn(async move {
                let result = promise
                    .into_future::<String>()
                    .await
                    .catch(&ctx)
                    .map_err(|error| error.to_string());
                let _ = answer.send(result);
            });
            Ok(())
        }
    }
}

async fn serve(listener: TcpListener, app: App) -> std::io::Result<()> {
    let listener = tokio::net::TcpListener::from_std(listener)?;
    let router = Router::new()
        .route("/mcp", post(call))
        .route("/app", get(window))
        .layer(DefaultBodyLimit::max(MAX_REQUEST))
        .with_state(app);
    axum::serve(listener, router).await
}

/// The DNS-rebinding guard, as on the volume server.
fn local_host(headers: &HeaderMap, port: u16) -> bool {
    headers
        .get(header::HOST)
        .and_then(|host| host.to_str().ok())
        .and_then(|host| host.rsplit_once(':'))
        .is_some_and(|(name, given)| {
            matches!(name, "127.0.0.1" | "localhost" | "[::1]") && given == port.to_string()
        })
}

async fn call(State(app): State<App>, headers: HeaderMap, body: Bytes) -> Response {
    // No web page may call it: browsers send Origin on every POST.
    if !local_host(&headers, app.port) || headers.contains_key(header::ORIGIN) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(text) = String::from_utf8(body.to_vec()) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let (answer, answered) = oneshot::channel();
    if app.events.send(Event::Call(text, answer)).is_err() {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    match answered.await {
        Ok(Ok(text)) if text.is_empty() => StatusCode::ACCEPTED.into_response(),
        Ok(Ok(text)) => ([(header::CONTENT_TYPE, "application/json")], text).into_response(),
        Ok(Err(error)) => (StatusCode::BAD_REQUEST, error).into_response(),
        Err(_) => StatusCode::BAD_REQUEST.into_response(),
    }
}

async fn window(State(app): State<App>, headers: HeaderMap, socket: WebSocketUpgrade) -> Response {
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|origin| origin.to_str().ok());
    let allowed = origin.is_some_and(|origin| {
        WEBVIEW_ORIGINS.contains(&origin)
            || (cfg!(debug_assertions) && origin.starts_with("http://127.0.0.1:"))
    });
    if !allowed || !local_host(&headers, app.port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    socket
        .max_message_size(MAX_WINDOW_MESSAGE)
        .max_frame_size(MAX_WINDOW_MESSAGE)
        .on_upgrade(move |socket| connected(app, socket))
}

/// Carries text both ways between a window and the script until either ends.
async fn connected(app: App, mut socket: WebSocket) {
    let id = app.last_socket.fetch_add(1, Ordering::Relaxed);
    let (outbox, mut outgoing) = mpsc::unbounded_channel();
    if let Ok(mut sockets) = app.sockets.lock() {
        sockets.insert(id, outbox);
    }
    let _ = app.events.send(Event::Open(id));
    loop {
        tokio::select! {
            Some(text) = outgoing.recv() => {
                if socket.send(Message::Text(text)).await.is_err() {
                    break;
                }
            }
            message = socket.recv() => match message {
                Some(Ok(Message::Text(text))) => {
                    let _ = app.events.send(Event::Receive(id, text));
                }
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                Some(Ok(_)) => {}
            }
        }
    }
    if let Ok(mut sockets) = app.sockets.lock() {
        sockets.remove(&id);
    }
    let _ = app.events.send(Event::Close(id));
}

fn uuid() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("NeuroVue agent server id");
    bytes[6] = bytes[6] & 0x0f | 0x40;
    bytes[8] = bytes[8] & 0x3f | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpStream;

    fn server() -> (Server, u16) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let failed = |error| panic!("{error}");
        (start(listener, config(), failed).unwrap(), port)
    }

    fn config() -> Config {
        Config {
            version: "test".into(),
            roots: vec!["/data".into()],
            pipelines: false,
        }
    }

    fn request(port: u16, headers: &str, body: &str) -> TcpStream {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let length = body.len();
        write!(
            stream,
            "POST /mcp HTTP/1.1\r\n{headers}content-length: {length}\r\nconnection: close\r\n\r\n{body}"
        )
        .unwrap();
        stream
    }

    fn post(port: u16, headers: &str, body: &str) -> String {
        let mut reply = String::new();
        request(port, headers, body)
            .read_to_string(&mut reply)
            .unwrap();
        reply
    }

    #[test]
    fn lists_tools_and_refuses_web_pages() {
        let (_server, port) = server();
        let host = format!("host: 127.0.0.1:{port}\r\n");
        let list = r#"{"jsonrpc":"2.0","id":"a","method":"tools/list"}"#;
        let reply = post(port, &host, list);
        assert!(reply.starts_with("HTTP/1.1 200"), "{reply}");
        assert!(reply.contains(r#""id":"a""#));
        for tool in ["where_am_i", "open_path"] {
            assert!(reply.contains(&format!(r#""name":"{tool}""#)), "{tool}");
        }
        assert!(!reply.contains("run_pipeline"));

        let foreign = post(port, "host: evil.example\r\n", list);
        assert!(foreign.starts_with("HTTP/1.1 403"));
        let page = post(port, &format!("{host}origin: http://a.example\r\n"), list);
        assert!(page.starts_with("HTTP/1.1 403"));
        assert!(post(port, &host, "not json").starts_with("HTTP/1.1 400"));
        let batch = post(port, &host, &format!("[{list}]"));
        assert!(batch.starts_with("HTTP/1.1 400"), "{batch}");
        assert!(post(port, &host, list).starts_with("HTTP/1.1 200"));
    }

    #[test]
    fn says_why_it_ended_by_itself() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let (tell, told) = std::sync::mpsc::channel();
        let failed = move |error| tell.send(error).unwrap();
        let _server = start_script("throw Error('broken')", listener, config(), failed).unwrap();
        let error = told.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(error.contains("broken"), "{error}");
    }

    #[test]
    fn stopping_frees_its_port() {
        let (server, port) = server();
        // With an answered call behind it and a client still connected, as when
        // Allow AI Agents is turned off and on again.
        let host = format!("host: 127.0.0.1:{port}\r\n");
        let ping = r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
        assert!(post(port, &host, ping).starts_with("HTTP/1.1 200"));
        let _connected = TcpStream::connect(("127.0.0.1", port)).unwrap();
        drop(server);
        let listener = TcpListener::bind(("127.0.0.1", port)).unwrap();
        let _again = start(listener, config(), |error| panic!("{error}")).unwrap();
        assert!(post(port, &host, ping).starts_with("HTTP/1.1 200"));
    }
}
