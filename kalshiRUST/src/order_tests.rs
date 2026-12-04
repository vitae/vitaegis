use super::*;
use std::sync::atomic::AtomicUsize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// A throwaway RSA key made for these tests, PKCS#8 DER in base64. It signs nothing real.
const THROWAWAY_TEST_KEY: &str = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCxwHBzIZ7A9+OvpSJBZujJnlJXCiH3/xYL5y96vfJ4CtHRBIVJsPhalVxnhOV9NXOx9LGlgeywve51oWSr3viktUUpg/wPwzS2GyGFC2vk8rEQ9sDB7jLR6aRGUbp23OT+DYqU+jZTldrIB9KrUNT9UWyyWswA5uALD6iVpyYgtgYj/nJbOb+gKQ7Nn+p6QSGImewXncJi2VwCX24FOTBPCETBcLDYkVBPTP9DCrWZWbPq1URZ9Oj3JV9qt6Au6mhZFsRuwF0t6G0AvsVs2xDyJYd/aFgx7rrIAq6uKqyiePL37ekBiee4aY52h52aTD0Fv0lghxvcD5QhotX9LzutAgMBAAECggEAAuFGx4xeQMTZ1uhCl+BibRV1D5OqmiGAFBhkxxgWeny9MNk7wJ/1RWB0pnlU6Sevzj/g9F9lYpxQZaFqp5pwzGUvr7z2w7M3VcXQQyvWQNe9NM41FtKBcJaL+RcZzpNRj+hpXA5GyY/P9oKiVopasEtv5Hh/CpR/2xk5Zpbv+CkvIossyzk9AsU5EvltpzdMO0ecc8No6zYDb0kY4HqK22oW15VpdwxnMlNmr+YHdaOqXjwgbmPzq7DOkPJaa/XFFhvUrV3X++VEkYojLdlqygIe8nf7uO7BgBnIpOzhw4rgvcJXg6/yE+fTLtrWf23SXBx1IfTRPzoyBevftQeowQKBgQDWY+X3V9JnmvewZlkukaeFxR+7SVRL3/735dRcjTJU8EdGpjmpTypRPBVf8u6GRaxf3w84YutxSuhb3V+p7iRtdiWpTJZnvA/xF0cVamH6rp+d+gJhszmKckLdvX7FeBeYntFkYLreY040hBvsY10oOkZY8OMzG7dkymX945kubQKBgQDUQCKrZm9mYxa3vU7meWK2kOYO3d7Vb04aRCunhzwd6LGSys+XNgR28w59TrU2xaVMWuyd9tL3ecisxXn2igSjzGJDrFOnqPhaQRPlfIA88LgCVOVeSrXOw8k1MdTawXLMsxb6uwAnlrsD2+wMFsGEputQK0eSSUK0LTRgA0T6QQKBgDmd/Xbc7loTxs9sojkmwfvsf1upGHOPzok3BjydYdJ8BNvS3ppHAVt1p1TzB/GkFfBqFUAVLatz80CFHSmhK78TSonWYHGelDY6CEuUHKLvfUxKnYs+TI+Np7TKMaDGZqkIvcOZT39m9uScQJjmF2oxRyiuDJF2uHHpB0IVgdx9AoGARVEIwYc7nGmB8tGtYdGErnDV4UcOThACpstaomSk+nOTAoifkReAD8TDF6NLxS55FF2hZtlD/rRUGDCJ6z0Z1NCbytQNofSp3vff4pNtYfmPbpuBKPEnPPZt0KSMikChGD7oo0vM+iDcxJ7fEPehjYvhz5XC0wB/+03EDBMlRMECgYEAupC0VHrV21Lue7t9bEG2WaqBdIB8v9jdbCUUCVam8YGYmgbQpL9v00M8aj/3Ln29QayGuO1MuaVYT+eHft4sJ2wUe1fbkQjcqvOPA0s1HX0SQL8qU4l8yoydkBVXy89ybccsqa0ybwslXTmh4DyHXoNX8woq8IZrmJvzRbv6qPc=";

