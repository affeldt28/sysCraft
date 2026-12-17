//! Restricted, symlink-safe file management strictly confined to SysCraft-managed website storage.
use crate::{docker::connect, error::ApiError, hosting::component, operations::Store};
use serde::{Deserialize, Serialize};
use std::{
    fs::OpenOptions,
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

pub const MAX_TEXT_BYTES: usize = 512 * 1024;
pub const MAX_BINARY_BYTES: usize = 1024 * 1024;
const MAX_DIR_ENTRIES: usize = 500;
const MAX_PATH_LEN: usize = 512;
const MAX_PATH_DEPTH: usize = 32;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub kind: String,
    pub size: u64,
    pub modified_at: Option<u64>,
    pub etag: Option<String>,
    pub writable: bool,
    pub sensitive: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct FileListResponse {
    pub website_id: String,
    pub path: String,
    pub entries: Vec<FileEntry>,
    pub truncated: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct FileReadResponse {
    pub website_id: String,
    pub path: String,
    pub encoding: String,
    pub content: String,
    pub size: u64,
    pub etag: String,
    pub sensitive: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum FileMutationRequest {
    Mkdir {
        path: String,
    },
    Rename {
        path: String,
        new_path: String,
        #[serde(default)]
        allow_sensitive_config: bool,
    },
    Delete {
        path: String,
        #[serde(default)]
        allow_sensitive_config: bool,
    },
    WriteText {
        path: String,
        content: String,
        #[serde(default)]
        expected_etag: Option<String>,
        #[serde(default)]
        allow_sensitive_config: bool,
    },
    UploadBase64 {
        path: String,
        content_base64: String,
        #[serde(default)]
        allow_sensitive_config: bool,
    },
}

pub fn validate_relative_path(raw: &str, allow_empty: bool) -> Result<Vec<String>, ApiError> {
    if raw.len() > MAX_PATH_LEN
        || raw.contains(['\0', '\r', '\n', '\\'])
        || raw.starts_with('/')
        || raw.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return Err(ApiError::Validation);
    }
    if raw.is_empty() {
        return if allow_empty {
            Ok(Vec::new())
        } else {
            Err(ApiError::Validation)
        };
    }
    let mut segments = Vec::new();
    for seg in raw.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." || seg.len() > 255 {
            return Err(ApiError::Validation);
        }
        segments.push(seg.to_string());
    }
    if segments.is_empty() || segments.len() > MAX_PATH_DEPTH {
        return Err(ApiError::Validation);
    }
    Ok(segments)
}

fn is_sensitive_filename(name: &str) -> bool {
    matches!(name, "wp-config.php" | ".htaccess" | ".user.ini")
}

fn is_sensitive_path(segments: &[String]) -> bool {
    segments.last().is_some_and(|s| is_sensitive_filename(s))
}

fn file_etag(meta: &std::fs::Metadata) -> String {
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .unwrap_or_default();
    format!(
        "{}:{}:{}",
        meta.len(),
        mtime.as_secs(),
        mtime.subsec_nanos()
    )
}

fn modified_unix_secs(meta: &std::fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
}

fn resolve_confined_existing(root: &Path, segments: &[String]) -> Result<PathBuf, ApiError> {
    let root_meta = std::fs::symlink_metadata(root).map_err(|e| {
        if e.kind() == ErrorKind::NotFound {
            ApiError::NotFound
        } else {
            ApiError::Forbidden
        }
    })?;
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return Err(ApiError::Forbidden);
    }
    let canonical_root = std::fs::canonicalize(root).map_err(|_| ApiError::Forbidden)?;

    let mut cur = root.to_path_buf();
    for seg in segments {
        cur = cur.join(seg);
        let meta = std::fs::symlink_metadata(&cur).map_err(|e| match e.kind() {
            ErrorKind::NotFound => ApiError::NotFound,
            _ => ApiError::Forbidden,
        })?;
        if meta.file_type().is_symlink() {
            return Err(ApiError::Forbidden);
        }
    }
    let canonical = std::fs::canonicalize(&cur).map_err(|_| ApiError::Forbidden)?;
    if !canonical.starts_with(&canonical_root) {
        return Err(ApiError::Forbidden);
    }
    Ok(canonical)
}

