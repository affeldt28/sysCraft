//! Restricted backup tools and managed repositories. No shell or caller-supplied paths.
pub mod adapters;
pub mod coordinator;
pub mod docker_stream;
mod maria_dump;
pub mod models;
pub mod process;
pub mod repository;
pub(crate) mod restore;
use thiserror::Error;
#[derive(Debug, Error)]
pub enum BackupError {
    #[error("invalid backup configuration")]
    Validation,
    #[error("backup resource ownership denied")]
    Ownership,
    #[error("backup repository or resource is busy")]
    Busy,
    #[error("backup tool is unavailable")]
    ToolUnavailable,
    #[error("backup tool failed; inspect the recorded stage")]
    Process,
    #[error("backup tool deadline exceeded")]
    Timeout,
    #[error("backup output or temporary storage limit exceeded")]
    Limit,
    #[error("backup integrity or compatibility check failed")]
    Integrity,
    #[error("backup filesystem operation failed")]
    Storage,
}
impl BackupError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Validation => "backup_validation",
            Self::Ownership => "backup_ownership",
            Self::Busy => "backup_busy",
            Self::ToolUnavailable => "backup_tool_unavailable",
            Self::Process => "backup_process_failed",
            Self::Timeout => "backup_timeout",
            Self::Limit => "backup_limit",
            Self::Integrity => "backup_integrity",
            Self::Storage => "backup_storage",
        }
    }
}
pub type Result<T> = std::result::Result<T, BackupError>;