const FIXTURE: &str = include_str!("../tests/fixtures/order_request.json");

#[derive(Clone)]
pub(super) enum Answer {
    Json(u16, &'static str),
    Never,
}

#[derive(Clone, Debug)]
pub(super) struct Captured {
    pub(super) method: String,
    pub(super) path: String,
    headers: Vec<(String, String)>,
    pub(super) body: Vec<u8>,
}

impl Captured {
    fn header(&self, name: &str) -> &str {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str()).unwrap_or_else(|| panic!("no {} header", name))
    }
}

pub(super) type Requests = Arc<std::sync::Mutex<Vec<Captured>>>;

/// A local orders endpoint: records every request and gives each the same answer.
pub(super) async fn mock_exchange(answer: Answer) -> (&'static str, Requests) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base: &'static str = Box::leak(format!("http://{}/trade-api/v2", listener.local_addr().unwrap()).into_boxed_str());
    let requests: Requests = Arc::default();
    let seen = requests.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else { return };
            let (seen, answer) = (seen.clone(), answer.clone());
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut chunk = [0u8; 4096];
                let (head_end, length) = loop {
                    let n = sock.read(&mut chunk).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                    if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        let head = String::from_utf8_lossy(&buf[..i]).to_string();
                        let length = head.lines().filter_map(|l| l.split_once(':')).find(|(k, _)| k.eq_ignore_ascii_case("content-length")).and_then(|(_, v)| v.trim().parse::<usize>().ok()).unwrap_or(0);
                        break (i + 4, length);
                    }
                };
                while buf.len() < head_end + length {
                    let n = sock.read(&mut chunk).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                }
                let head = String::from_utf8_lossy(&buf[..head_end - 4]).to_string();
                let mut lines = head.lines();
                let mut first = lines.next().unwrap_or("").split(' ');
                let method = first.next().unwrap_or("").to_string();
                let path = first.next().unwrap_or("").to_string();
                let headers = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string())).collect();
                seen.lock().unwrap().push(Captured { method, path, headers, body: buf[head_end..head_end + length].to_vec() });
                match answer {
                    Answer::Json(status, body) => {
                        let reply = format!("HTTP/1.1 {} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}", status, body.len(), body);
                        let _ = sock.write_all(reply.as_bytes()).await;
                        let _ = sock.shutdown().await;
                    }
                    Answer::Never => {
                        // The request is in hand: from here the clock is virtual, so the client's
                        // timeout is measured without a real wait.
                        tokio::time::pause();
                        std::future::pending::<()>().await;
                    }
                }
            });
        }
    });
    (base, requests)
}

fn fixture() -> serde_json::Value {
    serde_json::from_str(FIXTURE).unwrap()
}

fn fixed_clock() -> chrono::DateTime<chrono::Utc> {
    chrono::DateTime::from_timestamp_millis(fixture()["clock_ms"].as_i64().unwrap()).unwrap()
}

pub(super) fn scratch_file(name: &str) -> String {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    std::env::temp_dir().join(format!("kalshirust-order-test-{}-{}-{}", std::process::id(), n, name)).to_string_lossy().to_string()
}

