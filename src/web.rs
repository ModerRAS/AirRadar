//! Embedded single-page web UI: the weekly broadcast timetable and its assets.
//!
//! Everything is compiled into the binary with `include_str!` / `include_bytes!`,
//! so deploying the existing container is enough — no Node build step and no
//! static volume.

use axum::http::{header, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;

const INDEX_HTML: &str = include_str!("../web/index.html");
const APP_CSS: &str = include_str!("../web/app.css");
const APP_JS: &str = include_str!("../web/app.js");
const FAVICON_SVG: &str = include_str!("../web/favicon.svg");
const FONT_ORBITRON: &[u8] = include_bytes!("../web/fonts/orbitron-latin.woff2");
const FONT_SHARE_TECH: &[u8] = include_bytes!("../web/fonts/share-tech-mono-latin.woff2");

/// The page only loads its own CSS/JS/fonts and talks to this origin; posters may
/// come from Bangumi over HTTPS. No inline scripts or styles are needed.
const CONTENT_SECURITY_POLICY: &str = concat!(
    "default-src 'self'; ",
    "img-src 'self' data: https:; ",
    "style-src 'self'; ",
    "script-src 'self'; ",
    "connect-src 'self'; ",
    "font-src 'self'; ",
    "base-uri 'none'; ",
    "form-action 'none'; ",
    "frame-ancestors 'none'"
);

fn apply_common_headers(headers: &mut axum::http::HeaderMap, content_type: &'static str) {
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    headers.insert(
        HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
}

fn asset(body: &'static str, content_type: &'static str, html: bool) -> Response {
    let mut response = (StatusCode::OK, body).into_response();
    let headers = response.headers_mut();
    apply_common_headers(headers, content_type);
    if html {
        headers.insert(
            HeaderName::from_static("content-security-policy"),
            HeaderValue::from_static(CONTENT_SECURITY_POLICY),
        );
        headers.insert(
            HeaderName::from_static("x-frame-options"),
            HeaderValue::from_static("DENY"),
        );
    }
    response
}

fn binary_asset(body: &'static [u8], content_type: &'static str) -> Response {
    let mut response = (StatusCode::OK, body).into_response();
    apply_common_headers(response.headers_mut(), content_type);
    response
}

async fn index() -> Response {
    asset(INDEX_HTML, "text/html; charset=utf-8", true)
}

async fn app_css() -> Response {
    asset(APP_CSS, "text/css; charset=utf-8", false)
}

async fn app_js() -> Response {
    asset(APP_JS, "text/javascript; charset=utf-8", false)
}

async fn favicon() -> Response {
    asset(FAVICON_SVG, "image/svg+xml", false)
}

async fn font_orbitron() -> Response {
    binary_asset(FONT_ORBITRON, "font/woff2")
}

async fn font_share_tech() -> Response {
    binary_asset(FONT_SHARE_TECH, "font/woff2")
}

/// Routes for the human-facing web page. Merged before the API's JSON fallback.
pub fn router() -> Router {
    Router::new()
        .route("/", get(index))
        .route("/assets/app.css", get(app_css))
        .route("/assets/app.js", get(app_js))
        .route("/assets/fonts/orbitron-latin.woff2", get(font_orbitron))
        .route(
            "/assets/fonts/share-tech-mono-latin.woff2",
            get(font_share_tech),
        )
        .route("/favicon.svg", get(favicon))
}
