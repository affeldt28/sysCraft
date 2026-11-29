//! Bounded Docker exec/archive streams; no database archive is buffered in agent memory.
use super::{BackupError, Result};
use bollard::{
    Docker,
    container::LogOutput,
    exec::{CreateExecOptions, StartExecResults},
    query_parameters::{
        DownloadFromContainerOptions, RemoveContainerOptions, UploadToContainerOptions,
    },
};
use futures_util::StreamExt;
use std::path::Path;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub async fn command_to_file(
    docker: &Docker,
    id: &str,
    argv: Vec<String>,
    env: Vec<String>,
    output: Option<&Path>,
    input: Option<&Path>,
    maximum: u64,
) -> Result<u64> {
    let created = docker
        .create_exec(
            id,
            CreateExecOptions {
                cmd: Some(argv),
                env: Some(env),
                attach_stdout: Some(true),
                attach_stderr: Some(true),
                attach_stdin: Some(input.is_some()),
                ..Default::default()
            },
        )
        .await
        .map_err(|_| BackupError::Process)?;
    let StartExecResults::Attached {
        output: mut stream,
        input: mut stdin,
    } = docker
        .start_exec(&created.id, None)
        .await
        .map_err(|_| BackupError::Process)?
    else {
        return Err(BackupError::Process);
    };
    let mut file = if let Some(path) = output {
        Some(
            tokio::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW)
                .open(path)
                .await
                .map_err(|_| BackupError::Storage)?,
        )
    } else {
        None
    };
    let read = async {
        let mut bytes = 0_u64;
        while let Some(frame) = stream.next().await {
            let frame = frame.map_err(|_| BackupError::Process)?;
            if let LogOutput::StdOut { message } = frame {
                bytes = bytes
                    .checked_add(message.len() as u64)
                    .ok_or(BackupError::Limit)?;
                if bytes > maximum {
                    return Err(BackupError::Limit);
                }
                if let Some(file) = file.as_mut() {
                    file.write_all(&message)
                        .await
                        .map_err(|_| BackupError::Storage)?;
                }
            }
        }
        if let Some(file) = file.as_mut() {
            file.sync_all().await.map_err(|_| BackupError::Storage)?;
        }
        Ok(bytes)
    };
    let write = async {
        if let Some(path) = input {
            let mut file = tokio::fs::File::open(path)
                .await
                .map_err(|_| BackupError::Storage)?;
            let mut buffer = [0_u8; 65536];
            let mut bytes = 0_u64;
            loop {
                let n = file
                    .read(&mut buffer)
                    .await
                    .map_err(|_| BackupError::Storage)?;
                if n == 0 {
                    break;
                }
                bytes += n as u64;
                if bytes > maximum {
                    return Err(BackupError::Limit);
                }
                stdin
                    .write_all(&buffer[..n])
                    .await
                    .map_err(|_| BackupError::Process)?;
            }
            stdin.shutdown().await.map_err(|_| BackupError::Process)?;
        }
        Ok(())
    };
    let (bytes, ()) = tokio::try_join!(read, write)?;
    if docker
        .inspect_exec(&created.id)
        .await
        .map_err(|_| BackupError::Process)?
        .exit_code
        != Some(0)
    {
        return Err(BackupError::Process);
    }
    Ok(bytes)
}
pub async fn archive(
    docker: &Docker,
    id: &str,
    path: &str,
    target: &Path,
    maximum: u64,
) -> Result<u64> {
    let mut stream = docker
        .download_from_container(id, Some(DownloadFromContainerOptions { path: path.into() }));
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(target)
        .await
        .map_err(|_| BackupError::Storage)?;
    let mut bytes = 0_u64;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| BackupError::Process)?;
        bytes += chunk.len() as u64;
        if bytes > maximum {
            return Err(BackupError::Limit);
        }
        file.write_all(&chunk)
            .await
            .map_err(|_| BackupError::Storage)?;
    }
    file.sync_all().await.map_err(|_| BackupError::Storage)?;
    Ok(bytes)
}
/// Helper containers are disposable, never application/database server containers.
pub async fn remove_helper(docker: &Docker, id: &str) -> Result<()> {
    docker
        .remove_container(
            id,
            Some(RemoveContainerOptions {
                force: true,
                v: true,
                ..Default::default()
            }),
        )
        .await
        .map_err(|_| BackupError::Process)
}

pub async fn upload_archive(
    docker: &Docker,
    id: &str,
    destination: &str,
    archive: &Path,
) -> Result<()> {
    let input = tokio::fs::File::open(archive)
        .await
        .map_err(|_| BackupError::Storage)?;
    let body = futures_util::stream::try_unfold(input, |mut file| async move {
        let mut buffer = vec![0_u8; 65536];
        let size = file.read(&mut buffer).await?;
        if size == 0 {
            return Ok(None);
        }
        buffer.truncate(size);
        Ok(Some((buffer.into(), file)))
    });
    docker
        .upload_to_container(
            id,
            Some(UploadToContainerOptions {
                path: destination.into(),
                copy_uidgid: Some("true".into()),
                no_overwrite_dir_non_dir: Some("true".into()),
            }),
            bollard::body_try_stream(body),
        )
        .await
        .map_err(|_| BackupError::Process)
}