fn test_ctx(rest_base: &'static str, live: bool) -> Arc<Ctx> {
    let pem_path = scratch_file("throwaway-key.txt");
    fs::write(&pem_path, format!("-----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY-----\n", THROWAWAY_TEST_KEY)).unwrap();
    Arc::new(Ctx {
        client: http_client().unwrap(),
        rest_base,
        ws_host: "127.0.0.1",
        live: AtomicBool::new(live),
        api_key_id: fixture()["api_key_id"].as_str().unwrap().to_string(),
        pem_path,
        supa: None,
        vol: vol::shared(),
        mode: Arc::new(std::sync::Mutex::new("NORMAL".to_string())),
        book: Arc::new(Mutex::new(TradeBook::load(&scratch_file("trades.jsonl"), usize::MAX, 0))),
        momentum_weight: 0.3,
        model_weight: 0.15,
        brti: settle::shared(),
        settle_noise_dollars: 4.0,
        analytics_veto: true,
        bankroll_dollars: std::sync::Mutex::new(100.0),
        daily_loss_limit: 10.0,
        total_loss_limit: 30.0,
        stake_fraction: 0.15,
        balance: std::sync::Mutex::new(100.0),
        strikes: std::sync::Mutex::new(Strikes::default()),
        clock: fixed_clock,
        exchange: Box::new(Kalshi),
        shadow: Shadow::off(),
        waiting: AtomicBool::new(false),
        last_deposit_check: AtomicI64::new(0),
        actors: std::sync::Mutex::new(None),
        trace: Default::default(),
    })
}

const STRIKE: f64 = 91_250.0;
const SPOT: f64 = 91_300.0;
const CLOSE_TS: i64 = 1_796_400_900;
const NOTE: &str = "sharp-rise slot | test";

/// One order attempt through `enter`, as the sharp-rise slot makes it: the fixture's ask and stake.
async fn attempt(ctx: &Arc<Ctx>, side: Side) -> bool {
    let fx = fixture();
    let price = fx["ask"].as_f64().unwrap();
    let p_yes = match side {
        Side::Yes => 0.55,
        Side::No => 0.45,
    };
    let edge = models::Edge { side, price, cents: 3.25, p_yes };
    enter(ctx, fx["ticker"].as_str().unwrap(), STRIKE, CLOSE_TS, SPOT, p_yes, p_yes, 0.27, edge, fx["stake_dollars"].as_f64().unwrap(), "BTC 15 min (sharp rise)", fx["tag"].as_str().unwrap(), NOTE).await
}

fn verify_signature(signed: &str, signature_b64: &str) -> bool {
    let der = base64::engine::general_purpose::STANDARD.decode(THROWAWAY_TEST_KEY).unwrap();
    let pair = ring::signature::RsaKeyPair::from_pkcs8(&der).unwrap();
    let public = ring::signature::UnparsedPublicKey::new(&ring::signature::RSA_PSS_2048_8192_SHA256, pair.public().as_ref().to_vec());
    let Ok(sig) = base64::engine::general_purpose::STANDARD.decode(signature_b64) else { return false };
    public.verify(signed.as_bytes(), &sig).is_ok()
}

