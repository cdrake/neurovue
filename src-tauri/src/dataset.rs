//! Dataset commands shared by the Tauri app and `neurovue-web`; no Tauri types here.

use crate::volumetric_server;
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NeuroVueServerInfo {
    url: String,
    port: u16,
    volume_count: usize,
    dataset_root: Option<String>,
    cache_root: String,
    bids_name: Option<String>,
    bids_version: Option<String>,
    bids_dataset_doi: Option<String>,
    warm_progress: volumetric_server::WarmProgressSnapshot,
    /// The bundled MNI152 sample, opened on request from the Welcome screen.
    sample_path: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetOpenResult {
    url: String,
    port: u16,
    volume_count: usize,
    dataset_root: String,
    /// The file opened, when that was a single volume: its dataset root is the
    /// parent folder, which may hold other files.
    opened_file: Option<String>,
    cache_root: String,
    bids_name: Option<String>,
    bids_version: Option<String>,
    bids_dataset_doi: Option<String>,
    warm_progress: volumetric_server::WarmProgressSnapshot,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayAddResult {
    id: String,
    label: String,
    volume_count: usize,
    warm_progress: volumetric_server::WarmProgressSnapshot,
}

pub fn server_info(
    server: &volumetric_server::ServerHandle,
    sample_path: Option<&Path>,
) -> NeuroVueServerInfo {
    let bids = volumetric_server::bids_dataset_info(server);
    NeuroVueServerInfo {
        url: server.url.clone(),
        port: server.port,
        volume_count: volumetric_server::volume_count(server),
        dataset_root: volumetric_server::dataset_root(server).map(|path| shown_path(&path)),
        cache_root: volumetric_server::cache_root().display().to_string(),
        bids_name: bids.as_ref().and_then(|info| info.name.clone()),
        bids_version: bids.as_ref().and_then(|info| info.bids_version.clone()),
        bids_dataset_doi: bids.as_ref().and_then(|info| info.dataset_doi.clone()),
        warm_progress: volumetric_server::warm_progress(server),
        sample_path: sample_path.map(|path| path.display().to_string()),
    }
}

/// The iOS document picker hands back a `file://` URL (Tauri copies the picked
/// file into the app's Inbox first), so convert it to a plain, percent-decoded
/// filesystem path. Desktop paths have no scheme, so this is a no-op there.
pub fn normalize_local_path(raw: &str) -> String {
    let without_scheme = raw.strip_prefix("file://").unwrap_or(raw);
    percent_decode(without_scheme)
}

/// `path` as people write it, for the page and for messages. On Windows
/// `canonicalize` returns `\\?\C:\data` or `\\?\UNC\server\share`; the prefix
/// means nothing to a person, and std adds it back when a long path needs it.
pub fn shown_path(path: &Path) -> String {
    let text = path.display().to_string();
    if !cfg!(windows) {
        return text;
    }
    let Some(rest) = text.strip_prefix(r"\\?\") else {
        return text;
    };
    if let Some(share) = rest.strip_prefix(r"UNC\") {
        return format!(r"\\{share}");
    }
    // Only a drive path: `\\?\Volume{...}` has no shorter form.
    if rest.as_bytes().get(1) == Some(&b':') {
        return rest.to_string();
    }
    text
}

pub fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(hi), Some(lo)) = (hi, lo) {
                out.push((hi * 16 + lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn add_overlay(
    server: &volumetric_server::ServerHandle,
    path: &Path,
) -> Result<OverlayAddResult, String> {
    let registered = volumetric_server::register_overlay_volume(server, path)?;
    Ok(OverlayAddResult {
        id: registered.id,
        label: registered.label,
        volume_count: volumetric_server::volume_count(server),
        warm_progress: volumetric_server::warm_progress(server),
    })
}

/// Surface mesh formats NiiVue reads (its `mesh/readers`), lower-case. FreeSurfer
/// surfaces are named by their type (`lh.pial`), so those count as extensions.
pub const MESH_EXTENSIONS: &[&str] = &[
    "asc", "byu", "dfs", "geo", "gii", "ico", "mz3", "nv", "obj", "off", "ply", "srf", "stl",
    "vtk", "wrl", "x3d", "cbor", "white", "pial", "inflated", "sphere", "orig", "smoothwm",
    "qsphere", "trk", "tck", "trx", "tt", "tract", "jcon",
];

/// Per-vertex files NiiVue draws on a surface (its `mesh/layers/readers`, and
/// volumes sampled at the vertices).
const SURFACE_LAYER_EXTENSIONS: &[&str] = &[
    "annot",
    "label",
    "curv",
    "crv",
    "sulc",
    "thickness",
    "area",
    "smp",
    "stc",
    "mgh",
    "mgz",
    "nii",
];

/// FreeSurfer surfaces and per-vertex maps carry any suffix (`lh.sphere.reg`,
/// `lh.white.H`); their first bytes tell.
fn is_freesurfer_surface(path: &Path, is_gz: bool) -> bool {
    use std::io::Read;
    let mut magic = [0u8; 3];
    std::fs::File::open(path)
        .and_then(|mut file| {
            if is_gz {
                flate2::read::GzDecoder::new(file).read_exact(&mut magic)
            } else {
                file.read_exact(&mut magic)
            }
        })
        .is_ok_and(|()| matches!(magic, [0xff, 0xff, 0xfe | 0xff]))
}

pub fn read_mesh_bytes(path: &str) -> Result<Vec<u8>, String> {
    let path = PathBuf::from(normalize_local_path(path));
    let is_gz = path
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("gz"));
    let named = if is_gz {
        path.with_extension("")
    } else {
        path.clone()
    };
    let extension = named
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if !MESH_EXTENSIONS.contains(&extension.as_str())
        && !SURFACE_LAYER_EXTENSIONS.contains(&extension.as_str())
        && !is_freesurfer_surface(&path, is_gz)
    {
        return Err(format!(
            "{} is not a mesh NeuroVue can open.",
            path.display()
        ));
    }
    std::fs::read(&path).map_err(|error| format!("Couldn't read {}: {error}", path.display()))
}

/// Largest file the page converts to NIfTI: it holds the file and the copy in
/// memory, and iOS kills a webview that grows too big.
/// NEUROVUE_MAX_CONVERT_BYTES overrides it.
const DEFAULT_MAX_CONVERT_BYTES: u64 =
    if cfg!(target_os = "ios") { 128 } else { 2048 } * 1024 * 1024;

fn max_convert_bytes() -> u64 {
    std::env::var("NEUROVUE_MAX_CONVERT_BYTES")
        .ok()
        .and_then(|raw| raw.parse().ok())
        .unwrap_or(DEFAULT_MAX_CONVERT_BYTES)
}

/// Most files looked at for DICOM, so opening a home folder by mistake ends.
const MAX_DICOM_CANDIDATES: usize = 200_000;

/// The DICOM files at `path` (one file, or a folder and its subfolders), each
/// as u32 LE name length, UTF-8 relative name, u64 LE size, bytes. Empty when
/// there are none. Clears what an earlier read of `path` converted to, so a
/// series since removed doesn't reappear.
pub fn read_dicom_bytes(path: &Path) -> Result<Vec<u8>, String> {
    let mut files = Vec::new();
    if path.is_file() {
        files.push(path.to_path_buf());
    }
    let mut folders = vec![path.to_path_buf()];
    while let Some(folder) = folders.pop() {
        // Not a folder, or one this user can't read.
        let Ok(entries) = std::fs::read_dir(&folder) else {
            continue;
        };
        for entry in entries.flatten() {
            // Links aren't followed: they can loop, or leave the folder an
            // agent is allowed to read.
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                folders.push(entry.path());
            } else if kind.is_file() {
                files.push(entry.path());
            }
        }
        if files.len() > MAX_DICOM_CANDIDATES {
            return Err(format!(
                "{} holds too many files to search for DICOM. Open a folder inside it.",
                path.display()
            ));
        }
    }
    files.sort();

    let max = max_convert_bytes();
    let mut bytes = Vec::new();
    for file in files.iter().filter(|file| is_dicom_file(file)) {
        let failed = |error| format!("Couldn't read {}: {error}", file.display());
        let size = std::fs::metadata(file).map_err(failed)?.len();
        if bytes.len() as u64 + size > max {
            return Err(format!(
                "The DICOM files in {} are too large to convert here (over {} MB). Open one series' folder, or convert them to NIfTI first.",
                path.display(),
                max / (1024 * 1024)
            ));
        }
        let name = match file.strip_prefix(path) {
            Ok(relative) if relative != Path::new("") => relative,
            _ => Path::new(file.file_name().unwrap_or_default()),
        }
        .to_string_lossy()
        .replace('\\', "/");
        let content = std::fs::read(file).map_err(failed)?;
        bytes.extend((name.len() as u32).to_le_bytes());
        bytes.extend(name.as_bytes());
        bytes.extend((content.len() as u64).to_le_bytes());
        bytes.extend(content);
    }

    if !bytes.is_empty() {
        let earlier = converted_volume_path(&path.join("series.nii").to_string_lossy())
            .and_then(|file| std::fs::read_dir(file.parent()?).ok());
        for entry in earlier.into_iter().flatten().flatten() {
            if entry.path().extension().is_some_and(|kind| kind == "nii") {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    Ok(bytes)
}

/// Scanners often write DICOM with no extension, so its magic decides; files
/// from before the magic (ACR-NEMA) go by extension.
fn is_dicom_file(path: &Path) -> bool {
    use std::io::Read;
    let mut head = [0u8; 132];
    let has_magic = std::fs::File::open(path)
        .and_then(|mut file| file.read_exact(&mut head))
        .is_ok()
        && head[128..] == *b"DICM";
    has_magic
        || path.extension().is_some_and(|kind| {
            kind.eq_ignore_ascii_case("dcm") || kind.eq_ignore_ascii_case("ima")
        })
}

/// A volume in a format only NiiVue reads, or the data file its header names.
pub fn read_volume_bytes(path: &Path) -> Result<Vec<u8>, String> {
    let failed = |error| format!("Couldn't read {}: {error}", path.display());
    let max = max_convert_bytes();
    if std::fs::metadata(path).map_err(failed)?.len() > max {
        return Err(format!(
            "{} is too large to convert here (over {} MB). Convert it to NIfTI first.",
            path.display(),
            max / (1024 * 1024)
        ));
    }
    std::fs::read(path).map_err(failed)
}

/// A drawing mask: NIfTI only, as NiiVue's `loadDrawing` reads.
pub fn read_mask_bytes(path: &str) -> Result<Vec<u8>, String> {
    let path = PathBuf::from(normalize_local_path(path));
    let name = path.to_string_lossy().to_ascii_lowercase();
    if !(name.ends_with(".nii") || name.ends_with(".nii.gz")) {
        return Err(format!("{} is not a NIfTI mask.", path.display()));
    }
    std::fs::read(&path).map_err(|error| format!("Couldn't read {}: {error}", path.display()))
}

/// An SVG to import as shapes. Capped: the page parses it in memory.
pub fn read_svg_text(path: &str) -> Result<String, String> {
    const MAX_SVG_BYTES: u64 = 20 * 1024 * 1024;
    let path = PathBuf::from(normalize_local_path(path));
    if !path.to_string_lossy().to_ascii_lowercase().ends_with(".svg") {
        return Err(format!("{} is not an SVG.", path.display()));
    }
    let size = std::fs::metadata(&path)
        .map_err(|error| format!("Couldn't read {}: {error}", path.display()))?
        .len();
    if size > MAX_SVG_BYTES {
        return Err(format!("{} is too large to import.", path.display()));
    }
    std::fs::read_to_string(&path)
        .map_err(|error| format!("Couldn't read {}: {error}", path.display()))
}

pub fn open_dataset_at_path(
    server: &volumetric_server::ServerHandle,
    root: &Path,
) -> Result<DatasetOpenResult, String> {
    let volume_count = volumetric_server::open_dataset_root(server, root)?;
    let dataset_root =
        shown_path(&volumetric_server::dataset_root(server).unwrap_or_else(|| root.to_path_buf()));
    let bids = volumetric_server::bids_dataset_info(server);
    let opened_file = root
        .is_file()
        .then(|| root.canonicalize().unwrap_or_else(|_| root.to_path_buf()))
        .map(|path| shown_path(&path));

    Ok(DatasetOpenResult {
        url: server.url.clone(),
        port: server.port,
        volume_count,
        dataset_root,
        opened_file,
        cache_root: volumetric_server::cache_root().display().to_string(),
        bids_name: bids.as_ref().and_then(|info| info.name.clone()),
        bids_version: bids.as_ref().and_then(|info| info.bids_version.clone()),
        bids_dataset_doi: bids.as_ref().and_then(|info| info.dataset_doi.clone()),
        warm_progress: volumetric_server::warm_progress(server),
    })
}

/// Keep a share bundle's directory name to a safe single path segment.
pub fn sanitize_share_name(name: &str) -> String {
    let cleaned: String = name
        .trim()
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('-');
    if trimmed.is_empty() {
        "neurovue-bundle".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Raw body: u32 LE path length, the UTF-8 path, then the file's bytes.
pub fn split_named_bytes(body: &[u8]) -> Result<(&str, &[u8]), String> {
    let (length, rest) = body
        .split_first_chunk::<4>()
        .ok_or("write_file: empty body")?;
    let length = u32::from_le_bytes(*length) as usize;
    let path = rest
        .get(..length)
        .and_then(|path| std::str::from_utf8(path).ok())
        .ok_or("write_file: bad path")?;
    Ok((path, &rest[length..]))
}

/// Saves a volume NiiVue converted to NIfTI in the cache; returns where.
pub fn save_converted_volume(name: &str, bytes: &[u8]) -> Result<String, String> {
    let path = converted_volume_path(name).ok_or("write_converted_volume: bad name")?;
    std::fs::create_dir_all(path.parent().unwrap_or(&path))
        .map_err(|error| format!("write_converted_volume: {error}"))?;
    std::fs::write(&path, bytes).map_err(|error| format!("write_converted_volume: {error}"))?;
    Ok(path.display().to_string())
}

pub fn converted_volume_path(name: &str) -> Option<std::path::PathBuf> {
    let name = Path::new(name);
    let source = name.parent()?;
    let mut folder = volumetric_server::cache_root()
        .join("converted")
        .join(format!(
            "{:016x}",
            volumetric_server::stable_path_hash(source)
        ));
    // The folder opens as the dataset, so it carries the source's name.
    if let Some(source_name) = source.file_name() {
        folder.push(sanitize_share_name(&source_name.to_string_lossy()));
    }
    Some(folder.join(sanitize_share_name(name.file_name()?.to_str()?)))
}

#[cfg(all(test, windows))]
mod tests {
    use super::shown_path;
    use std::path::Path;

    #[test]
    fn shown_path_drops_the_verbatim_prefix() {
        for (path, shown) in [
            (r"\\?\C:\data\sub-01", r"C:\data\sub-01"),
            (r"\\?\UNC\server\share\data", r"\\server\share\data"),
            (r"C:\data", r"C:\data"),
            (r"\\server\share", r"\\server\share"),
            (r"\\?\Volume{1}\data", r"\\?\Volume{1}\data"),
        ] {
            assert_eq!(shown_path(Path::new(path)), shown);
        }
        // What the page is given opens again.
        let real = std::env::temp_dir().canonicalize().unwrap();
        let shown = shown_path(&real);
        assert!(!shown.starts_with(r"\\?\"), "{shown}");
        assert_eq!(Path::new(&shown).canonicalize().unwrap(), real);
    }
}
