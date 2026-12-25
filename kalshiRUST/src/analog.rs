//! Historical analog matcher: each finished window leaves one normalised vector a minute with how it settled. The chance
//! for the current state is the distance-weighted outcome of the nearest past states, one per past window. Paper only.
use serde::{Deserialize, Serialize};
use std::collections::{HashSet, VecDeque};
use std::time::SystemTime;

pub const MAX_POINTS: usize = 15_000;
/// Dec 25, owner: "fix analogs bug and keep optimizing analog because it studies similar past moments". Walk-forward replay of the
/// matcher on the 1 s ticks of Dec 10-22 (1,055 windows, scored at 12, 10, 8, 6, 4 and 2 minutes left on the last 805): 25 neighbours
/// missed by 0.1547 (Brier), 50 by 0.1515, 100 by 0.1504, 200 by 0.1526; Kalshi's mid by 0.1469. 100 is the closest but still behind
/// the price. The average distance to 100 neighbours runs about 1.4 times that to 25, so the cap moves with it (was 25 and 1.15).
pub const K: usize = 100;
pub const MAX_AVG_DIST: f64 = 1.6;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct AnalogPoint {
    pub ticker: String,
    pub v: [f64; 7],
    pub up: bool,
}

#[derive(Default)]
pub struct AnalogBook {
    path: Option<String>,
    points: VecDeque<AnalogPoint>,
    last_mtime: Option<SystemTime>,
}

fn file_mtime(path: &str) -> Option<SystemTime> {
    std::fs::metadata(path).and_then(|m| m.modified()).ok()
}

impl AnalogBook {
    pub fn load(path: &str) -> Self {
        let mut book = Self { path: Some(path.to_string()), points: VecDeque::new(), last_mtime: file_mtime(path) };
        if let Ok(text) = std::fs::read_to_string(path) {
            for p in text.lines().filter_map(|l| serde_json::from_str::<AnalogPoint>(l).ok()) {
                book.push(p);
            }
        }
        book
    }

    pub fn len(&self) -> usize {
        self.points.len()
    }

    pub fn is_empty(&self) -> bool {
        self.points.is_empty()
    }

    pub fn unique_windows(&self) -> usize {
        self.points.iter().map(|p| p.ticker.as_str()).collect::<HashSet<_>>().len()
    }

    /// Takes the file's points when something else has written it since we last read or wrote it.
    pub fn maybe_reload(&mut self) -> bool {
        let Some(path) = self.path.clone() else { return false };
        let Some(mtime) = file_mtime(&path) else { return false };
        if self.last_mtime.is_some_and(|last| mtime <= last) {
            return false;
        }
        let fresh = Self::load(&path);
        if fresh.points.is_empty() {
            return false;
        }
        self.points = fresh.points;
        self.last_mtime = fresh.last_mtime;
        true
    }

    fn push(&mut self, p: AnalogPoint) {
        self.points.push_back(p);
        while self.points.len() > MAX_POINTS {
            self.points.pop_front();
        }
    }

    /// Each input scaled so one unit is roughly one meaningful step of difference.
    pub fn encode(signed_z: f64, secs_left: f64, vol_ratio: f64, move_1m_z: f64, move_5m_z: f64, hl_lead_bps: f64, ofi10: f64) -> [f64; 7] {
        [
            signed_z.clamp(-3.0, 3.0),
            (secs_left / 900.0).clamp(0.0, 1.0) * 3.0,
            (vol_ratio - 1.0).clamp(-1.0, 2.0),
            move_1m_z.clamp(-3.0, 3.0) * 0.5,
            move_5m_z.clamp(-3.0, 3.0) * 0.5,
            (hl_lead_bps / 5.0).tanh(),
            (ofi10 / 5.0).tanh(),
        ]
    }

    pub fn record_window(&mut self, ticker: &str, vectors: &[[f64; 7]], up: bool) {
        for v in vectors.iter().filter(|v| v.iter().all(|x| x.is_finite())) {
            self.push(AnalogPoint { ticker: ticker.to_string(), v: *v, up });
        }
        let Some(path) = &self.path else { return };
        let text: String = self.points.iter().filter_map(|p| serde_json::to_string(p).ok()).map(|l| l + "\n").collect();
        let tmp = format!("{}.tmp", path);
        if std::fs::write(&tmp, text).is_ok() {
            if std::fs::rename(&tmp, path).is_ok() {
                self.last_mtime = file_mtime(path);
            }
        }
    }