fn assert_golden_request(got: &Captured, side_key: &str) {
    let fx = fixture();
    assert_eq!(got.method, fx["method"].as_str().unwrap());
    assert_eq!(got.path, fx["path"].as_str().unwrap());
    let mut names: Vec<&str> = got.headers.iter().map(|(k, _)| k.as_str()).collect();
    names.sort();
    let want: Vec<&str> = fx["header_names"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
    assert_eq!(names, want, "header names");
    for (name, value) in fx["headers"].as_object().unwrap() {
        assert_eq!(got.header(name), value.as_str().unwrap(), "{}", name);
    }
    let body: serde_json::Value = serde_json::from_slice(&got.body).unwrap();
    assert_eq!(body.as_object().unwrap().len(), 7, "body keys: {}", body);
    assert_eq!(body, fx[side_key], "{} order body", side_key);
    let signed = fx["signed_string"].as_str().unwrap();
    assert_eq!(signed, format!("{}{}{}", got.header("kalshi-access-timestamp"), got.method, got.path));
    assert!(verify_signature(signed, got.header("kalshi-access-signature")), "signature does not verify");
    assert!(!verify_signature(&format!("{}x", signed), got.header("kalshi-access-signature")), "signature verifies for another string");
}

async fn book_rows(ctx: &Arc<Ctx>) -> Vec<Trade> {
    ctx.book.lock().await.trades.clone()
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-9
}

#[tokio::test]
async fn the_order_request_equals_the_pre_mission_request_for_yes_and_no() {
    for (side, key) in [(Side::Yes, "yes"), (Side::No, "no")] {
        let (base, requests) = mock_exchange(Answer::Json(201, r#"{"order_id":"ord-1","fill_count":"9.00","average_fill_price":"0.5000"}"#)).await;
        let ctx = test_ctx(base, true);
        assert!(attempt(&ctx, side).await);
        let got = requests.lock().unwrap().clone();
        assert_eq!(got.len(), 1, "one POST per attempt");
        assert_golden_request(&got[0], key);
    }
}

#[tokio::test]
async fn a_full_fill_records_the_trade_at_the_fill_price_and_the_fee_paid() {
    let (base, requests) = mock_exchange(Answer::Json(201, r#"{"order_id":"ord-full","fill_count":"9.00","average_fill_price":"0.5100","average_fee_paid":"0.0200"}"#)).await;
    let ctx = test_ctx(base, true);
    assert!(attempt(&ctx, Side::Yes).await);
    assert_eq!(requests.lock().unwrap().len(), 1);
    let rows = book_rows(&ctx).await;
    assert_eq!(rows.len(), 1);
    let t = &rows[0];
    assert_eq!((t.mode.as_str(), t.source.as_str(), t.side.as_str(), t.count), ("LIVE-NORMAL", "bot", "yes", 9));
    assert_eq!(t.ticker, fixture()["ticker"].as_str().unwrap());
    assert_eq!(t.title, "BTC 15 min (sharp rise)");
    assert!(close(t.price, 0.51) && close(t.cost, 4.59) && close(t.fee, 0.18), "{:?}", t);
    assert!(close(t.model_prob, 0.55) && close(t.gbm_prob, 0.55) && close(t.momentum, 0.27) && close(t.edge_cents, 3.25));
    assert!(close(t.spot, SPOT) && close(t.strike, STRIKE));
    assert_eq!((t.placed_ts, t.close_ts), (1_796_400_000, CLOSE_TS));
    assert_eq!(t.client_order_id, fixture()["yes"]["client_order_id"].as_str().unwrap());
    assert_eq!(t.order_id.as_deref(), Some("ord-full"));
    assert_eq!((t.result.clone(), t.pnl, t.note.as_str()), (None, None, NOTE));
}

#[tokio::test]
async fn a_no_order_fill_is_recorded_at_the_cost_of_the_no_side() {
    let (base, _) = mock_exchange(Answer::Json(201, r#"{"order_id":"ord-no","fill_count":"9.00","average_fill_price":"0.4900","average_fee_paid":"0.0200"}"#)).await;
    let ctx = test_ctx(base, true);
    assert!(attempt(&ctx, Side::No).await);
    let rows = book_rows(&ctx).await;
    assert_eq!(rows.len(), 1);
    assert_eq!((rows[0].side.as_str(), rows[0].count), ("no", 9));
    assert!(close(rows[0].price, 0.51) && close(rows[0].cost, 4.59) && close(rows[0].fee, 0.18), "{:?}", rows[0]);
}

#[tokio::test]
async fn a_partial_fill_records_what_was_bought_with_the_formula_fee() {
    let (base, requests) = mock_exchange(Answer::Json(201, r#"{"order_id":"ord-part","fill_count":"3.00","average_fill_price":"0.5200"}"#)).await;
    let ctx = test_ctx(base, true);
    assert!(attempt(&ctx, Side::Yes).await);
    assert_eq!(requests.lock().unwrap().len(), 1);
    let rows = book_rows(&ctx).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].count, 3);
    assert!(close(rows[0].price, 0.52) && close(rows[0].cost, 1.56) && close(rows[0].fee, 0.052416), "{:?}", rows[0]);
    assert_eq!(rows[0].order_id.as_deref(), Some("ord-part"));
}

#[tokio::test]
async fn a_fill_of_less_than_one_contract_is_recorded_as_one() {
    let (base, _) = mock_exchange(Answer::Json(201, r#"{"order_id":"ord-frac","fill_count":"0.40","average_fill_price":"0.5200","average_fee_paid":"0.0200"}"#)).await;
    let ctx = test_ctx(base, true);
    assert!(attempt(&ctx, Side::Yes).await);
    let rows = book_rows(&ctx).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].count, 1);
    assert!(close(rows[0].price, 0.52) && close(rows[0].cost, 0.52) && close(rows[0].fee, 0.008), "{:?}", rows[0]);
}

#[tokio::test]
async fn no_fill_records_no_trade() {
    let (base, requests) = mock_exchange(Answer::Json(201, r#"{"order_id":"ord-none","fill_count":"0.00"}"#)).await;
    let ctx = test_ctx(base, true);
    assert!(!attempt(&ctx, Side::Yes).await);
    assert_eq!(requests.lock().unwrap().len(), 1, "never retried");
    assert!(book_rows(&ctx).await.is_empty());
}

#[tokio::test]
async fn an_error_status_records_no_trade_and_is_not_retried() {
    for status in [400, 409, 429, 500, 503] {
        let (base, requests) = mock_exchange(Answer::Json(status, r#"{"error":{"code":"insufficient_balance","message":"x"},"order_id":"ord-err","fill_count":"9.00"}"#)).await;
        let ctx = test_ctx(base, true);
        assert!(!attempt(&ctx, Side::Yes).await, "{}", status);
        assert_eq!(requests.lock().unwrap().len(), 1, "{} was retried", status);
        assert!(book_rows(&ctx).await.is_empty(), "{}", status);
    }
}

#[tokio::test]
async fn a_success_answer_with_no_fill_count_records_no_trade() {
    let (base, requests) = mock_exchange(Answer::Json(201, r#"{"order_id":"ord-blank","average_fill_price":"0.5100"}"#)).await;
    let ctx = test_ctx(base, true);
    assert!(!attempt(&ctx, Side::Yes).await);
    assert_eq!(requests.lock().unwrap().len(), 1);
    assert!(book_rows(&ctx).await.is_empty());
}

#[tokio::test]
async fn an_unanswered_order_gives_up_after_20_seconds_with_no_trade_and_no_retry() {
    let (base, requests) = mock_exchange(Answer::Never).await;
    let ctx = test_ctx(base, true);
    let wall = std::time::Instant::now();
    let started = tokio::time::Instant::now();
    assert!(!attempt(&ctx, Side::Yes).await);
    let waited = started.elapsed().as_secs_f64();
    let want = fixture()["timeout_secs"].as_f64().unwrap();
    assert!(waited >= want - 0.5 && waited <= want + 0.5, "gave up after {:.2} s, expected {} s", waited, want);
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(requests.lock().unwrap().len(), 1, "never retried");
    assert!(book_rows(&ctx).await.is_empty());
    assert!(wall.elapsed().as_secs() < 5, "the test waited on the real clock");
}

#[tokio::test]
async fn a_paper_trade_sends_nothing() {
    let (base, requests) = mock_exchange(Answer::Json(201, r#"{"order_id":"x","fill_count":"9.00"}"#)).await;
    let ctx = test_ctx(base, false);
    assert!(attempt(&ctx, Side::Yes).await);
    tokio::task::yield_now().await;
    assert!(requests.lock().unwrap().is_empty());
    let rows = book_rows(&ctx).await;
    assert_eq!((rows.len(), rows[0].mode.as_str(), rows[0].count, rows[0].order_id.clone()), (1, "PAPER-NORMAL", 10, None));
    assert!(close(rows[0].price, 0.50));
}
