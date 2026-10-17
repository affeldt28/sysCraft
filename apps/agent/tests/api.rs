use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use ferrix_agent::routes::router;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

async fn request(path: &str, token: Option<&str>) -> (StatusCode, Value) {
    let mut request = Request::builder().uri(path);
    if let Some(token) = token {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    let response = router("a".repeat(64))
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
async fn health_is_public_and_uses_package_version() {
    let (status, body) = request("/health", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "status": "healthy", "service": "ferrix-agent", "version": env!("CARGO_PKG_VERSION") })
    );
}

#[tokio::test]
async fn status_requires_correct_token() {
    for token in [None, Some("wrong")] {
        let (status, body) = request("/api/v1/status", token).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["error"]["code"], "unauthorized");
    }
    let (status, body) = request("/api/v1/status", Some(&"a".repeat(64))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "api_version": "v1", "status": "healthy", "service": "ferrix-agent", "version": env!("CARGO_PKG_VERSION"), "identity":"ferrix-local" })
    );
}

#[tokio::test]
async fn unknown_routes_use_json_errors() {
    let (status, body) = request("/unknown", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"]["code"], "not_found");
}