fn resolve_confined_parent_and_leaf(
    root: &Path,
    segments: &[String],
) -> Result<(PathBuf, PathBuf, String), ApiError> {
    let (leaf, parent_segs) = segments.split_last().ok_or(ApiError::Validation)?;
    let parent_dir = resolve_confined_existing(root, parent_segs)?;
    if !parent_dir.is_dir() {
        return Err(ApiError::Validation);
    }
    let target = parent_dir.join(leaf);
    if let Ok(meta) = std::fs::symlink_metadata(&target)
        && meta.file_type().is_symlink()
    {
        return Err(ApiError::Forbidden);
    }
    Ok((parent_dir, target, leaf.clone()))
}

fn open_nofollow_read(path: &Path) -> Result<std::fs::File, ApiError> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW);
    }
    opts.open(path).map_err(|e| match e.kind() {
        ErrorKind::NotFound => ApiError::NotFound,
        ErrorKind::PermissionDenied => ApiError::Forbidden,
        _ => ApiError::Forbidden,
    })
}

fn open_nofollow_write(path: &Path) -> Result<std::fs::File, ApiError> {
    let mut opts = OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW);
    }
    opts.open(path).map_err(|_| ApiError::Forbidden)
}

fn preserve_parent_owner_if_wp(parent: &Path, target: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let Ok(pmeta) = std::fs::metadata(parent)
            && pmeta.uid() == 33
            && pmeta.gid() == 33
        {
            // SAFETY: euid check + null-terminated path via CString.
            let is_root = unsafe { libc::geteuid() == 0 };
            if is_root
                && let Ok(cpath) = std::ffi::CString::new(target.as_os_str().as_encoded_bytes())
            {
                unsafe {
                    libc::lchown(cpath.as_ptr(), 33, 33);
                }
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (parent, target);
    }
}

pub async fn resolve_website_storage_root(
    store: &Store,
    website_id: &str,
) -> Result<PathBuf, ApiError> {
    if uuid::Uuid::parse_str(website_id).is_err() {
        return Err(ApiError::Validation);
    }
    let (site_deleted, files_volume) = {
        let j = store.journal.lock().await;
        let site = j.websites.get(website_id).ok_or(ApiError::NotFound)?;
        let vol = j.resources.get(&component(website_id, "files")).cloned();
        (site.deleted || site.desired == "deleted", vol)
    };
    if site_deleted {
        return Err(ApiError::NotFound);
    }

    if let Ok(test_root) = std::env::var("SYSCRAFT_WEBSITE_FILES_ROOT")
        && !test_root.is_empty()
    {
        let p = PathBuf::from(test_root).join(website_id);
        if p.is_dir() {
            return Ok(p);
        }
        return Err(ApiError::NotFound);
    }

    if let Some(vol) = files_volume {
        if let Ok(vol_root) = std::env::var("SYSCRAFT_VOLUME_ROOT")
            && !vol_root.is_empty()
        {
            let candidate = PathBuf::from(vol_root).join(&vol.docker_id).join("_data");
            if candidate.is_dir() {
                return Ok(candidate);
            }
        }
        if let Ok(docker) = connect()
            && let Ok(info) = docker.inspect_volume(&vol.docker_id).await
        {
            let mp = PathBuf::from(&info.mountpoint);
            if mp.is_dir() {
                return Ok(mp);
            }
        }
    }

    let git_dir = PathBuf::from(format!("/var/lib/syscraft/git-{website_id}"));
    if git_dir.is_dir() {
        return Ok(git_dir);
    }

    Err(ApiError::NotFound)
}

pub fn list_dir(
    root: &Path,
    website_id: &str,
    rel_path: &str,
) -> Result<FileListResponse, ApiError> {
    let segs = validate_relative_path(rel_path, true)?;
    let dir = resolve_confined_existing(root, &segs)?;
    if !dir.is_dir() {
        return Err(ApiError::Validation);
    }
    let mut entries = Vec::new();
    let mut truncated = false;
    let rd = std::fs::read_dir(&dir).map_err(|_| ApiError::Forbidden)?;
    for item in rd {
        let Ok(entry) = item else { continue };
        let name = entry.file_name().to_string_lossy().to_string();
        if name.is_empty() || name.contains(['/', '\\', '\0']) {
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            // Never expose symlink targets inside managed listings.
            continue;
        }
        if entries.len() >= MAX_DIR_ENTRIES {
            truncated = true;
            break;
        }
        let child_rel = if segs.is_empty() {
            name.clone()
        } else {
            format!("{}/{name}", segs.join("/"))
        };
        let is_dir = meta.is_dir();
        entries.push(FileEntry {
            sensitive: is_sensitive_filename(&name),
            name,
            path: child_rel,
            kind: if is_dir {
                "directory".into()
            } else {
                "file".into()
            },
            size: if is_dir { 0 } else { meta.len() },
            modified_at: modified_unix_secs(&meta),
            etag: if is_dir { None } else { Some(file_etag(&meta)) },
            writable: !meta.permissions().readonly(),
        });
    }
    entries.sort_by(|a, b| match (a.kind.as_str(), b.kind.as_str()) {
        ("directory", "file") => std::cmp::Ordering::Less,
        ("file", "directory") => std::cmp::Ordering::Greater,
        _ => a.name.cmp(&b.name),
    });
    Ok(FileListResponse {
        website_id: website_id.to_string(),
        path: segs.join("/"),
        entries,
        truncated,
    })
}

pub fn read_file_content(
    root: &Path,
    website_id: &str,
    rel_path: &str,
    as_base64: bool,
) -> Result<FileReadResponse, ApiError> {
    let segs = validate_relative_path(rel_path, false)?;
    let target = resolve_confined_existing(root, &segs)?;
    let meta = std::fs::symlink_metadata(&target).map_err(|_| ApiError::NotFound)?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(ApiError::Forbidden);
    }
    let limit = if as_base64 {
        MAX_BINARY_BYTES
    } else {
        MAX_TEXT_BYTES
    };
    if meta.len() > limit as u64 {
        return Err(ApiError::Validation);
    }
    let mut file = open_nofollow_read(&target)?;
    let mut buf = Vec::with_capacity(meta.len() as usize);
    (&mut file)
        .take((limit + 1) as u64)
        .read_to_end(&mut buf)
        .map_err(|_| ApiError::Internal)?;
    if buf.len() > limit {
        return Err(ApiError::Validation);
    }
    let (encoding, content) = if as_base64 {
        ("base64".to_string(), base64_encode(&buf))
    } else {
        let text = String::from_utf8(buf).map_err(|_| ApiError::Validation)?;
        ("utf-8".to_string(), text)
    };
    Ok(FileReadResponse {
        website_id: website_id.to_string(),
        path: segs.join("/"),
        encoding,
        content,
        size: meta.len(),
        etag: file_etag(&meta),
        sensitive: is_sensitive_path(&segs),
    })
}

