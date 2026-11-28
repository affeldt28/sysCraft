//! Bouncer credentials permit decision reads only. No generic HTTP or cscli capability.
use super::models::{Decision, Health};
use futures_util::StreamExt;
use reqwest::{
    Client, Url,
    header::{HeaderMap, HeaderValue},
};
use std::{net::IpAddr, time::Duration};

fn endpoint(value: &str) -> Option<Url> {
    let url = Url::parse(value).ok()?;
    if !["http", "https"].contains(&url.scheme())
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    // Literal addresses only: no DNS rebinding, metadata endpoint or public LAPI.
    let ip: IpAddr = url.host_str()?.trim_matches(['[', ']']).parse().ok()?;
    let private = match ip {
        IpAddr::V4(ip) => ip.is_loopback() || ip.is_private(),
        IpAddr::V6(ip) => ip.is_loopback() || (ip.segments()[0] & 0xfe00 == 0xfc00),
    };
    private.then_some(url)
}
fn parse(bytes: &[u8]) -> Result<Vec<Decision>, Health> {
    // CrowdSec returns null when there are no active decisions on older versions.
    let result: Option<Vec<Decision>> =
        serde_json::from_slice(bytes).map_err(|_| Health::InvalidResponse)?;
    let decisions = result.unwrap_or_default();
    if decisions.len() > 1000 || !decisions.iter().all(Decision::valid) {
        return Err(Health::InvalidResponse);
    }
    Ok(decisions)
}
async fn decisions(url: Url, key: &str) -> Result<Vec<Decision>, Health> {
    if key.is_empty() || key.len() > 512 || key.chars().any(char::is_control) {
        return Err(Health::InvalidResponse);
    }
    let mut headers = HeaderMap::new();
    let mut value = HeaderValue::from_str(key).map_err(|_| Health::InvalidResponse)?;
    value.set_sensitive(true);
    headers.insert("X-Api-Key", value);
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(5))
        .default_headers(headers)
        .build()
        .map_err(|_| Health::Unavailable)?;
    let response = client
        .get(
            url.join("v1/decisions")
                .map_err(|_| Health::InvalidResponse)?,
        )
        .send()
        .await
        .map_err(|_| Health::Unavailable)?;
    if matches!(response.status().as_u16(), 401 | 403) {
        return Err(Health::Unauthorized);
    }
    if !response.status().is_success() {
        return Err(Health::Unavailable);
    }
    let mut bytes = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| Health::Unavailable)?;
        if bytes.len() + chunk.len() > 1_048_576 {
            return Err(Health::InvalidResponse);
        }
        bytes.extend_from_slice(&chunk);
    }
    parse(&bytes)
}
pub async fn observe_environment() -> (Health, Vec<Decision>) {
    let url = std::env::var("SYSCRAFT_CROWDSEC_LAPI_URL").ok();
    let key = std::env::var("SYSCRAFT_CROWDSEC_BOUNCER_KEY")
        .ok()
        .map(zeroize::Zeroizing::new);
    match (url, key) {
        (None, None) => (Health::NotConfigured, vec![]),
        (Some(url), Some(key)) => {
            let Some(url) = endpoint(&url) else {
                return (Health::InvalidResponse, vec![]);
            };
            match decisions(url, &key).await {
                Ok(rows) => (Health::Reachable, rows),
                Err(error) => (error, vec![]),
            }
        }
        _ => (Health::InvalidResponse, vec![]),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn authenticates_reads_and_refuses_redirects_and_backend_errors() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        for (status, body, expected) in [
            ("200 OK", "[]", Ok(0)),
            (
                "401 Unauthorized",
                "sensitive backend error",
                Err(Health::Unauthorized),
            ),
            ("302 Found", "", Err(Health::Unavailable)),
            ("200 OK", "invalid", Err(Health::InvalidResponse)),
        ] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buffer = vec![0; 4096];
                let n = socket.read(&mut buffer).await.unwrap();
                let request = String::from_utf8_lossy(&buffer[..n]).to_lowercase();
                assert!(request.starts_with("get /v1/decisions http/1.1"));
                assert!(request.contains("x-api-key: fixture-reader-key"));
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nLocation: http://8.8.8.8/\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                socket.write_all(response.as_bytes()).await.unwrap();
            });
            let result = decisions(
                endpoint(&format!("http://{address}/")).unwrap(),
                "fixture-reader-key",
            )
            .await
            .map(|rows| rows.len());
            assert_eq!(result, expected);
            server.await.unwrap();
        }
    }
    #[test]
    fn restricts_lapi_to_explicit_private_literal_origins() {
        for input in [
            "http://127.0.0.1:8080/",
            "http://10.0.0.2:8080/",
            "https://[fd00::1]:8080/",
        ] {
            assert!(endpoint(input).is_some());
        }
        for input in [
            "http://example.com/",
            "http://169.254.169.254/",
            "http://8.8.8.8/",
            "http://127.0.0.1/v1/",
            "http://user:secret@127.0.0.1/",
            "http://[::ffff:8.8.8.8]/",
            "http://127.0.0.1/?url=x",
        ] {
            assert!(endpoint(input).is_none());
        }
    }
    #[test]
    fn parses_documented_decisions_and_empty_responses() {
        let rows=parse(br#"[{"id":1,"duration":"4h","origin":"crowdsec","scenario":"http-probing","scope":"Ip","type":"ban","value":"2001:db8::1"}]"#).unwrap();
        assert_eq!(rows.len(), 1);
        assert!(!rows[0].simulated);
        assert!(parse(b"null").unwrap().is_empty());
        assert!(parse(b"[]").unwrap().is_empty());
        assert!(parse(br#"[{"id":1}]"#).is_err());
        assert!(parse(b"secret backend error").is_err());
    }
}
