//! Lock-free per-exchange quote snapshots for the BRTI proxy. Feed tasks publish a best bid/ask as it arrives (three
//! atomic stores); readers never wait on a feed. Reconnect and backoff live in `ext::feed`.

use crate::fairvalue::{brti_proxy, FeedQuote, Proxy, ProxyLimits};
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering::Relaxed};

pub const NAMES: [&str; 4] = ["coinbase", "kraken", "bitstamp", "gemini"];

struct Slot {
    bid: AtomicU64,
    ask: AtomicU64,
    rx_ms: AtomicI64,
}

impl Slot {
    const fn new() -> Self {
        Self { bid: AtomicU64::new(0), ask: AtomicU64::new(0), rx_ms: AtomicI64::new(0) }
    }
}

pub struct SpotBoard {
    slots: [Slot; 4],
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ExchangeSnap {
    pub name: &'static str,
    pub mid: f64,
    pub spread: f64,
    pub last_rx_ms: i64,
    pub age_ms: i64,
}

impl SpotBoard {
    pub const fn new() -> Self {
        Self { slots: [Slot::new(), Slot::new(), Slot::new(), Slot::new()] }
    }

    pub fn publish_at(&self, name: &str, bid: f64, ask: f64, now_ms: i64) {
        if !(bid > 0.0 && ask >= bid) {
            return;
        }
        if let Some(i) = NAMES.iter().position(|n| *n == name) {
            let s = &self.slots[i];
            s.bid.store(bid.to_bits(), Relaxed);
            s.ask.store(ask.to_bits(), Relaxed);
            s.rx_ms.store(now_ms, Relaxed);
        }
    }

    /// Every exchange that has published at least once, with its age at `now_ms`.
    pub fn snapshots(&self, now_ms: i64) -> Vec<ExchangeSnap> {
        NAMES
            .iter()
            .zip(&self.slots)
            .filter_map(|(name, s)| {
                let rx = s.rx_ms.load(Relaxed);
                (rx > 0).then(|| {
                    let (bid, ask) = (f64::from_bits(s.bid.load(Relaxed)), f64::from_bits(s.ask.load(Relaxed)));
                    ExchangeSnap { name, mid: (bid + ask) / 2.0, spread: ask - bid, last_rx_ms: rx, age_ms: now_ms - rx }
                })
            })
            .collect()
    }

    pub fn proxy(&self, now_ms: i64, l: &ProxyLimits) -> Option<Proxy> {
        let q: Vec<FeedQuote> = self.snapshots(now_ms).iter().map(|e| FeedQuote { name: e.name, px: e.mid, age_ms: e.age_ms }).collect();
        brti_proxy(&q, l)
    }
}

static BOARD: SpotBoard = SpotBoard::new();

pub fn board() -> &'static SpotBoard {
    &BOARD
}

pub fn publish(name: &str, bid: f64, ask: f64) {
    BOARD.publish_at(name, bid, ask, chrono::Utc::now().timestamp_millis());
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fairvalue::DEFAULT_PROXY_LIMITS;

    #[test]
    fn snapshots_carry_mid_spread_and_age() {
        let b = SpotBoard::new();
        b.publish_at("kraken", 99.0, 101.0, 1_000);
        b.publish_at("nowhere", 1.0, 2.0, 1_000);
        b.publish_at("bitstamp", 5.0, 4.0, 1_000);
        let s = b.snapshots(1_400);
        assert_eq!(s, vec![ExchangeSnap { name: "kraken", mid: 100.0, spread: 2.0, last_rx_ms: 1_000, age_ms: 400 }]);
    }

    #[test]
    fn the_proxy_counts_only_fresh_exchanges() {
        let b = SpotBoard::new();
        b.publish_at("coinbase", 100_000.0, 100_002.0, 10_000);
        b.publish_at("kraken", 100_010.0, 100_012.0, 10_100);
        b.publish_at("bitstamp", 100_005.0, 100_007.0, 5_000);
        let p = b.proxy(10_200, &DEFAULT_PROXY_LIMITS).unwrap();
        assert_eq!(p.used, vec!["coinbase", "kraken"]);
        assert_eq!(p.excluded.len(), 1);
    }
}