pub fn apply_mutation(root: &Path, req: &FileMutationRequest) -> Result<FileEntry, ApiError> {
    match req {
        FileMutationRequest::Mkdir { path } => {
            let segs = validate_relative_path(path, false)?;
            let (parent, target, name) = resolve_confined_parent_and_leaf(root, &segs)?;
            if target.exists() {
                return Err(ApiError::Conflict);
            }
            std::fs::create_dir(&target).map_err(|_| ApiError::Internal)?;
            preserve_parent_owner_if_wp(&parent, &target);
            let meta = std::fs::symlink_metadata(&target).map_err(|_| ApiError::Internal)?;
            Ok(FileEntry {
                name,
                path: segs.join("/"),
                kind: "directory".into(),
                size: 0,
                modified_at: modified_unix_secs(&meta),
                etag: None,
                writable: true,
                sensitive: false,
            })
        }
        FileMutationRequest::Rename {
            path,
            new_path,
            allow_sensitive_config,
        } => {
            let from_segs = validate_relative_path(path, false)?;
            let to_segs = validate_relative_path(new_path, false)?;
            if (is_sensitive_path(&from_segs) || is_sensitive_path(&to_segs))
                && !*allow_sensitive_config
            {
                return Err(ApiError::Validation);
            }
            let src = resolve_confined_existing(root, &from_segs)?;
            let (dst_parent, dst, dst_name) = resolve_confined_parent_and_leaf(root, &to_segs)?;
            if dst.exists() {
                return Err(ApiError::Conflict);
            }
            std::fs::rename(&src, &dst).map_err(|_| ApiError::Internal)?;
            preserve_parent_owner_if_wp(&dst_parent, &dst);
            let meta = std::fs::symlink_metadata(&dst).map_err(|_| ApiError::Internal)?;
            let is_dir = meta.is_dir();
            Ok(FileEntry {
                name: dst_name,
                path: to_segs.join("/"),
                kind: if is_dir {
                    "directory".into()
                } else {
                    "file".into()
                },
                size: if is_dir { 0 } else { meta.len() },
                modified_at: modified_unix_secs(&meta),
                etag: if is_dir { None } else { Some(file_etag(&meta)) },
                writable: !meta.permissions().readonly(),
                sensitive: is_sensitive_path(&to_segs),
            })
        }
        FileMutationRequest::Delete {
            path,
            allow_sensitive_config,
        } => {
            let segs = validate_relative_path(path, false)?;
            if is_sensitive_path(&segs) && !*allow_sensitive_config {
                return Err(ApiError::Validation);
            }
            let target = resolve_confined_existing(root, &segs)?;
            let meta = std::fs::symlink_metadata(&target).map_err(|_| ApiError::NotFound)?;
            if meta.file_type().is_symlink() {
                return Err(ApiError::Forbidden);
            }
            if meta.is_dir() {
                // Only permit deleting directories without hidden symlink escapes inside them.
                ensure_tree_no_symlinks(&target)?;
                std::fs::remove_dir_all(&target).map_err(|_| ApiError::Internal)?;
            } else {
                std::fs::remove_file(&target).map_err(|_| ApiError::Internal)?;
            }
            let name = segs.last().cloned().unwrap_or_default();
            Ok(FileEntry {
                name,
                path: segs.join("/"),
                kind: if meta.is_dir() {
                    "directory".into()
                } else {
                    "file".into()
                },
                size: 0,
                modified_at: None,
                etag: None,
                writable: true,
                sensitive: is_sensitive_path(&segs),
            })
        }
        FileMutationRequest::WriteText {
            path,
            content,
            expected_etag,
            allow_sensitive_config,
        } => {
            if content.len() > MAX_TEXT_BYTES || content.contains('\0') {
                return Err(ApiError::Validation);
            }
            let segs = validate_relative_path(path, false)?;
            if is_sensitive_path(&segs) && !*allow_sensitive_config {
                return Err(ApiError::Validation);
            }
            let (parent, target, name) = resolve_confined_parent_and_leaf(root, &segs)?;
            if let Some(exp) = expected_etag {
                match std::fs::symlink_metadata(&target) {
                    Ok(meta) => {
                        if meta.file_type().is_symlink() {
                            return Err(ApiError::Forbidden);
                        }
                        if &file_etag(&meta) != exp {
                            return Err(ApiError::Conflict);
                        }
                    }
                    Err(e) if e.kind() == ErrorKind::NotFound => return Err(ApiError::Conflict),
                    Err(_) => return Err(ApiError::Forbidden),
                }
            } else if let Ok(meta) = std::fs::symlink_metadata(&target)
                && (meta.file_type().is_symlink() || meta.is_dir())
            {
                return Err(ApiError::Forbidden);
            }
            let mut file = open_nofollow_write(&target)?;
            file.write_all(content.as_bytes())
                .map_err(|_| ApiError::Internal)?;
            file.sync_all().map_err(|_| ApiError::Internal)?;
            preserve_parent_owner_if_wp(&parent, &target);
            let meta = std::fs::symlink_metadata(&target).map_err(|_| ApiError::Internal)?;
            Ok(FileEntry {
                name,
                path: segs.join("/"),
                kind: "file".into(),
                size: meta.len(),
                modified_at: modified_unix_secs(&meta),
                etag: Some(file_etag(&meta)),
                writable: !meta.permissions().readonly(),
                sensitive: is_sensitive_path(&segs),
            })
        }
        FileMutationRequest::UploadBase64 {
            path,
            content_base64,
            allow_sensitive_config,
        } => {
            let decoded = base64_decode(content_base64)?;
            if decoded.len() > MAX_BINARY_BYTES {
                return Err(ApiError::Validation);
            }
            let segs = validate_relative_path(path, false)?;
            if is_sensitive_path(&segs) && !*allow_sensitive_config {
                return Err(ApiError::Validation);
            }
            let (parent, target, name) = resolve_confined_parent_and_leaf(root, &segs)?;
            if let Ok(meta) = std::fs::symlink_metadata(&target)
                && (meta.file_type().is_symlink() || meta.is_dir())
            {
                return Err(ApiError::Forbidden);
            }
            let mut file = open_nofollow_write(&target)?;
            file.write_all(&decoded).map_err(|_| ApiError::Internal)?;
            file.sync_all().map_err(|_| ApiError::Internal)?;
            preserve_parent_owner_if_wp(&parent, &target);
            let meta = std::fs::symlink_metadata(&target).map_err(|_| ApiError::Internal)?;
            Ok(FileEntry {
                name,
                path: segs.join("/"),
                kind: "file".into(),
                size: meta.len(),
                modified_at: modified_unix_secs(&meta),
                etag: Some(file_etag(&meta)),
                writable: !meta.permissions().readonly(),
                sensitive: is_sensitive_path(&segs),
            })
        }
    }
}

