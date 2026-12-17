use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::{Client, Method};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::OnceLock;
use std::time::Duration;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequestSpec {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: String,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
}

fn default_timeout_ms() -> u64 {
    60_000
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponseSpec {
    pub status_code: u16,
    pub headers: HashMap<String, String>,
    pub body: String,
}

static DEFAULT_HTTP_CLIENT: OnceLock<Client> = OnceLock::new();

fn default_client() -> Result<&'static Client, String> {
    if let Some(c) = DEFAULT_HTTP_CLIENT.get() {
        return Ok(c);
    }
    let client = Client::builder()
        .user_agent("Liate-Cpp/0.6.0")
        .build()
        .map_err(|e| format!("Failed building HTTP client: {e}"))?;
    Ok(DEFAULT_HTTP_CLIENT.get_or_init(|| client))
}

fn parse_host_and_port(url: &str) -> Option<(String, u16)> {
    let (default_port, rest) = if let Some(r) = url.strip_prefix("https://") {
        (443u16, r)
    } else if let Some(r) = url.strip_prefix("http://") {
        (80u16, r)
    } else {
        return None;
    };
    let authority = rest.split(['/', '?', '#']).next()?;
    let host_port = authority.rsplit('@').next()?;
    if host_port.starts_with('[') {
        return None;
    }
    if let Some((h, p_str)) = host_port.rsplit_once(':') {
        let port = p_str.parse::<u16>().unwrap_or(default_port);
        Some((h.to_string(), port))
    } else {
        Some((host_port.to_string(), default_port))
    }
}

fn skip_dns_name(packet: &[u8], mut pos: usize) -> Option<usize> {
    while pos < packet.len() {
        let len = packet[pos];
        if len & 0xC0 == 0xC0 {
            return Some(pos + 2);
        }
        pos += 1;
        if len == 0 {
            return Some(pos);
        }
        pos += len as usize;
    }
    None
}

/// Cross-platform RFC 1035 A-record query directly to 8.8.8.8:53 when local OS DNS fails.
pub fn resolve_ipv4_via_8888(host: &str) -> Option<Ipv4Addr> {
    if host.is_empty() || host.parse::<IpAddr>().is_ok() {
        return host.parse::<Ipv4Addr>().ok();
    }

    let mut query = Vec::with_capacity(64);
    query.extend_from_slice(&[0x4C, 0x54, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    for label in host.trim_end_matches('.').split('.') {
        if label.is_empty() || label.len() > 63 {
            return None;
        }
        query.push(label.len() as u8);
        query.extend_from_slice(label.as_bytes());
    }
    query.push(0);
    query.extend_from_slice(&[0x00, 0x01, 0x00, 0x01]); // QTYPE=A, QCLASS=IN

    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    sock.connect("8.8.8.8:53").ok()?;
    sock.send(&query).ok()?;

    let mut resp = [0u8; 1024];
    let n = sock.recv(&mut resp).ok()?;
    if n < 12 || resp[0] != 0x4C || resp[1] != 0x54 {
        return None;
    }
    let qdcount = u16::from_be_bytes([resp[4], resp[5]]) as usize;
    let ancount = u16::from_be_bytes([resp[6], resp[7]]) as usize;

    let mut pos = 12;
    for _ in 0..qdcount {
        pos = skip_dns_name(&resp[..n], pos)?;
        pos += 4;
    }
    for _ in 0..ancount {
        pos = skip_dns_name(&resp[..n], pos)?;
        if pos + 10 > n {
            return None;
        }
        let rtype = u16::from_be_bytes([resp[pos], resp[pos + 1]]);
        let rdlength = u16::from_be_bytes([resp[pos + 8], resp[pos + 9]]) as usize;
        pos += 10;
        if pos + rdlength > n {
            return None;
        }
        if rtype == 1 && rdlength == 4 {
            return Some(Ipv4Addr::new(resp[pos], resp[pos + 1], resp[pos + 2], resp[pos + 3]));
        }
        pos += rdlength;
    }
    None
}

async fn send_once(client: &Client, req: &HttpRequestSpec, headers: &HeaderMap) -> Result<reqwest::Response, reqwest::Error> {
    let method = Method::from_bytes(req.method.as_bytes()).unwrap_or(Method::POST);
    let timeout = Duration::from_millis(req.timeout_ms.max(1000));
    let mut builder = client
        .request(method, &req.url)
        .headers(headers.clone())
        .timeout(timeout);
    if !req.body.is_empty() {
        builder = builder.body(req.body.clone());
    }
    builder.send().await
}

pub fn execute_http(
    spec: HttpRequestSpec,
    mut on_chunk: Option<&mut dyn FnMut(&[u8])>,
) -> Result<HttpResponseSpec, String> {
    let rt = crate::runtime()?;
    let client = default_client()?;

    let mut header_map = HeaderMap::new();
    for (k, v) in &spec.headers {
        let name = HeaderName::from_bytes(k.as_bytes())
            .map_err(|e| format!("Invalid HTTP header name '{k}': {e}"))?;
        let val = HeaderValue::from_str(v)
            .map_err(|e| format!("Invalid HTTP header value for '{k}': {e}"))?;
        header_map.insert(name, val);
    }

    rt.block_on(async move {
        let mut resp = match send_once(client, &spec, &header_map).await {
            Ok(r) => r,
            Err(first_err) => {
                if first_err.is_connect() {
                    if let Some((host, port)) = parse_host_and_port(&spec.url) {
                        if let Some(ip) = resolve_ipv4_via_8888(&host) {
                            let resolved_client = Client::builder()
                                .user_agent("Liate-Cpp/0.6.0")
                                .resolve(&host, SocketAddr::new(IpAddr::V4(ip), port))
                                .build()
                                .map_err(|e| format!("Failed building resolved HTTP client: {e}"))?;
                            send_once(&resolved_client, &spec, &header_map)
                                .await
                                .map_err(|e| format!("HTTPS request failed after 8.8.8.8 DNS resolution: {e}"))?
                        } else {
                            return Err(format!("HTTP connect/DNS failed: {first_err}"));
                        }
                    } else {
                        return Err(format!("HTTP request failed: {first_err}"));
                    }
                } else {
                    return Err(format!("HTTP request failed: {first_err}"));
                }
            }
        };

        let status_code = resp.status().as_u16();
        let mut resp_headers = HashMap::new();
        for (k, v) in resp.headers() {
            if let Ok(val) = v.to_str() {
                resp_headers.insert(k.as_str().to_ascii_lowercase(), val.to_string());
            }
        }

        let mut body_buf = Vec::new();
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| format!("Failed reading HTTP response chunk: {e}"))?
        {
            if let Some(ref mut cb) = on_chunk {
                cb(&chunk);
            } else {
                body_buf.extend_from_slice(&chunk);
            }
        }

        Ok(HttpResponseSpec {
            status_code,
            headers: resp_headers,
            body: String::from_utf8_lossy(&body_buf).into_owned(),
        })
    })
}
