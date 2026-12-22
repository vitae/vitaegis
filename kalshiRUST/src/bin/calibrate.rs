//! Calibration report over the replay log: `cargo run --release --bin calibrate -- [DIR_OR_FILE] [--at SECS] [--holdout SHARE] [--bins N]`.
//! Scores the fair-value model against Kalshi's price at the last tick with at least SECS seconds left (default 60),
//! on the latest SHARE of windows (default 0.3, treated as out of sample), and prints Brier scores and a reliability table.

use kalshi_btc_bot::fairvalue::{brier, holdout, reliability, window_obs};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let flag = |name: &str, d: f64| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).and_then(|v| v.parse().ok()).unwrap_or(d);
    let path = args.iter().find(|a| !a.starts_with("--") && a.parse::<f64>().is_err()).cloned().unwrap_or_else(|| std::env::var("REPLAY_DIR").unwrap_or_else(|_| "replay_log".into()));
    let (at, share, bins) = (flag("--at", 60.0), flag("--holdout", 0.3), flag("--bins", 10.0) as usize);
    let mut files: Vec<std::path::PathBuf> = match std::fs::metadata(&path) {
        Ok(m) if m.is_dir() => std::fs::read_dir(&path).map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.extension().map_or(false, |e| e == "jsonl")).collect()).unwrap_or_default(),
        Ok(_) => vec![path.clone().into()],
        Err(e) => {
            eprintln!("cannot read {}: {}", path, e);
            std::process::exit(1);
        }
    };
    files.sort();
    let text: String = files.iter().filter_map(|f| std::fs::read_to_string(f).ok()).collect::<Vec<_>>().join("\n");
    let obs = window_obs(&text, at);
    println!("{} files, {} closed windows with a tick at {}+ s left", files.len(), obs.len(), at);
    if obs.is_empty() {
        return;
    }
    for (label, set) in [("all windows", &obs[..]), ("out of sample (latest windows)", holdout(&obs, share))] {
        let b = brier(set);
        let (Some(m), Some(k)) = (b.model_score(), b.market_score()) else { continue };
        println!("\n{}: n={}  Brier model {:.4}  Kalshi mid {:.4}  ({})", label, b.n, m, k, if m < k { "model better" } else { "market better or equal" });
        let pairs: Vec<(f64, bool)> = set.iter().map(|o| (o.p_model, o.yes)).collect();
        let (rows, ece) = reliability(&pairs, bins);
        println!("  predicted YES    n   mean pred   actual YES");
        for r in rows {
            println!("  {:>3.0}%-{:>3.0}%  {:>6}   {:>8.1}%   {:>9.1}%", r.lo * 100.0, r.hi * 100.0, r.n, r.mean_pred * 100.0, r.win_rate * 100.0);
        }
        println!("  calibration error (weighted mean |pred - actual|): {:.1} pts", ece * 100.0);
    }
}
