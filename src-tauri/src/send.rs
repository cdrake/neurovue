// The sending half of Send to iPad (a Mac sending a dataset, or an iPad
// sending a drawing back): offer a staged file to a receiver found by
// bonjour.rs, wait while the person there accepts or declines and the person
// here confirms both screens show the same code, then upload it. Bonjour
// names prove nothing, so the code is what stops a look-alike getting the file. The protocol is receive.rs's: two HTTP/1.1 requests, each on its own
// TLS connection (tls.rs), the second pinned to the device the first reached.
#![cfg_attr(not(any(target_os = "macos", target_os = "ios")), allow(dead_code))]

use std::{
    io::{Read, Write},
    net::{SocketAddr, ToSocketAddrs},
    path::Path,
    time::Duration,
};

/// A receiver seen on the network (bonjour.rs), as the page lists it.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub(crate) struct SendTarget {
    /// The device's name, as the person set it.
    pub name: String,
    pub host: String,
    pub port: u16,
}

impl SendTarget {
    /// Where to connect, IPv4 first: the receiver listens on IPv4 only.
    pub(crate) fn addresses(&self) -> Vec<SocketAddr> {
        let mut addresses: Vec<SocketAddr> = (self.host.as_str(), self.port)
            .to_socket_addrs()
            .map(|found| found.collect())
            .unwrap_or_default();
        addresses.sort_by_key(|address| !address.is_ipv4());
        addresses
    }
}

/// Longer than the receiver waits for an answer (receive.rs OFFER_TIMEOUT),
/// so its "timed out" reply arrives rather than our own.
const ANSWER_WAIT: Duration = Duration::from_secs(135);
/// Connecting, the TLS handshake and the code exchange.
const CONNECT_WAIT: Duration = Duration::from_secs(10);
/// Per read or write during the upload, not the whole transfer.
const TRANSFER_STALL: Duration = Duration::from_secs(30);

/// Offers `path` to the receiver at `addresses` and uploads it once accepted
/// there and confirmed here. `confirm` is asked whether the receiver shows the
/// code, once the offer is out (the receiver shows it from then on); nothing
/// is uploaded unless it says yes. The error is a sentence for the status line.
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub(crate) fn send_file(
    addresses: &[SocketAddr],
    device: &str,
    path: &Path,
    from: &str,
    confirm: impl FnOnce(&str) -> bool,
) -> Result<(), String> {
    let _background = crate::background::BackgroundTask::begin("Send");
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("send: the file has no name")?;
    let size = std::fs::metadata(path)
        .map_err(|error| format!("send: {error}"))?
        .len();
    let offer = serde_json::json!({ "name": name, "from": from, "size": size }).to_string();

    let (address, offered) = connect(addresses, device, None)?;
    let mut stream = offered.stream;
    stream
        .set_read_timeout(Some(ANSWER_WAIT))
        .map_err(|error| format!("send: {error}"))?;
    let unreachable = |error: std::io::Error| format!("Couldn't reach {device}: {error}");
    write_request(
        &mut stream,
        "POST /offer",
        "application/json",
        offer.len() as u64,
        &mut offer.as_bytes(),
    )
    .map_err(unreachable)?;
    let code = offered.code;
    if !confirm(&code) {
        return Err(format!("Not sent: {device} didn't show code {code}."));
    }
    let (status, body) = read_response(&mut stream).map_err(unreachable)?;
    match status {
        200 => {}
        403 => return Err(format!("{device} declined {name}.")),
        408 => return Err(format!("No one answered on {device}.")),
        409 => return Err(format!("{device} is already being offered a file.")),
        415 => return Err(format!("{device} can't open {name}.")),
        503 => return Err(format!("NeuroVue on {device} isn't ready to receive.")),
        other => return Err(format!("{device} refused the file ({other}).")),
    }
    let token = serde_json::from_slice::<serde_json::Value>(&body)
        .ok()
        .and_then(|reply| reply["token"].as_str().map(str::to_owned))
        .ok_or_else(|| format!("{device} sent an unexpected answer."))?;

    let mut file = std::fs::File::open(path).map_err(|error| format!("send: {error}"))?;
    let (_, upload) = connect(&[address], device, Some(&offered.certificate))?;
    let mut stream = upload.stream;
    stream
        .set_read_timeout(Some(TRANSFER_STALL))
        .and_then(|()| stream.set_write_timeout(Some(TRANSFER_STALL)))
        .map_err(|error| format!("send: {error}"))?;
    let (status, _) = write_request(
        &mut stream,
        &format!("PUT /upload/{token}"),
        "application/octet-stream",
        size,
        &mut file,
    )
    .and_then(|()| read_response(&mut stream))
    .map_err(|error| format!("Sending to {device} failed: {error}"))?;
    if status != 200 {
        return Err(format!("{device} didn't keep the file ({status})."));
    }
    Ok(())
}

