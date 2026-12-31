//! Tiny HTTP/1.1 client for the two local services spear-api talks to:
//! the Docker Engine API (unix socket) and continuwuity (plain HTTP on localhost).

use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::{client::conn::http1, Method, Request};
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::{TcpStream, UnixStream};

pub type Error = Box<dyn std::error::Error + Send + Sync>;

pub struct Response {
    pub status: u16,
    pub body: Bytes,
}

impl Response {
    pub fn json(&self) -> serde_json::Value {
        serde_json::from_slice(&self.body).unwrap_or(serde_json::Value::Null)
    }

    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }
}

async fn send<S>(
    stream: S,
    method: Method,
    path: &str,
    headers: &[(&str, &str)],
    body: Option<Vec<u8>>,
) -> Result<Response, Error>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let (mut sender, conn) = http1::handshake(TokioIo::new(stream)).await?;
    tokio::spawn(async move {
        let _ = conn.await;
    });

    let mut req = Request::builder()
        .method(method)
        .uri(path)
        .header("host", "localhost");
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    if body.is_some() {
        req = req.header("content-type", "application/json");
    }
    let req = req.body(Full::new(Bytes::from(body.unwrap_or_default())))?;

    let res = sender.send_request(req).await?;
    let status = res.status().as_u16();
    let body = res.into_body().collect().await?.to_bytes();
    Ok(Response { status, body })
}

/// Request to the Docker Engine API over its unix socket.
pub async fn docker(
    sock: &str,
    method: Method,
    path: &str,
    body: Option<serde_json::Value>,
) -> Result<Response, Error> {
    let stream = UnixStream::connect(sock).await?;
    send(
        stream,
        method,
        path,
        &[],
        body.map(|b| b.to_string().into_bytes()),
    )
    .await
}

/// Request to a plain-HTTP service on host:port (continuwuity on localhost).
pub async fn local(
    addr: &str,
    method: Method,
    path: &str,
    headers: &[(&str, &str)],
) -> Result<Response, Error> {
    let stream = TcpStream::connect(addr).await?;
    send(stream, method, path, headers, None).await
}
