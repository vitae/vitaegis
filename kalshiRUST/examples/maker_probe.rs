//! Resting-order preflight for the maker loop (USE_MAKER_LOOP):
//!
//!   cargo run --release --example maker_probe
//!
//! Real money, up to $0.01. Rests ONE contract at 1 cent on the side trading above 50 cents (a price the book is nowhere
//! near, so it cannot fill and cannot cross), once per request shape, and cancels each at once. It prints every answer so
//! the shape Kalshi refuses with invalid_parameters shows up: the maker loop's old shape, then one change at a time.
//! Needs KALSHI_ENVIRONMENT, KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY_PATH like check_order. Do not run it on the VPS.
use base64::Engine as _;
use serde_json::{json, Value};
use std::{env, fs};

fn sign(pem_path: &str, msg: &str) -> Result<String, Box<dyn std::error::Error>> {
    let pem = fs::read_to_string(pem_path)?;
    let clean = pem.lines().filter(|l| !l.starts_with("-----")).collect::<String>();
    let der = base64::engine::general_purpose::STANDARD.decode(clean)?;
    let key = if pem.contains("BEGIN RSA PRIVATE KEY") { ring::signature::RsaKeyPair::from_der(&der) } else { ring::signature::RsaKeyPair::from_pkcs8(&der) }.map_err(|e| format!("{:?}", e))?;
    let mut sig = vec![0; key.public().modulus_len()];
    key.sign(&ring::signature::RSA_PSS_SHA256, &ring::rand::SystemRandom::new(), msg.as_bytes(), &mut sig).map_err(|e| format!("{:?}", e))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(&sig))
}

struct Api {
    client: reqwest::Client,
    base: String,
    key_id: String,
    pem: String,
}

impl Api {
    async fn call(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<(u16, Value), Box<dyn std::error::Error>> {
        let ts = chrono::Utc::now().timestamp_millis().to_string();
        let signed_path = path.split('?').next().unwrap_or(path);
        let sig = sign(&self.pem, &format!("{}{}/trade-api/v2{}", ts, method.as_str(), signed_path))?;
        let mut req = self.client.request(method, format!("{}{}", self.base, path)).header("KALSHI-ACCESS-KEY", &self.key_id).header("KALSHI-ACCESS-SIGNATURE", sig).header("KALSHI-ACCESS-TIMESTAMP", ts);
        if let Some(b) = body {
            req = req.json(&b);
        }
        let resp = req.send().await?;
        let status = resp.status().as_u16();
        let v: Value = resp.json().await.unwrap_or(json!({}));
        Ok((status, v))
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    dotenvy::dotenv().ok();
    let env_type = env::var("KALSHI_ENVIRONMENT").unwrap_or_else(|_| "demo".into());
    let api = Api {
        client: reqwest::Client::builder().timeout(std::time::Duration::from_secs(20)).build()?,
        base: if env_type == "production" { "https://api.elections.kalshi.com/trade-api/v2".into() } else { "https://demo-api.kalshi.co/trade-api/v2".into() },
        key_id: env::var("KALSHI_API_KEY_ID")?,
        pem: env::var("KALSHI_PRIVATE_KEY_PATH")?,
    };
    let (s, v) = api.call(reqwest::Method::GET, "/markets?series_ticker=KXBTC15M&status=open&limit=1", None).await?;
    let m = v["markets"].get(0).ok_or(format!("no open market ({} {})", s, v))?.clone();
    let ticker = m["ticker"].as_str().unwrap_or("").to_string();
    let close_ts = m["close_time"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|d| d.timestamp()).unwrap_or(chrono::Utc::now().timestamp() + 300);
    let yes_ask: f64 = m["yes_ask_dollars"].as_str().and_then(|x| x.parse().ok()).unwrap_or(0.5);
    let (side, price) = if yes_ask >= 0.5 { ("bid", "0.0100") } else { ("ask", "0.9900") };
    println!("market {} closes {} | testing a 1c resting order ({} at {}) in each shape", ticker, close_ts, side, price);

    // Every order gets its own client_order_id: a reused one is refused even after a cancel.
    let long_id = |n: u32| format!("learn-{}-{}{}", ticker, uuid_like(), n);
    let short_id = |n: u32| format!("learn-{}-{}{}", ticker, chrono::Utc::now().timestamp_millis(), n);
    // (label, client_order_id, expiration_time)
    let shapes: Vec<(&str, String, Option<i64>)> = vec![
        ("A: loop's old shape (long id, expires at the close)", long_id(0), Some(close_ts)),
        ("B: short id, expires at the close", short_id(1), Some(close_ts)),
        ("C: long id, expires 20 s before the close", long_id(2), Some(close_ts - 20)),
        ("D: long id, no expiration_time", long_id(3), None),
        ("E: short id, expires 20 s before the close", short_id(4), Some(close_ts - 20)),
    ];
    for (label, id, exp) in shapes.iter() {
        let mut body = json!({
            "ticker": ticker, "client_order_id": id, "side": side, "count": "1.00", "price": price,
            "time_in_force": "good_till_canceled", "post_only": true, "self_trade_prevention_type": "taker_at_cross",
        });
        if let Some(e) = exp {
            body["expiration_time"] = json!(e);
        }
        let (s, v) = api.call(reqwest::Method::POST, "/portfolio/events/orders", Some(body)).await?;
        println!("{} (id {} chars) -> {} {}", label, id.len(), s, v);
        if let Some(order_id) = v["order_id"].as_str().filter(|_| s == 200 || s == 201) {
            let (cs, cv) = api.call(reqwest::Method::DELETE, &format!("/portfolio/events/orders/{}?market_ticker={}", order_id, ticker), None).await?;
            println!("    cancelled {} -> {} {}", order_id, cs, cv);
        }
    }
    Ok(())
}

fn uuid_like() -> String {
    use ring::rand::SecureRandom;
    let mut b = [0u8; 16];
    ring::rand::SystemRandom::new().fill(&mut b).expect("system random");
    b.iter().map(|x| format!("{:02x}", x)).collect()
}
