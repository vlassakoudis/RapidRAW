//! SD card import (personal addition, kept in its own module to stay easy to rebase).
//!
//! Flow: SD card -> Mac working folder (verified) -> NAS backup (verified) -> optional
//! deletion of the originals on the card, only for files whose two copies were verified.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use walkdir::WalkDir;

use crate::decode::formats::{is_raw_file, is_supported_image_file};

const CONFIG_FILE: &str = "sd_import.json";
const HISTORY_FILE: &str = "sd_import_history.json";
const PROGRESS_EVENT: &str = "sd-import-progress";
const BUFFER_SIZE: usize = 1024 * 1024;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

static CANCEL: AtomicBool = AtomicBool::new(false);
static RUNNING: AtomicBool = AtomicBool::new(false);
static STATE_LOCK: Mutex<()> = Mutex::new(());

// ---------------------------------------------------------------------------
// Persistent configuration
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct SdImportConfig {
    pub mac_base: Option<String>,
    pub nas_base: Option<String>,
    pub only_new: bool,
    pub delete_after_backup: bool,
    pub pending_backups: Vec<PendingBackup>,
}

impl Default for SdImportConfig {
    fn default() -> Self {
        Self {
            mac_base: None,
            nas_base: None,
            only_new: true,
            delete_after_backup: true,
            pending_backups: Vec::new(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PendingBackup {
    pub mac_folder: String,
    pub nas_folder: String,
    pub label: String,
}

/// What the import needs from the app: where to keep its state, and how to report progress.
/// A trait so the whole import can be exercised in tests without a running app.
trait Host {
    fn config_dir(&self) -> Result<PathBuf, String>;
    fn emit_progress(&self, payload: &ProgressPayload);
}

impl Host for AppHandle {
    fn config_dir(&self) -> Result<PathBuf, String> {
        self.path().app_config_dir().map_err(|e| e.to_string())
    }

    fn emit_progress(&self, payload: &ProgressPayload) {
        let _ = self.emit(PROGRESS_EVENT, payload);
    }
}

fn state_dir(app: &dyn Host) -> Result<PathBuf, String> {
    let dir = app.config_dir()?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn read_config(app: &dyn Host) -> SdImportConfig {
    state_dir(app)
        .ok()
        .and_then(|d| fs::read_to_string(d.join(CONFIG_FILE)).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let tmp = path.with_extension("json.tmp");
    let data = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    fs::write(&tmp, data).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn write_config(app: &dyn Host, config: &SdImportConfig) -> Result<(), String> {
    write_json(&state_dir(app)?.join(CONFIG_FILE), config)
}

fn update_config(app: &dyn Host, f: impl FnOnce(&mut SdImportConfig)) -> Result<(), String> {
    let _guard = STATE_LOCK.lock().map_err(|e| e.to_string())?;
    let mut config = read_config(app);
    f(&mut config);
    write_config(app, &config)
}

fn read_history(app: &dyn Host) -> HashSet<String> {
    state_dir(app)
        .ok()
        .and_then(|d| fs::read_to_string(d.join(HISTORY_FILE)).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn add_to_history(app: &dyn Host, keys: &[String]) -> Result<(), String> {
    if keys.is_empty() {
        return Ok(());
    }
    let _guard = STATE_LOCK.lock().map_err(|e| e.to_string())?;
    let mut history = read_history(app);
    history.extend(keys.iter().cloned());
    let mut sorted: Vec<_> = history.into_iter().collect();
    sorted.sort();
    write_json(&state_dir(app)?.join(HISTORY_FILE), &sorted)
}

#[tauri::command]
pub fn sd_import_get_config(app_handle: AppHandle) -> SdImportConfig {
    read_config(&app_handle)
}

/// Saves the user-editable settings. Pending backups are managed by the backend and kept as is.
#[tauri::command]
pub fn sd_import_save_config(config: SdImportConfig, app_handle: AppHandle) -> Result<(), String> {
    update_config(&app_handle, |current| {
        current.mac_base = config.mac_base.filter(|s| !s.trim().is_empty());
        current.nas_base = config.nas_base.filter(|s| !s.trim().is_empty());
        current.only_new = config.only_new;
        current.delete_after_backup = config.delete_after_backup;
    })
}

#[tauri::command]
pub fn sd_import_folder_exists(path: String) -> bool {
    !path.is_empty() && Path::new(&path).is_dir()
}

// ---------------------------------------------------------------------------
// Card detection
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SdCard {
    pub path: String,
    pub name: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SdCardScan {
    pub path: String,
    pub photo_count: usize,
    pub total_bytes: u64,
    pub new_count: usize,
    pub new_bytes: u64,
    /// Milliseconds since epoch (file modification time, as written by the camera).
    pub first_date: Option<u64>,
    pub last_date: Option<u64>,
}

struct CardPhoto {
    path: PathBuf,
    size: u64,
    modified_ms: Option<u64>,
}

impl CardPhoto {
    fn history_key(&self) -> String {
        let name = self
            .path
            .file_name()
            .map(|n| n.to_string_lossy())
            .unwrap_or_default();
        format!(
            "{}|{}|{}",
            name,
            self.size,
            self.modified_ms.unwrap_or(0) / 1000
        )
    }
}

/// Cards are the mounted volumes that contain a DCIM folder (the camera standard).
#[tauri::command]
pub fn sd_import_list_cards() -> Vec<SdCard> {
    let mut cards = Vec::new();
    #[cfg(target_os = "macos")]
    if let Ok(entries) = fs::read_dir("/Volumes") {
        for entry in entries.flatten() {
            let path = entry.path();
            // The system disk is a symlink to "/" in /Volumes.
            if fs::symlink_metadata(&path)
                .map(|m| m.file_type().is_symlink())
                .unwrap_or(true)
            {
                continue;
            }
            if path.join("DCIM").is_dir() {
                cards.push(SdCard {
                    path: path.to_string_lossy().into_owned(),
                    name: entry.file_name().to_string_lossy().into_owned(),
                });
            }
        }
    }
    cards.sort_by(|a, b| a.name.cmp(&b.name));
    cards
}

fn list_card_photos(card_path: &Path) -> Result<Vec<CardPhoto>, String> {
    let dcim = card_path.join("DCIM");
    if !dcim.is_dir() {
        return Err(format!("No DCIM folder found on {}", card_path.display()));
    }
    let mut photos: Vec<CardPhoto> = WalkDir::new(&dcim)
        .follow_links(false)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file() && is_supported_image_file(e.path()))
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            let modified_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64);
            Some(CardPhoto {
                path: e.into_path(),
                size: meta.len(),
                modified_ms,
            })
        })
        .collect();
    photos.sort_by(|a, b| {
        a.modified_ms
            .cmp(&b.modified_ms)
            .then_with(|| a.path.cmp(&b.path))
    });
    Ok(photos)
}

#[tauri::command]
pub async fn sd_import_scan_card(
    card_path: String,
    app_handle: AppHandle,
) -> Result<SdCardScan, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let photos = list_card_photos(Path::new(&card_path))?;
        let history = read_history(&app_handle);
        let new: Vec<&CardPhoto> = photos
            .iter()
            .filter(|p| !history.contains(&p.history_key()))
            .collect();
        Ok(SdCardScan {
            path: card_path,
            photo_count: photos.len(),
            total_bytes: photos.iter().map(|p| p.size).sum(),
            new_count: new.len(),
            new_bytes: new.iter().map(|p| p.size).sum(),
            first_date: photos.iter().filter_map(|p| p.modified_ms).min(),
            last_date: photos.iter().filter_map(|p| p.modified_ms).max(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CardPhotoInfo {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub modified_ms: Option<u64>,
    /// Already imported in a previous session (same name, size and date).
    pub imported: bool,
}

#[tauri::command]
pub async fn sd_import_list_photos(
    card_path: String,
    app_handle: AppHandle,
) -> Result<Vec<CardPhotoInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let history = read_history(&app_handle);
        Ok(list_card_photos(Path::new(&card_path))?
            .into_iter()
            .map(|p| CardPhotoInfo {
                imported: history.contains(&p.history_key()),
                name: display_name(&p.path),
                path: p.path.to_string_lossy().into_owned(),
                size: p.size,
                modified_ms: p.modified_ms,
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

const THUMBNAIL_SIZE: u32 = 480;

fn decode_thumbnail(path: &Path) -> Result<Vec<u8>, String> {
    let image = if is_raw_file(path) {
        // The JPEG preview the camera embeds in the RAW: fast, no RAW decoding.
        crate::library::thumbnails::try_load_embedded_raw_preview(path, 0)
            .ok_or_else(|| format!("No preview in {}", path.display()))?
    } else {
        use image::ImageDecoder;
        let mut decoder = image::ImageReader::open(path)
            .and_then(|r| r.with_guessed_format())
            .map_err(|e| e.to_string())?
            .into_decoder()
            .map_err(|e| e.to_string())?;
        let orientation = decoder
            .orientation()
            .unwrap_or(image::metadata::Orientation::NoTransforms);
        let mut image = image::DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
        image.apply_orientation(orientation);
        image
    };
    let thumb = image.thumbnail(THUMBNAIL_SIZE, THUMBNAIL_SIZE).to_rgb8();
    let mut bytes = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 80)
        .encode_image(&thumb)
        .map_err(|e| e.to_string())?;
    Ok(bytes)
}

/// Small JPEG preview of a photo on the card, sent as raw bytes.
#[tauri::command]
pub async fn sd_import_thumbnail(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || decode_thumbnail(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn sd_import_eject(card_path: String) -> Result<(), String> {
    let output = tokio::process::Command::new("diskutil")
        .arg("eject")
        .arg(&card_path)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
    }
}

#[tauri::command]
pub fn sd_import_cancel() {
    CANCEL.store(true, Ordering::SeqCst);
}

// ---------------------------------------------------------------------------
// Copy primitives
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ProgressPayload<'a> {
    phase: &'a str,
    current: usize,
    total: usize,
    bytes_done: u64,
    bytes_total: u64,
    file: &'a str,
}

struct Progress<'a> {
    app: &'a dyn Host,
    phase: &'static str,
    total: usize,
    bytes_total: u64,
    current: usize,
    bytes_done: u64,
    file: String,
    last_emit: Instant,
}

impl<'a> Progress<'a> {
    fn new(app: &'a dyn Host, phase: &'static str, total: usize, bytes_total: u64) -> Self {
        let mut p = Self {
            app,
            phase,
            total,
            bytes_total,
            current: 0,
            bytes_done: 0,
            file: String::new(),
            last_emit: Instant::now(),
        };
        p.emit();
        p
    }

    fn emit(&mut self) {
        self.last_emit = Instant::now();
        self.app.emit_progress(&ProgressPayload {
            phase: self.phase,
            current: self.current,
            total: self.total,
            bytes_done: self.bytes_done,
            bytes_total: self.bytes_total,
            file: &self.file,
        });
    }

    fn start_file(&mut self, name: &str) {
        self.file = name.to_string();
        self.emit();
    }

    fn add_bytes(&mut self, n: u64) {
        self.bytes_done += n;
        if self.last_emit.elapsed() >= PROGRESS_INTERVAL {
            self.emit();
        }
    }

    fn finish_file(&mut self) {
        self.current += 1;
        self.emit();
    }
}

fn cancelled() -> bool {
    CANCEL.load(Ordering::SeqCst)
}

const CANCELLED: &str = "cancelled";

/// Copies `src` to `dst` through a temporary file, flushes it to disk, then renames it.
/// Returns the BLAKE3 hash of the bytes read from `src`.
fn copy_file_hashed(
    src: &Path,
    dst: &Path,
    progress: &mut Progress,
) -> Result<blake3::Hash, String> {
    let file_name = dst
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let tmp = dst.with_file_name(format!(".{}.rrpart", file_name));
    let result = (|| {
        let mut reader = File::open(src).map_err(|e| format!("read {}: {}", src.display(), e))?;
        let mut writer =
            File::create(&tmp).map_err(|e| format!("write {}: {}", tmp.display(), e))?;
        let mut hasher = blake3::Hasher::new();
        let mut buf = vec![0u8; BUFFER_SIZE];
        loop {
            if cancelled() {
                return Err(CANCELLED.to_string());
            }
            let n = reader
                .read(&mut buf)
                .map_err(|e| format!("read {}: {}", src.display(), e))?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
            writer
                .write_all(&buf[..n])
                .map_err(|e| format!("write {}: {}", dst.display(), e))?;
            progress.add_bytes(n as u64);
        }
        flush_to_disk(&writer).map_err(|e| format!("flush {}: {}", dst.display(), e))?;
        drop(writer);
        let src_len = fs::metadata(src).map_err(|e| e.to_string())?.len();
        let dst_len = fs::metadata(&tmp).map_err(|e| e.to_string())?.len();
        if src_len != dst_len {
            return Err(format!(
                "size mismatch for {} ({} vs {} bytes)",
                file_name, src_len, dst_len
            ));
        }
        fs::rename(&tmp, dst).map_err(|e| format!("rename {}: {}", dst.display(), e))?;
        Ok(hasher.finalize())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

fn is_unsupported(e: &std::io::Error) -> bool {
    matches!(e.raw_os_error(), Some(code) if code == libc::ENOTSUP || code == libc::EOPNOTSUPP)
}

/// Asks the OS to put the file on disk. On macOS `sync_all` is a full hardware flush
/// (F_FULLFSYNC), which network shares (SMB/AFP NAS) refuse: fall back to a plain fsync,
/// and if the share refuses that too, rely on the size check and the read-back verification.
fn flush_to_disk(file: &File) -> std::io::Result<()> {
    match file.sync_all() {
        Err(e) if is_unsupported(&e) => {
            #[cfg(unix)]
            {
                use std::os::fd::AsRawFd;
                if unsafe { libc::fsync(file.as_raw_fd()) } != 0 {
                    let e = std::io::Error::last_os_error();
                    if !is_unsupported(&e) {
                        return Err(e);
                    }
                }
            }
            Ok(())
        }
        other => other,
    }
}

fn hash_file(path: &Path) -> Result<blake3::Hash, String> {
    let mut reader = File::open(path).map_err(|e| format!("read {}: {}", path.display(), e))?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = vec![0u8; BUFFER_SIZE];
    loop {
        if cancelled() {
            return Err(CANCELLED.to_string());
        }
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("read {}: {}", path.display(), e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize())
}

/// Picks `name`, or `stem_1.ext`, `stem_2.ext`… so that two cameras folders with the same
/// file names (100CANON/IMG_0001, 101CANON/IMG_0001) never overwrite each other.
fn unique_destination(folder: &Path, name: &str, taken: &mut HashSet<String>) -> PathBuf {
    let path = Path::new(name);
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let ext = path.extension().map(|s| s.to_string_lossy().into_owned());
    let mut candidate = name.to_string();
    let mut i = 1;
    while taken.contains(&candidate.to_lowercase()) || folder.join(&candidate).exists() {
        candidate = match &ext {
            Some(ext) => format!("{}_{}.{}", stem, i, ext),
            None => format!("{}_{}", stem, i),
        };
        i += 1;
    }
    taken.insert(candidate.to_lowercase());
    folder.join(candidate)
}

fn safe_relative_folder(relative: &str) -> Result<PathBuf, String> {
    let rel = PathBuf::from(relative.trim());
    if rel.as_os_str().is_empty() || !rel.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(format!("Invalid session folder: {}", relative));
    }
    Ok(rel)
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ImportRequest {
    pub card_path: String,
    /// e.g. "2026/2026-12-10 Mariage Dupont"
    pub relative_folder: String,
    pub mac_base: String,
    pub nas_base: Option<String>,
    pub only_new: bool,
    pub delete_after_backup: bool,
    /// Photos picked in the grid. When given, exactly these are imported.
    #[serde(default)]
    pub selected_paths: Option<Vec<String>>,
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub file: String,
    pub error: String,
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub mac_folder: String,
    pub nas_folder: Option<String>,
    pub found: usize,
    pub skipped: usize,
    pub copied: usize,
    pub copied_bytes: u64,
    pub backed_up: usize,
    pub deleted: usize,
    pub backup_pending: bool,
    pub nas_unavailable: bool,
    pub cancelled: bool,
    pub failures: Vec<Failure>,
}

struct CopiedFile {
    source: PathBuf,
    mac_path: PathBuf,
    size: u64,
    hash: blake3::Hash,
    backed_up_and_verified: bool,
}

struct RunningGuard;

impl RunningGuard {
    fn acquire() -> Result<Self, String> {
        if RUNNING.swap(true, Ordering::SeqCst) {
            return Err("An SD import is already running".to_string());
        }
        CANCEL.store(false, Ordering::SeqCst);
        Ok(Self)
    }
}

impl Drop for RunningGuard {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

#[tauri::command]
pub async fn sd_import_start(
    request: ImportRequest,
    app_handle: AppHandle,
) -> Result<ImportSummary, String> {
    let guard = RunningGuard::acquire()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        run_import(&request, &app_handle)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn run_import(req: &ImportRequest, app: &dyn Host) -> Result<ImportSummary, String> {
    let relative = safe_relative_folder(&req.relative_folder)?;
    let mac_base = PathBuf::from(&req.mac_base);
    if req.mac_base.trim().is_empty() {
        return Err("The Mac working folder is not configured".to_string());
    }
    let mac_folder = mac_base.join(&relative);
    fs::create_dir_all(&mac_folder)
        .map_err(|e| format!("Cannot create {}: {}", mac_folder.display(), e))?;

    let nas_base = req
        .nas_base
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let nas_folder = nas_base.as_ref().map(|b| b.join(&relative));
    let nas_available = nas_base.as_ref().is_some_and(|b| b.is_dir());

    let mut summary = ImportSummary {
        mac_folder: mac_folder.to_string_lossy().into_owned(),
        nas_folder: nas_folder
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
        nas_unavailable: nas_base.is_some() && !nas_available,
        ..Default::default()
    };

    // 1. What to import
    let all = list_card_photos(Path::new(&req.card_path))?;
    summary.found = all.len();
    let photos: Vec<CardPhoto> = match &req.selected_paths {
        Some(selected) => {
            let selected: HashSet<&str> = selected.iter().map(String::as_str).collect();
            all.into_iter()
                .filter(|p| selected.contains(p.path.to_string_lossy().as_ref()))
                .collect()
        }
        None => {
            let history = if req.only_new {
                read_history(app)
            } else {
                HashSet::new()
            };
            all.into_iter()
                .filter(|p| !history.contains(&p.history_key()))
                .collect()
        }
    };
    summary.skipped = summary.found - photos.len();

    // 2. Card -> Mac
    let mut copied: Vec<CopiedFile> = Vec::new();
    let mut new_history_keys = Vec::new();
    let mut taken = HashSet::new();
    let mut progress = Progress::new(
        app,
        "mac",
        photos.len(),
        photos.iter().map(|p| p.size).sum(),
    );
    for photo in &photos {
        if cancelled() {
            break;
        }
        let name = display_name(&photo.path);
        progress.start_file(&name);
        let dest = unique_destination(&mac_folder, &name, &mut taken);
        match copy_file_hashed(&photo.path, &dest, &mut progress) {
            Ok(hash) => {
                summary.copied += 1;
                summary.copied_bytes += photo.size;
                new_history_keys.push(photo.history_key());
                copied.push(CopiedFile {
                    source: photo.path.clone(),
                    mac_path: dest,
                    size: photo.size,
                    hash,
                    backed_up_and_verified: false,
                });
            }
            Err(e) if e == CANCELLED => break,
            Err(e) => summary.failures.push(Failure {
                file: name,
                error: e,
            }),
        }
        progress.finish_file();
    }
    if let Err(e) = add_to_history(app, &new_history_keys) {
        log::warn!("SD import: could not save import history: {}", e);
    }
    if cancelled() {
        summary.cancelled = true;
        return Ok(summary);
    }

    // 3. Mac -> NAS
    if let Some(nas_folder) = nas_folder.as_ref() {
        let mut backup_ok = nas_available;
        if nas_available {
            match fs::create_dir_all(nas_folder) {
                Ok(()) => {
                    let verify = req.delete_after_backup;
                    let mut progress = Progress::new(
                        app,
                        "nas",
                        copied.len(),
                        copied.iter().map(|c| c.size).sum(),
                    );
                    for file in copied.iter_mut() {
                        if cancelled() {
                            break;
                        }
                        let name = display_name(&file.mac_path);
                        progress.start_file(&name);
                        let dest = nas_folder.join(&name);
                        let result = copy_file_hashed(&file.mac_path, &dest, &mut progress)
                            .and_then(|hash| {
                                if hash != file.hash {
                                    return Err(format!("{} changed while being copied", name));
                                }
                                if verify {
                                    // Read both copies back from disk before allowing deletion from the card.
                                    if hash_file(&dest)? != file.hash {
                                        return Err(format!(
                                            "NAS copy of {} failed verification",
                                            name
                                        ));
                                    }
                                    if hash_file(&file.mac_path)? != file.hash {
                                        return Err(format!(
                                            "Mac copy of {} failed verification",
                                            name
                                        ));
                                    }
                                }
                                Ok(())
                            });
                        match result {
                            Ok(()) => {
                                summary.backed_up += 1;
                                file.backed_up_and_verified = true;
                            }
                            Err(e) if e == CANCELLED => break,
                            Err(e) => {
                                backup_ok = false;
                                summary.failures.push(Failure {
                                    file: name,
                                    error: e,
                                });
                            }
                        }
                        progress.finish_file();
                    }
                }
                Err(e) => {
                    backup_ok = false;
                    summary.failures.push(Failure {
                        file: nas_folder.to_string_lossy().into_owned(),
                        error: e.to_string(),
                    });
                }
            }
        }
        if cancelled() {
            summary.cancelled = true;
            backup_ok = false;
        }
        if !backup_ok && summary.copied > 0 {
            summary.backup_pending = true;
            let pending = PendingBackup {
                mac_folder: summary.mac_folder.clone(),
                nas_folder: nas_folder.to_string_lossy().into_owned(),
                label: relative
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
            };
            let _ = update_config(app, |c| {
                if !c.pending_backups.contains(&pending) {
                    c.pending_backups.push(pending);
                }
            });
        }
        if summary.cancelled {
            return Ok(summary);
        }
    }

    // 4. Delete originals from the card, only those verified on both Mac and NAS.
    if req.delete_after_backup {
        let to_delete: Vec<&CopiedFile> =
            copied.iter().filter(|c| c.backed_up_and_verified).collect();
        let mut progress = Progress::new(
            app,
            "delete",
            to_delete.len(),
            to_delete.iter().map(|c| c.size).sum(),
        );
        for file in to_delete {
            let name = display_name(&file.source);
            progress.start_file(&name);
            match fs::remove_file(&file.source) {
                Ok(()) => summary.deleted += 1,
                Err(e) => summary.failures.push(Failure {
                    file: name,
                    error: format!("delete from card: {}", e),
                }),
            }
            progress.add_bytes(file.size);
            progress.finish_file();
        }
    }

    Ok(summary)
}

/// Copies to the NAS whatever is missing from a session imported while the NAS was unreachable.
#[tauri::command]
pub async fn sd_import_resume_backup(
    backup: PendingBackup,
    app_handle: AppHandle,
) -> Result<ImportSummary, String> {
    let guard = RunningGuard::acquire()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        run_resume_backup(&backup, &app_handle)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn run_resume_backup(backup: &PendingBackup, app: &dyn Host) -> Result<ImportSummary, String> {
    let mac_folder = PathBuf::from(&backup.mac_folder);
    let nas_folder = PathBuf::from(&backup.nas_folder);
    let mut summary = ImportSummary {
        mac_folder: backup.mac_folder.clone(),
        nas_folder: Some(backup.nas_folder.clone()),
        ..Default::default()
    };

    if !mac_folder.is_dir() {
        // The session was moved or deleted on the Mac: nothing left to back up.
        update_config(app, |c| c.pending_backups.retain(|p| p != backup))?;
        return Err(format!("{} no longer exists", mac_folder.display()));
    }
    // The session folder is <NAS base>/<year>/<session>: the base must be reachable.
    let nas_base = nas_folder.parent().and_then(Path::parent);
    if !nas_base.is_some_and(Path::is_dir) {
        summary.nas_unavailable = true;
        summary.backup_pending = true;
        return Ok(summary);
    }
    fs::create_dir_all(&nas_folder)
        .map_err(|e| format!("Cannot create {}: {}", nas_folder.display(), e))?;

    let files: Vec<(PathBuf, u64)> = fs::read_dir(&mac_folder)
        .map_err(|e| e.to_string())?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && is_supported_image_file(p))
        .filter_map(|p| {
            let size = fs::metadata(&p).ok()?.len();
            let on_nas = fs::metadata(nas_folder.join(p.file_name()?))
                .map(|m| m.len())
                .ok();
            (on_nas != Some(size)).then_some((p, size))
        })
        .collect();
    summary.found = files.len();

    let mut progress = Progress::new(app, "nas", files.len(), files.iter().map(|f| f.1).sum());
    for (path, _) in &files {
        if cancelled() {
            summary.cancelled = true;
            break;
        }
        let name = display_name(path);
        progress.start_file(&name);
        match copy_file_hashed(path, &nas_folder.join(&name), &mut progress) {
            Ok(_) => summary.backed_up += 1,
            Err(e) if e == CANCELLED => {
                summary.cancelled = true;
                break;
            }
            Err(e) => summary.failures.push(Failure {
                file: name,
                error: e,
            }),
        }
        progress.finish_file();
    }

    if summary.failures.is_empty() && !summary.cancelled {
        update_config(app, |c| c.pending_backups.retain(|p| p != backup))?;
    } else {
        summary.backup_pending = true;
    }
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unsafe_relative_folders() {
        assert!(safe_relative_folder("2026/2026-12-10 Mariage").is_ok());
        assert!(safe_relative_folder("../etc").is_err());
        assert!(safe_relative_folder("/tmp").is_err());
        assert!(safe_relative_folder("").is_err());
    }

    #[test]
    fn unique_destination_avoids_collisions() {
        let dir = std::env::temp_dir().join(format!("sd_import_test_{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let mut taken = HashSet::new();
        let a = unique_destination(&dir, "IMG_0001.CR3", &mut taken);
        let b = unique_destination(&dir, "IMG_0001.CR3", &mut taken);
        assert_eq!(a.file_name().unwrap(), "IMG_0001.CR3");
        assert_eq!(b.file_name().unwrap(), "IMG_0001_1.CR3");
        let _ = fs::remove_dir_all(&dir);
    }

    struct TestHost {
        dir: PathBuf,
    }

    impl Host for TestHost {
        fn config_dir(&self) -> Result<PathBuf, String> {
            Ok(self.dir.join("config"))
        }
        fn emit_progress(&self, _payload: &ProgressPayload) {}
    }

    /// A temp workspace with a fake card holding two photos with the same name and a video.
    fn workspace(name: &str) -> (TestHost, PathBuf) {
        let dir = std::env::temp_dir().join(format!("sd_import_{}_{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let card = dir.join("card");
        fs::create_dir_all(card.join("DCIM/100CANON")).unwrap();
        fs::create_dir_all(card.join("DCIM/101CANON")).unwrap();
        fs::write(
            card.join("DCIM/100CANON/IMG_0001.JPG"),
            vec![1u8; 3_000_000],
        )
        .unwrap();
        fs::write(card.join("DCIM/101CANON/IMG_0001.JPG"), b"second photo").unwrap();
        fs::write(card.join("DCIM/100CANON/MVI_0002.MP4"), b"video").unwrap();
        (TestHost { dir: dir.clone() }, dir)
    }

    fn request(dir: &Path, nas: Option<&str>, only_new: bool, delete: bool) -> ImportRequest {
        ImportRequest {
            card_path: dir.join("card").to_string_lossy().into_owned(),
            relative_folder: "2026/2026-12-10 Test".to_string(),
            mac_base: dir.join("mac").to_string_lossy().into_owned(),
            nas_base: nas.map(|n| dir.join(n).to_string_lossy().into_owned()),
            only_new,
            delete_after_backup: delete,
            selected_paths: None,
        }
    }

    #[test]
    fn imports_to_mac_and_nas_then_clears_card() {
        let (host, dir) = workspace("full");
        fs::create_dir_all(dir.join("nas")).unwrap();

        let summary = run_import(&request(&dir, Some("nas"), true, true), &host).unwrap();

        assert_eq!(
            (
                summary.found,
                summary.copied,
                summary.backed_up,
                summary.deleted
            ),
            (2, 2, 2, 2)
        );
        assert!(summary.failures.is_empty() && !summary.backup_pending);
        for base in ["mac", "nas"] {
            let folder = dir.join(base).join("2026/2026-12-10 Test");
            assert_eq!(
                fs::read(folder.join("IMG_0001.JPG")).unwrap().len(),
                3_000_000
            );
            assert_eq!(
                fs::read(folder.join("IMG_0001_1.JPG")).unwrap(),
                b"second photo"
            );
            assert!(
                !folder.join("MVI_0002.MP4").exists(),
                "videos are not imported"
            );
            let leftovers = fs::read_dir(&folder).unwrap().count();
            assert_eq!(leftovers, 2, "no temporary files left in {}", base);
        }
        assert!(!dir.join("card/DCIM/100CANON/IMG_0001.JPG").exists());
        assert!(!dir.join("card/DCIM/101CANON/IMG_0001.JPG").exists());
        assert!(
            dir.join("card/DCIM/100CANON/MVI_0002.MP4").exists(),
            "videos stay on the card"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn skips_already_imported_photos() {
        let (host, dir) = workspace("only_new");
        fs::create_dir_all(dir.join("nas")).unwrap();

        let first = run_import(&request(&dir, Some("nas"), true, false), &host).unwrap();
        assert_eq!((first.copied, first.deleted), (2, 0));
        assert!(
            dir.join("card/DCIM/100CANON/IMG_0001.JPG").exists(),
            "card kept without the option"
        );

        let second = run_import(&request(&dir, Some("nas"), true, false), &host).unwrap();
        assert_eq!((second.found, second.skipped, second.copied), (2, 2, 0));

        let forced = run_import(&request(&dir, Some("nas"), false, false), &host).unwrap();
        assert_eq!(forced.copied, 2);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_nas_queues_backup_and_keeps_card() {
        let (host, dir) = workspace("no_nas");

        let summary = run_import(&request(&dir, Some("nas"), true, true), &host).unwrap();
        assert!(summary.nas_unavailable && summary.backup_pending);
        assert_eq!(
            (summary.copied, summary.backed_up, summary.deleted),
            (2, 0, 0)
        );
        assert!(dir.join("card/DCIM/100CANON/IMG_0001.JPG").exists());

        let pending = read_config(&host).pending_backups;
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].label, "2026-12-10 Test");

        fs::create_dir_all(dir.join("nas")).unwrap();
        let resumed = run_resume_backup(&pending[0], &host).unwrap();
        assert_eq!(resumed.backed_up, 2);
        assert!(dir.join("nas/2026/2026-12-10 Test/IMG_0001_1.JPG").exists());
        assert!(read_config(&host).pending_backups.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn imports_only_the_selected_photos() {
        let (host, dir) = workspace("selection");
        fs::create_dir_all(dir.join("nas")).unwrap();
        let picked = dir.join("card/DCIM/101CANON/IMG_0001.JPG");
        let mut req = request(&dir, Some("nas"), true, true);
        req.selected_paths = Some(vec![picked.to_string_lossy().into_owned()]);

        let summary = run_import(&req, &host).unwrap();
        assert_eq!(
            (
                summary.found,
                summary.skipped,
                summary.copied,
                summary.deleted
            ),
            (2, 1, 1, 1)
        );
        assert!(!picked.exists());
        assert!(
            dir.join("card/DCIM/100CANON/IMG_0001.JPG").exists(),
            "unselected photo stays on the card"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn no_nas_configured_never_clears_card() {
        let (host, dir) = workspace("nas_unset");
        let summary = run_import(&request(&dir, None, true, true), &host).unwrap();
        assert_eq!((summary.copied, summary.deleted), (2, 0));
        assert!(!summary.backup_pending);
        assert!(dir.join("card/DCIM/101CANON/IMG_0001.JPG").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