    /// (P(up), mean distance) from the K nearest past windows, or None with fewer than K windows or too far a match.
    pub fn predict(&self, current_ticker: &str, cur: [f64; 7]) -> Option<(f64, f64)> {
        let mut near: Vec<(f64, &AnalogPoint)> = self
            .points
            .iter()
            .filter(|p| p.ticker != current_ticker)
            .map(|p| (p.v.iter().zip(cur.iter()).map(|(a, b)| (a - b).powi(2)).sum::<f64>().sqrt(), p))
            .collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut seen = HashSet::new();
        let picked: Vec<(f64, bool)> = near.iter().filter(|(_, p)| seen.insert(p.ticker.as_str())).take(K).map(|(d, p)| (*d, p.up)).collect();
        if picked.len() < K {
            return None;
        }
        let avg = picked.iter().map(|(d, _)| d).sum::<f64>() / K as f64;
        if avg > MAX_AVG_DIST {
            return None;
        }
        let total: f64 = picked.iter().map(|(d, _)| 1.0 / (d + 0.1)).sum();
        let up: f64 = picked.iter().filter(|(_, up)| *up).map(|(d, _)| 1.0 / (d + 0.1)).sum();
        Some((up / total, avg))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_scales_and_clamps() {
        let v = AnalogBook::encode(5.0, 450.0, 1.5, -4.0, 1.0, 5.0, -5.0);
        assert_eq!(v[0], 3.0);
        assert!((v[1] - 1.5).abs() < 1e-9 && (v[2] - 0.5).abs() < 1e-9);
        assert!((v[3] + 1.5).abs() < 1e-9 && (v[4] - 0.5).abs() < 1e-9);
        assert!((v[5] - 1.0f64.tanh()).abs() < 1e-9 && (v[6] + 1.0f64.tanh()).abs() < 1e-9);
    }

    #[test]
    fn predict_takes_one_neighbour_per_past_window() {
        let mut b = AnalogBook::default();
        let zero = [0.0; 7];
        // One window with 100 identical points counts once, so K - 1 windows are one short.
        b.record_window("A", &vec![zero; 100], true);
        for i in 0..K - 2 {
            b.record_window(&format!("W{}", i), &[zero], false);
        }
        assert!(b.predict("NOW", zero).is_none());
        b.record_window("Z", &[zero], false);
        let (p, d) = b.predict("NOW", zero).unwrap();
        assert!((p - 1.0 / K as f64).abs() < 1e-9 && d == 0.0, "{} {}", p, d);
        assert!(b.predict("Z", zero).is_none(), "the current window is never its own analog");
        assert!(b.predict("NOW", [2.0; 7]).is_none(), "too far");
    }

    #[test]
    fn the_book_is_capped_and_reloads() {
        let path = std::env::temp_dir().join("analogs_test.jsonl");
        let path = path.to_str().unwrap();
        let _ = std::fs::remove_file(path);
        let mut b = AnalogBook::load(path);
        b.record_window("OLD", &[[1.0; 7]], true);
        b.record_window("NEW", &vec![[0.0; 7]; MAX_POINTS], false);
        assert_eq!(b.len(), MAX_POINTS);
        let back = AnalogBook::load(path);
        assert_eq!(back.len(), MAX_POINTS);
        assert!(back.points.iter().all(|p| p.ticker == "NEW"));
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn reloads_only_when_another_writer_replaces_the_file() {
        let dir = std::env::temp_dir();
        let path = dir.join(format!("analogs_reload_{}.jsonl", std::process::id()));
        let other = dir.join(format!("analogs_reload_{}_new.jsonl", std::process::id()));
        let (path, other) = (path.to_str().unwrap(), other.to_str().unwrap());
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(other);
        let mut b = AnalogBook::load(path);
        assert!(!b.maybe_reload(), "no file yet");
        b.record_window("OURS", &[[1.0; 7]], true);
        assert!(!b.maybe_reload(), "our own write");

        let mut replacement = AnalogBook::load(other);
        replacement.record_window("THEIRS", &[[0.0; 7], [2.0; 7]], false);
        let later = b.last_mtime.unwrap() + std::time::Duration::from_secs(5);
        std::fs::File::options().write(true).open(other).unwrap().set_modified(later).unwrap();
        std::fs::rename(other, path).unwrap();
        assert!(b.maybe_reload());
        assert_eq!((b.len(), b.unique_windows()), (2, 1));
        assert!(b.points.iter().all(|p| p.ticker == "THEIRS" && !p.up));
        assert!(!b.maybe_reload());
        let _ = std::fs::remove_file(path);
    }
}
