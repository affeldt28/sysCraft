use super::{BackupError, Result};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
};

pub fn executable(variable: &str, fallback: &str) -> Result<PathBuf> {
    let configured = std::env::var_os(variable)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(fallback));
    if !configured.is_absolute() {
        return Err(BackupError::Validation);
    }
    let path = std::fs::canonicalize(configured).map_err(|_| BackupError::ToolUnavailable)?;
    let metadata = std::fs::metadata(&path).map_err(|_| BackupError::ToolUnavailable)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o022 != 0 || metadata.permissions().mode() & 0o111 == 0
        {
            return Err(BackupError::ToolUnavailable);
        }
    }
    if !metadata.is_file() {
        return Err(BackupError::ToolUnavailable);
    }
    Ok(path)
}
async fn bounded(mut input: impl AsyncRead + Unpin, maximum: usize) -> Result<Vec<u8>> {
    let mut output = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let n = input
            .read(&mut chunk)
            .await
            .map_err(|_| BackupError::Process)?;
        if n == 0 {
            return Ok(output);
        }
        if output.len() + n > maximum {
            return Err(BackupError::Limit);
        }
        output.extend_from_slice(&chunk[..n]);
    }
}
/// Outputs remain private. Tool stderr is drained but never returned or logged: it can contain secrets.
pub async fn run(
    executable: &Path,
    arguments: &[String],
    environment: &BTreeMap<String, String>,
    directory: &Path,
    seconds: u64,
) -> Result<Vec<u8>> {
    let mut command = Command::new(executable);
    command
        .args(arguments)
        .current_dir(directory)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("LANG", "C.UTF-8")
        .env("HOME", directory)
        .env("TMPDIR", directory)
        .envs(environment)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(target_os = "linux")]
    {
        let parent = std::process::id();
        // These calls are async-signal-safe and use no allocation in the child.
        unsafe {
            command.pre_exec(move || {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL) == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                if libc::getppid() as u32 != parent {
                    return Err(std::io::Error::from_raw_os_error(libc::EINTR));
                }
                Ok(())
            });
        }
    }
    let mut child = command.spawn().map_err(|_| BackupError::ToolUnavailable)?;
    let stdout = child.stdout.take().ok_or(BackupError::Process)?;
    let stderr = child.stderr.take().ok_or(BackupError::Process)?;
    let work = async {
        let (output, _) = tokio::try_join!(bounded(stdout, 8 * 1024 * 1024), async {
            // Drain arbitrarily verbose errors with bounded memory; never retain their content.
            let mut stderr = stderr;
            let mut buffer = [0u8; 8192];
            loop {
                if stderr
                    .read(&mut buffer)
                    .await
                    .map_err(|_| BackupError::Process)?
                    == 0
                {
                    break;
                }
            }
            Ok(())
        })?;
        if !child
            .wait()
            .await
            .map_err(|_| BackupError::Process)?
            .success()
        {
            return Err(BackupError::Process);
        }
        Ok(output)
    };
    match tokio::time::timeout(std::time::Duration::from_secs(seconds), work).await {
        Ok(value) => value,
        Err(_) => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            Err(BackupError::Timeout)
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn enforces_output_limits_and_redacts_tool_errors() {
        let exe = Path::new("/bin/sh");
        let root = std::env::temp_dir();
        let error = run(
            exe,
            &[
                "-c".into(),
                "printf 'sensitive-password' >&2; exit 1".into(),
            ],
            &BTreeMap::new(),
            &root,
            2,
        )
        .await
        .unwrap_err();
        assert!(!format!("{error:?} {error}").contains("sensitive-password"));
        assert!(matches!(
            bounded(&b"12345"[..], 4).await,
            Err(BackupError::Limit)
        ));
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn timeout_and_cancellation_stop_the_tool_process() {
        let directory =
            std::env::temp_dir().join(format!("syscraft-tool-{}", uuid::Uuid::new_v4()));
        super::super::repository::private_directory(&directory).unwrap();
        let command = |marker: &str| {
            vec![
                "-ec".into(),
                "printf '%s' \"$$\" > \"$1\"; exec sleep 30".into(),
                "syscraft".into(),
                marker.into(),
            ]
        };
        let executable_path = |marker: &str| {
            let pid = std::fs::read_to_string(directory.join(marker)).unwrap();
            PathBuf::from(format!("/proc/{}/exe", pid.parse::<u32>().unwrap()))
        };
        let timeout = run(
            Path::new("/bin/sh"),
            &command("timeout"),
            &BTreeMap::new(),
            &directory,
            1,
        )
        .await;
        assert!(matches!(timeout, Err(BackupError::Timeout)));
        assert!(std::fs::read_link(executable_path("timeout")).is_err());

        let working_directory = directory.clone();
        let arguments = command("cancel");
        let transfer = tokio::spawn(async move {
            run(
                Path::new("/bin/sh"),
                &arguments,
                &BTreeMap::new(),
                &working_directory,
                30,
            )
            .await
        });
        let interval = std::time::Duration::from_millis(10);
        let pid_file = directory.join("cancel");
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while !std::fs::read_to_string(&pid_file).is_ok_and(|pid| pid.parse::<u32>().is_ok()) {
                tokio::time::sleep(interval).await;
            }
        })
        .await
        .unwrap();
        let child = executable_path("cancel");
        assert!(std::fs::read_link(&child).is_ok());
        transfer.abort();
        assert!(transfer.await.unwrap_err().is_cancelled());
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while std::fs::read_link(&child).is_ok() {
                tokio::time::sleep(interval).await;
            }
        })
        .await
        .unwrap();
        std::fs::remove_dir_all(directory).unwrap();
    }
}
