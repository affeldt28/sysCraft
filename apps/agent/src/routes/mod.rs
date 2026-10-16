pub mod health;

use crate::error::ApiError;
use axum::{
    Json, Router,
    extract::Request,
    extract::State,
    http::{HeaderMap, header},
    middleware::{self, Next},
    response::Response,
    routing::get,
};
use ferrix_core::AgentStatus;
use std::sync::Arc;
use subtle::ConstantTimeEq;

pub fn router(token: String) -> Router {
    let protected = Router::new()
        .route("/api/v1/status", get(status))
        .route_layer(middleware::from_fn_with_state(
            Arc::new(token),
            authenticate,
        ));
    Router::new()
        .route("/health", get(health::health))
        .merge(protected)
        .fallback(|| async { ApiError::NotFound })
        .method_not_allowed_fallback(|| async { ApiError::MethodNotAllowed })
}

async fn authenticate(
    State(token): State<Arc<String>>,
    headers: HeaderMap,
    request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let supplied = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .ok_or(ApiError::Unauthorized)?;
    if !bool::from(supplied.as_bytes().ct_eq(token.as_bytes())) {
        return Err(ApiError::Unauthorized);
    }
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .insert("cache-control", "no-store".parse().unwrap());
    Ok(response)
}

async fn status() -> Json<AgentStatus> {
    Json(AgentStatus {
        api_version: "v1",
        status: "healthy",
        service: "ferrix-agent",
        version: env!("CARGO_PKG_VERSION"),
    })
}