/// Asks the person here whether `device` shows `code`: a native dialog rather
/// than the page, so a send an agent starts waits on a person too.
pub(crate) fn confirm_code(app: &tauri::AppHandle, device: &str, code: &str) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    let (answer, answered) = std::sync::mpsc::channel();
    app.dialog()
        .message(format!(
            "Send only if {device} shows, or showed when it asked to accept, code {code}. \
             Another code means another device may be answering in its name."
        ))
        .title(format!("Did {device} show {code}?"))
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Send".into(),
            "Don't Send".into(),
        ))
        .show(move |send| {
            let _ = answer.send(send);
        });
    // No longer than the receiver waits; a late click then sends nothing.
    answered.recv_timeout(ANSWER_WAIT).unwrap_or(false)
}

#[cfg(not(any(target_os = "macos", target_os = "ios")))]
pub(crate) fn send_file(
    _addresses: &[SocketAddr],
    _device: &str,
    _path: &Path,
    _from: &str,
    _confirm: impl FnOnce(&str) -> bool,
) -> Result<(), String> {
    Err("Send to iPad needs macOS or iOS.".to_string())
}

/// The first of `addresses` that completes an encrypted connection.
#[cfg(any(target_os = "macos", target_os = "ios"))]
fn connect(
    addresses: &[SocketAddr],
    device: &str,
    pin: Option<&[u8; 32]>,
) -> Result<(SocketAddr, crate::tls::Connected), String> {
    let mut failures = Vec::new();
    for &address in addresses {
        match crate::tls::connect(address, pin, CONNECT_WAIT) {
            Ok(connected) => return Ok((address, connected)),
            Err(error) => failures.push(format!("{address}: {error}")),
        }
    }
    // Which address failed how, for when a retry works.
    Err(format!(
        "Couldn't reach {device} ({}). Is NeuroVue open on it?",
        failures.join("; ")
    ))
}

/// Sends one request with a `length`-byte body read from `body`.
fn write_request(
    stream: &mut impl Write,
    request_line: &str,
    content_type: &str,
    length: u64,
    body: &mut dyn Read,
) -> std::io::Result<()> {
    write!(
        stream,
        "{request_line} HTTP/1.1\r\nHost: neurovue\r\nContent-Type: {content_type}\r\n\
         Content-Length: {length}\r\nConnection: close\r\n\r\n"
    )?;
    std::io::copy(body, stream)?;
    stream.flush()
}

/// The response's status and body. Capped: the answers are a few bytes, and
/// a hostile receiver could otherwise stream until this runs out of memory.
fn read_response(stream: &mut impl Read) -> std::io::Result<(u16, Vec<u8>)> {
    let mut response = Vec::new();
    stream.take(64 << 10).read_to_end(&mut response)?;
    let split = response
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or_else(|| std::io::Error::other("no HTTP response"))?;
    let status = std::str::from_utf8(&response[..split])
        .ok()
        .and_then(|head| head.split_whitespace().nth(1))
        .and_then(|code| code.parse().ok())
        .ok_or_else(|| std::io::Error::other("no HTTP status"))?;
    Ok((status, response[split + 4..].to_vec()))
}

/// This device's name, as the receiver's prompt shows it. iOS only tells
/// apps the model, so an iPad is "iPad".
pub(crate) fn device_name() -> String {
    #[cfg(target_os = "ios")]
    return "iPad".to_string();
    #[cfg(target_os = "macos")]
    if let Ok(output) = std::process::Command::new("scutil")
        .args(["--get", "ComputerName"])
        .output()
    {
        let name = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if output.status.success() && !name.is_empty() {
            return dev_suffixed(name);
        }
    }
    #[cfg(not(target_os = "ios"))]
    dev_suffixed("A Mac".to_string())
}

/// A dev build beside the installed app on the same Mac needs a name of its
/// own, or a drawing sent back by name could reach the wrong one.
#[cfg(not(target_os = "ios"))]
fn dev_suffixed(name: String) -> String {
    if cfg!(debug_assertions) {
        format!("{name} (dev)")
    } else {
        name
    }
}