fn ensure_tree_no_symlinks(dir: &Path) -> Result<(), ApiError> {
    for entry in std::fs::read_dir(dir).map_err(|_| ApiError::Forbidden)? {
        let entry = entry.map_err(|_| ApiError::Forbidden)?;
        let meta = std::fs::symlink_metadata(entry.path()).map_err(|_| ApiError::Forbidden)?;
        if meta.file_type().is_symlink() {
            return Err(ApiError::Forbidden);
        }
        if meta.is_dir() {
            ensure_tree_no_symlinks(&entry.path())?;
        }
    }
    Ok(())
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn base64_decode(input: &str) -> Result<Vec<u8>, ApiError> {
    let clean: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if !clean.len().is_multiple_of(4) {
        return Err(ApiError::Validation);
    }
    let val = |c: u8| -> Result<u8, ApiError> {
        match c {
            b'A'..=b'Z' => Ok(c - b'A'),
            b'a'..=b'z' => Ok(c - b'a' + 26),
            b'0'..=b'9' => Ok(c - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err(ApiError::Validation),
        }
    };
    let mut out = Vec::with_capacity(clean.len() / 4 * 3);
    let chunks = clean.as_chunks::<4>().0;
    let last_index = chunks.len().saturating_sub(1);
    for (idx, &[c0, c1, c2, c3]) in chunks.iter().enumerate() {
        let a = val(c0)?;
        let b = val(c1)?;
        let pad2 = c2 == b'=';
        let pad3 = c3 == b'=';
        if (pad2 || pad3) && idx != last_index {
            return Err(ApiError::Validation);
        }
        if pad2 && !pad3 {
            return Err(ApiError::Validation);
        }
        let c = if pad2 { 0 } else { val(c2)? };
        let d = if pad3 { 0 } else { val(c3)? };
        if pad2 && (b & 0x0f) != 0 {
            return Err(ApiError::Validation);
        }
        if !pad2 && pad3 && (c & 0x03) != 0 {
            return Err(ApiError::Validation);
        }
        out.push((a << 2) | (b >> 4));
        if !pad2 {
            out.push((b << 4) | (c >> 2));
        }
        if !pad3 {
            out.push((c << 6) | d);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_traversal_absolute_paths_and_control_chars() {
        for bad in [
            "/",
            "/etc/passwd",
            "../etc/passwd",
            "wp-content/../../etc/passwd",
            "a\\b",
            "a/\0/b",
            ".",
            "wp-content/./file.php",
        ] {
            assert!(
                validate_relative_path(bad, false).is_err(),
                "expected err for {bad}"
            );
        }
        assert_eq!(
            validate_relative_path("", true).unwrap(),
            Vec::<String>::new()
        );
        assert_eq!(
            validate_relative_path("wp-content/uploads/logo.png", false).unwrap(),
            vec!["wp-content", "uploads", "logo.png"]
        );
    }

    #[test]
    fn rejects_symlink_escape_for_read_list_write_and_delete() {
        let base =
            std::env::temp_dir().join(format!("syscraft-files-sec-{}", uuid::Uuid::new_v4()));
        let site_root = base.join("site-a");
        let outside_dir = base.join("outside");
        std::fs::create_dir_all(&site_root).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();
        std::fs::write(outside_dir.join("secret.txt"), "top-secret").unwrap();

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside_dir.join("secret.txt"), site_root.join("leak.txt"))
                .unwrap();
            std::os::unix::fs::symlink(&outside_dir, site_root.join("escape-dir")).unwrap();

            assert!(read_file_content(&site_root, "site-a", "leak.txt", false).is_err());
            assert!(
                read_file_content(&site_root, "site-a", "escape-dir/secret.txt", false).is_err()
            );
            assert!(list_dir(&site_root, "site-a", "escape-dir").is_err());

            // Listings hide symlinks inside site root
            let listed = list_dir(&site_root, "site-a", "").unwrap();
            assert!(listed.entries.is_empty());

            // Writing/deleting symlink targets fails
            assert!(
                apply_mutation(
                    &site_root,
                    &FileMutationRequest::WriteText {
                        path: "leak.txt".into(),
                        content: "overwrite".into(),
                        expected_etag: None,
                        allow_sensitive_config: false,
                    }
                )
                .is_err()
            );
            assert!(
                apply_mutation(
                    &site_root,
                    &FileMutationRequest::Delete {
                        path: "escape-dir".into(),
                        allow_sensitive_config: false,
                    }
                )
                .is_err()
            );
            assert_eq!(
                std::fs::read_to_string(outside_dir.join("secret.txt")).unwrap(),
                "top-secret"
            );
        }

        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn supports_crud_etag_conflicts_sensitive_guard_and_utf8_bounds() {
        let base =
            std::env::temp_dir().join(format!("syscraft-files-crud-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&base).unwrap();

        apply_mutation(
            &base,
            &FileMutationRequest::Mkdir {
                path: "themes".into(),
            },
        )
        .unwrap();
        let written = apply_mutation(
            &base,
            &FileMutationRequest::WriteText {
                path: "themes/style.css".into(),
                content: "body { color: #D91A8C; }".into(),
                expected_etag: None,
                allow_sensitive_config: false,
            },
        )
        .unwrap();

        let read_back = read_file_content(&base, "site-a", "themes/style.css", false).unwrap();
        assert_eq!(read_back.content, "body { color: #D91A8C; }");
        assert_eq!(Some(read_back.etag.clone()), written.etag);

        // Stale ETag rejected with Conflict
        let conflict = apply_mutation(
            &base,
            &FileMutationRequest::WriteText {
                path: "themes/style.css".into(),
                content: "stale write".into(),
                expected_etag: Some("0:0:0".into()),
                allow_sensitive_config: false,
            },
        );
        assert!(matches!(conflict, Err(ApiError::Conflict)));

        // wp-config.php blocked unless explicitly acknowledged
        let blocked_wp = apply_mutation(
            &base,
            &FileMutationRequest::WriteText {
                path: "wp-config.php".into(),
                content: "<?php".into(),
                expected_etag: None,
                allow_sensitive_config: false,
            },
        );
        assert!(matches!(blocked_wp, Err(ApiError::Validation)));

        // Base64 binary upload/download round-trip
        let bin = b"\x89PNG\r\n\x1a\nhello";
        apply_mutation(
            &base,
            &FileMutationRequest::UploadBase64 {
                path: "themes/logo.png".into(),
                content_base64: base64_encode(bin),
                allow_sensitive_config: false,
            },
        )
        .unwrap();
        let dl = read_file_content(&base, "site-a", "themes/logo.png", true).unwrap();
        assert_eq!(dl.encoding, "base64");
        assert_eq!(base64_decode(&dl.content).unwrap(), bin);

        // Invalid UTF-8 rejected in text mode
        assert!(read_file_content(&base, "site-a", "themes/logo.png", false).is_err());

        // Rename & delete
        apply_mutation(
            &base,
            &FileMutationRequest::Rename {
                path: "themes/style.css".into(),
                new_path: "themes/main.css".into(),
                allow_sensitive_config: false,
            },
        )
        .unwrap();
        assert!(read_file_content(&base, "site-a", "themes/main.css", false).is_ok());

        apply_mutation(
            &base,
            &FileMutationRequest::Delete {
                path: "themes".into(),
                allow_sensitive_config: false,
            },
        )
        .unwrap();
        assert!(list_dir(&base, "site-a", "").unwrap().entries.is_empty());

        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn base64_decode_rejects_midstream_padding_and_nonzero_pad_bits() {
        assert_eq!(base64_decode("SGVsbG8=").unwrap(), b"Hello");
        assert_eq!(base64_decode("YQ==").unwrap(), b"a");
        // Mid-stream padding must fail
        assert!(matches!(
            base64_decode("YQ==YQ=="),
            Err(ApiError::Validation)
        ));
        assert!(matches!(
            base64_decode("SGVsbG=A"),
            Err(ApiError::Validation)
        ));
        // Non-zero trailing pad bits must fail (e.g. 'YB==' has low 4 bits of 'B' = 1)
        assert!(matches!(base64_decode("YB=="), Err(ApiError::Validation)));
        assert!(matches!(
            base64_decode("SGVsbGz="),
            Err(ApiError::Validation)
        ));
    }
}
