use axum::{
    Json,
    http::{HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ApiError {
    #[error("{0}")]
    Backup(#[from] crate::backup::BackupError),
    #[error("{0}")]
    Database(#[from] syscraft_database::DatabaseError),
    #[error("resource ownership or capability denied")]
    Forbidden,
    #[error("resource conflict or unsafe state")]
    Conflict,
    #[error("a valid bearer token is required")]
    Unauthorized,
    #[error("invalid request")]
    Validation,
    #[error("Docker is unavailable")]
    DockerUnavailable,
    #[error("infrastructure service is unavailable")]
    InfrastructureUnavailable,
    #[error("operation is not supported by this agent")]
    UnsupportedOperation,
    #[error("agent is sampling initial metrics")]
    AgentUnavailable,
    #[error("request timed out")]
    Timeout,
    #[error("internal error")]
    Internal,
    #[error("route not found")]
    NotFound,
    #[error("method not allowed")]
    MethodNotAllowed,
}

#[derive(Serialize)]
struct ErrorBody {
    error: ErrorDetail,
}
#[derive(Serialize)]
struct ErrorDetail {
    code: &'static str,
    message: String,
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, code) = match self {
            Self::Backup(ref error) => (StatusCode::BAD_GATEWAY, error.code()),
            Self::Database(ref error) => (StatusCode::BAD_GATEWAY, error.code()),
            Self::Forbidden => (StatusCode::FORBIDDEN, "forbidden"),
            Self::Conflict => (StatusCode::CONFLICT, "conflict"),
            Self::Validation => (StatusCode::BAD_REQUEST, "validation_error"),
            Self::DockerUnavailable => (StatusCode::SERVICE_UNAVAILABLE, "docker_unavailable"),
            Self::InfrastructureUnavailable => (
                StatusCode::SERVICE_UNAVAILABLE,
                "infrastructure_unavailable",
            ),
            Self::UnsupportedOperation => (StatusCode::NOT_IMPLEMENTED, "unsupported_operation"),
            Self::AgentUnavailable => (StatusCode::SERVICE_UNAVAILABLE, "agent_unavailable"),
            Self::Timeout => (StatusCode::GATEWAY_TIMEOUT, "request_timeout"),
            Self::Internal => (StatusCode::INTERNAL_SERVER_ERROR, "internal_error"),
            Self::Unauthorized => (StatusCode::UNAUTHORIZED, "unauthorized"),
            Self::NotFound => (StatusCode::NOT_FOUND, "not_found"),
            Self::MethodNotAllowed => (StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed"),
        };
        let mut response = (
            status,
            Json(ErrorBody {
                error: ErrorDetail {
                    code,
                    message: self.to_string(),
                },
            }),
        )
            .into_response();
        response
            .headers_mut()
            .insert("cache-control", HeaderValue::from_static("no-store"));
        if status == StatusCode::UNAUTHORIZED {
            response
                .headers_mut()
                .insert("www-authenticate", HeaderValue::from_static("Bearer"));
        }
        response
    }
}
