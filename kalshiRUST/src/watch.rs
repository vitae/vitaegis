/// Whether anyone has the HUD open. Supabase bills every Realtime message, so quotes are pushed several times a second
/// only while a visible HUD tab pings this topic, and rarely otherwise. With the topic unreachable the bot cannot tell
/// and pushes once a second.
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Arc;
use tokio::time::{interval, sleep, timeout, Duration};
use tokio_tungstenite::{connect_async, tungstenite::protocol::Message};

const TOPIC: &str = "realtime:kalshirust-watch";
/// Tabs ping every 10 s.
const WATCHED_MS: i64 = 25_000;
pub const PUSH_WATCHED_MS: i64 = 200;
pub const PUSH_UNKNOWN_MS: i64 = 1_000;
pub const PUSH_IDLE_MS: i64 = 5_000;

#[derive(Default)]
pub struct Viewers {
    joined: AtomicBool,
    seen_ms: AtomicI64,
}

impl Viewers {
    /// Milliseconds to leave between two pushed quotes.
    pub fn push_gap_ms(&self, now_ms: i64) -> i64 {
        if now_ms - self.seen_ms.load(Ordering::Relaxed) <= WATCHED_MS {
            PUSH_WATCHED_MS
        } else if self.joined.load(Ordering::Relaxed) {
            PUSH_IDLE_MS
        } else {
            PUSH_UNKNOWN_MS
        }
    }

    /// Notes one feed message.
    fn apply(&self, v: &Value, now_ms: i64) {
        match v["event"].as_str() {
            Some("phx_reply") if v["topic"] == TOPIC => self.joined.store(v["payload"]["status"] == "ok", Ordering::Relaxed),
            Some("broadcast") if v["payload"]["event"] == "watching" => self.seen_ms.store(now_ms, Ordering::Relaxed),
            Some("phx_close" | "phx_error") if v["topic"] == TOPIC => self.joined.store(false, Ordering::Relaxed),
            _ => {}
        }
    }
}

/// Listens on the watch topic for good, reconnecting after any failure.
pub async fn run(viewers: Arc<Viewers>, supabase_url: String, key: String) {
    let url = format!("{}/realtime/v1/websocket?apikey={}&vsn=1.0.0", supabase_url.replacen("http", "ws", 1), key);
    let mut wait = 5;
    loop {
        if let Ok(Ok((stream, _))) = timeout(Duration::from_secs(10), connect_async(&url)).await {
            let (mut write, mut read) = stream.split();
            let join = json!({ "topic": TOPIC, "event": "phx_join", "ref": "1", "payload": { "config": { "broadcast": { "ack": false, "self": false }, "presence": { "key": "" }, "private": false } } });
            let mut beat = interval(Duration::from_secs(25));
            beat.tick().await;
            if write.send(Message::Text(join.to_string())).await.is_ok() {
                loop {
                    tokio::select! {
                        msg = timeout(Duration::from_secs(60), read.next()) => match msg {
                            Ok(Some(Ok(Message::Text(txt)))) => {
                                if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                                    let was = viewers.joined.load(Ordering::Relaxed);
                                    viewers.apply(&v, chrono::Utc::now().timestamp_millis());
                                    match (was, viewers.joined.load(Ordering::Relaxed)) {
                                        (false, true) => { wait = 5; println!("[WATCH] listening for open HUD tabs"); }
                                        (true, false) => break,
                                        _ => {}
                                    }
                                }
                            }
                            Ok(Some(Ok(_))) => {}
                            _ => break,
                        },
                        _ = beat.tick() => {
                            if write.send(Message::Text(json!({ "topic": "phoenix", "event": "heartbeat", "payload": {}, "ref": "2" }).to_string())).await.is_err() {
                                break;
                            }
                        }
                    }
                }
            }
        }
        viewers.joined.store(false, Ordering::Relaxed);
        sleep(Duration::from_secs(wait)).await;
        wait = (wait * 2).min(300);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pushes_fast_only_while_a_tab_is_open() {
        let v = Viewers::default();
        let t = 1_797_894_000_000;
        assert_eq!(v.push_gap_ms(t), PUSH_UNKNOWN_MS, "not listening yet");
        v.apply(&json!({ "topic": TOPIC, "event": "phx_reply", "payload": { "status": "ok" } }), t);
        assert_eq!(v.push_gap_ms(t), PUSH_IDLE_MS);
        v.apply(&json!({ "topic": TOPIC, "event": "broadcast", "payload": { "event": "watching", "payload": {}, "type": "broadcast" } }), t);
        assert_eq!(v.push_gap_ms(t + 24_000), PUSH_WATCHED_MS);
        assert_eq!(v.push_gap_ms(t + 26_000), PUSH_IDLE_MS);
        v.apply(&json!({ "topic": TOPIC, "event": "phx_error", "payload": {} }), t);
        assert_eq!(v.push_gap_ms(t + 26_000), PUSH_UNKNOWN_MS);
    }
}
