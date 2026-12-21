//! Asynchronous replay/calibration log. `record` never blocks: lines go through a bounded channel to one writer
//! thread; if the disk falls behind the line is dropped and counted. Files rotate daily (UTC) and old ones are pruned.

use serde_json::{json, Value};
use std::io::Write;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::OnceLock;

pub const QUEUE: usize = 8_192;

pub struct Replay {
    tx: SyncSender<(i64, String)>,
    dropped: AtomicU64,
}

pub fn file_name(ts_ms: i64) -> String {
    let d = chrono::DateTime::from_timestamp_millis(ts_ms).map(|t| t.format("%Y-%m-%d").to_string()).unwrap_or_else(|| "unknown".into());
    format!("replay-{}.jsonl", d)
}

impl Replay {
    pub fn start(dir: &str, keep_days: u32, queue: usize) -> Self {
        let (tx, rx) = sync_channel::<(i64, String)>(queue);
        let dir = dir.to_string();
        std::thread::spawn(move || {
            let _ = std::fs::create_dir_all(&dir);
            let mut open: Option<(String, std::fs::File)> = None;
            while let Ok((ts, line)) = rx.recv() {
                let name = file_name(ts);
                if open.as_ref().map_or(true, |(n, _)| *n != name) {
                    prune(&dir, keep_days, ts);
                    open = std::fs::OpenOptions::new().create(true).append(true).open(format!("{}/{}", dir, name)).ok().map(|f| (name, f));
                }
                if let Some((_, f)) = open.as_mut() {
                    let _ = writeln!(f, "{}", line);
                }
            }
        });
        Self { tx, dropped: AtomicU64::new(0) }
    }

    /// Queues a record; returns false (and counts a drop) when the writer is behind.
    pub fn record(&self, kind: &str, ts_ms: i64, mut body: Value) -> bool {
        if let Some(m) = body.as_object_mut() {
            m.insert("kind".into(), json!(kind));
            m.insert("ts_ms".into(), json!(ts_ms));
            m.insert("ts".into(), json!(ts_ms / 1000));
        }
        match self.tx.try_send((ts_ms, body.to_string())) {
            Ok(()) => true,
            Err(TrySendError::Full(_)) | Err(TrySendError::Disconnected(_)) => {
                self.dropped.fetch_add(1, Relaxed);
                false
            }
        }
    }

    pub fn dropped(&self) -> u64 {
        self.dropped.load(Relaxed)
    }
}

fn prune(dir: &str, keep_days: u32, now_ms: i64) {
    let cutoff = file_name(now_ms - keep_days as i64 * 86_400_000);
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            if n.starts_with("replay-") && n.ends_with(".jsonl") && n < cutoff {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
}

static GLOBAL: OnceLock<Option<Replay>> = OnceLock::new();

/// The process-wide logger, started on first use; REPLAY_ENABLED=false turns it off. REPLAY_DIR (default
/// `replay_log`), REPLAY_KEEP_DAYS (default 14).
pub fn global() -> Option<&'static Replay> {
    GLOBAL
        .get_or_init(|| {
            if std::env::var("REPLAY_ENABLED").map_or(false, |v| v == "false" || v == "0") {
                return None;
            }
            let dir = std::env::var("REPLAY_DIR").unwrap_or_else(|_| "replay_log".into());
            let keep = std::env::var("REPLAY_KEEP_DAYS").ok().and_then(|v| v.parse().ok()).unwrap_or(14);
            Some(Replay::start(&dir, keep, QUEUE))
        })
        .as_ref()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_rotate_by_utc_day() {
        assert_eq!(file_name(1_798_000_000_000), "replay-2026-12-23.jsonl");
        assert_ne!(file_name(1_798_000_000_000), file_name(1_798_000_000_000 + 86_400_000));
    }

    #[test]
    fn a_full_queue_drops_and_counts_instead_of_blocking() {
        let (tx, _rx) = sync_channel(2);
        let r = Replay { tx, dropped: AtomicU64::new(0) };
        assert!(r.record("tick", 1, json!({})));
        assert!(r.record("tick", 2, json!({})));
        assert!(!r.record("tick", 3, json!({})));
        assert_eq!(r.dropped(), 1);
    }

    #[test]
    fn records_reach_a_daily_file() {
        let dir = std::env::temp_dir().join(format!("replay-test-{}", std::process::id()));
        let r = Replay::start(dir.to_str().unwrap(), 14, 16);
        r.record("tick", 1_798_000_000_000, json!({ "ticker": "T", "p_fair": 0.5 }));
        for _ in 0..50 {
            std::thread::sleep(std::time::Duration::from_millis(40));
            if let Ok(t) = std::fs::read_to_string(dir.join("replay-2026-12-23.jsonl")) {
                assert!(t.contains("\"kind\":\"tick\"") && t.contains("\"ts\":1798000000"));
                let _ = std::fs::remove_dir_all(&dir);
                return;
            }
        }
        panic!("the writer never produced the file");
    }
}
