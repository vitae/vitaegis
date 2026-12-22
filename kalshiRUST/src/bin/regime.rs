//! Offline regime learning: `regime <ticks.csv> [--out DIR] [--step 30] [--slip 0.01] [--buffer 0.01] [--train 0.6]
//! [--val 0.2] [--embargo 1] [--min-windows 20]`.
//! The CSV is an export of `kalshirust_ticks_1s` (see docs in regime.rs). Writes DIR/regime_config.json (shadow-only
//! model + gate + approved regimes) and DIR/REPORT.md.
use kalshi_btc_bot::regime::*;
use std::collections::BTreeMap;
use std::fmt::Write as _;

fn arg(args: &[String], name: &str, default: f64) -> f64 {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).and_then(|v| v.parse().ok()).unwrap_or(default)
}

fn flat<'a>(ws: &'a [WindowData], ix: &[usize]) -> Vec<&'a WindowData> {
    ix.iter().map(|&i| &ws[i]).collect()
}

/// (x, y, weight) over every checkpoint of the windows, each window weighing the same.
fn design(ws: &[&WindowData]) -> (Vec<[f64; NF]>, Vec<bool>, Vec<f64>) {
    let (mut x, mut y, mut w) = (vec![], vec![], vec![]);
    for win in ws {
        let Some(yes) = win.yes else { continue };
        for f in &win.samples {
            x.push(f.vector());
            y.push(yes);
            w.push(1.0 / win.samples.len() as f64);
        }
    }
    (x, y, w)
}

fn scores(ws: &[&WindowData], p: impl Fn(&Features) -> f64) -> Scores {
    let mut v = vec![];
    for win in ws {
        let Some(yes) = win.yes else { continue };
        for f in &win.samples {
            v.push((p(f), yes, 1.0 / win.samples.len() as f64));
        }
    }
    score(&v)
}

fn stats(v: &[f64]) -> (f64, f64) {
    let n = v.len() as f64;
    if n < 2.0 {
        return (v.first().copied().unwrap_or(0.0), f64::NAN);
    }
    let m = v.iter().sum::<f64>() / n;
    (m, (v.iter().map(|x| (x - m).powi(2)).sum::<f64>() / (n - 1.0) / n).sqrt())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let Some(path) = args.get(1).filter(|a| !a.starts_with("--")) else {
        eprintln!("usage: regime <ticks.csv> [--out DIR] [--step 30] [--slip 0.01] [--buffer 0.01] [--train 0.6] [--val 0.2] [--embargo 1] [--min-windows 20]");
        std::process::exit(2);
    };
    let out_dir = args.iter().position(|a| a == "--out").and_then(|i| args.get(i + 1)).cloned().unwrap_or_else(|| ".".into());
    let step = arg(&args, "--step", 30.0);
    let gate = GateConfig { slippage: arg(&args, "--slip", 0.01), buffer: arg(&args, "--buffer", 0.01), ..GateConfig::default() };
    let (tf, vf) = (arg(&args, "--train", 0.6), arg(&args, "--val", 0.2));
    let embargo = arg(&args, "--embargo", 1.0) as usize;
    let min_windows = arg(&args, "--min-windows", 20.0) as usize;

    let text = std::fs::read_to_string(path).unwrap_or_else(|e| {
        eprintln!("{}: {}", path, e);
        std::process::exit(1)
    });
    let rows = read_csv(&text);
    let params = FeatureParams::default();
    let ws = build_windows(&rows, &params, step);
    if ws.len() < 30 {
        eprintln!("only {} settled windows: need at least 30 for a train/validation/test split", ws.len());
        std::process::exit(1);
    }
    let sp = chrono_split(ws.len(), tf, vf, embargo);
    let (train, val, test) = (flat(&ws, &sp.train), flat(&ws, &sp.val), flat(&ws, &sp.test));
    let range = |w: &[&WindowData]| {
        let f = |t: i64| chrono::DateTime::from_timestamp(t, 0).map(|d| d.format("%b %d %H:%M").to_string()).unwrap_or_default();
        format!("{} to {} UTC", f(w.first().map_or(0, |x| x.start_ts)), f(w.last().map_or(0, |x| x.end_ts)))
    };

    let mut r = String::new();
    let _ = writeln!(r, "# Regime learning report\n");
    let _ = writeln!(r, "Replay rows: {}. Settled windows with a known outcome: {}. Checkpoint samples: {} (every {:.0} s from {:.0} to {:.0} s left).\n", rows.len(), ws.len(), ws.iter().map(|w| w.samples.len()).sum::<usize>(), step, MAX_SECS, MIN_SECS);
    let _ = writeln!(r, "| Split | Windows | Period |\n|---|---|---|");
    for (n, w) in [("train", &train), ("validation", &val), ("test (never used to fit or choose anything)", &test)] {
        let _ = writeln!(r, "| {} | {} | {} |", n, w.len(), range(w));
    }
    let _ = writeln!(r, "\nSplits are chronological with {} window(s) dropped on each side of both boundaries; nothing is shuffled.\n", embargo);

    // 1. lead-lag
    let ll = lead_lag(&rows, 8);
    let _ = writeln!(r, "## 1. Venue lead-lag against the BRTI print\n");
    let _ = writeln!(r, "Correlation of 1-second log returns, venue at t against BRTI at t+k. The replay is sampled once per second, so the peak is a parabola fit across neighbouring seconds: treat the millisecond figure as good to a few hundred ms, not tens.\n");
    let _ = writeln!(r, "| Venue | Leads BRTI by (ms) | Peak corr | Corr at 0 | Return pairs |\n|---|---|---|---|---|");
    for l in &ll {
        let _ = writeln!(r, "| {} | {:+.0} | {:.3} | {:.3} | {} |", l.venue, l.lead_ms, l.corr_peak, l.corr_zero, l.pairs);
    }
    let _ = writeln!(r, "\nPositive = the venue moves first. `btc_history.json` is not in the repo or on the VPS copy I can see; the BRTI column of the replay is the reference print.\n");

    // 2. calibration
    let mut vs: Vec<f64> = train.iter().flat_map(|w| w.samples.iter().map(|f| f.sigma)).collect();
    let cuts = vol_cuts(&mut vs);
    let (tx, ty, tw) = design(&train);
    let mut best: Option<(f64, Calibrator)> = None;
    for l2 in [1.0, 10.0, 100.0, 1000.0] {
        let m = Calibrator::fit(&tx, &ty, &tw, l2);
        let s = scores(&val, |f| m.predict(&f.vector()));
        if best.as_ref().map_or(true, |(b, _)| s.log_loss < *b) {
            best = Some((s.log_loss, m));
        }
    }
    let model = best.unwrap().1;
    let _ = writeln!(r, "## 2. Probability calibration (out of sample)\n");
    let _ = writeln!(r, "Ridge logistic regression on: {}. Penalty {} chosen on validation log loss. Every window counts equally.\n", FEATURE_NAMES.join(", "), model.l2);
    let _ = writeln!(r, "| Predictor | Val Brier | Val log loss | **Test Brier** | **Test log loss** |\n|---|---|---|---|---|");
    type P<'a> = Box<dyn Fn(&Features) -> f64 + 'a>;
    let preds: Vec<(&str, P)> = vec![
        ("Kalshi mid (baseline)", Box::new(|f: &Features| f.mid.clamp(0.01, 0.99))),
        ("Asian fair value only", Box::new(|f: &Features| f.fair.clamp(0.01, 0.99))),
        ("Calibrated model", Box::new(|f: &Features| model.predict(&f.vector()))),
    ];
    for (name, p) in &preds {
        let (v, t) = (scores(&val, p), scores(&test, p));
        let _ = writeln!(r, "| {} | {:.4} | {:.4} | **{:.4}** | **{:.4}** |", name, v.brier, v.log_loss, t.brier, t.log_loss);
    }
    let _ = writeln!(r, "\nStandardized coefficients (positive pushes toward YES): {}.\n", FEATURE_NAMES.iter().zip(&model.coef).map(|(n, c)| format!("{} {:+.3}", n, c)).collect::<Vec<_>>().join(", "));

    // realized vs implied by time bucket (test)
    let _ = writeln!(r, "### Realized YES rate vs market-implied, test set, by time left x spread x vol\n");
    let _ = writeln!(r, "Windows are counted once per bucket (first checkpoint in it). Win rate is the share that settled YES.\n");
    let _ = writeln!(r, "| Regime | Windows | Settled YES | Kalshi mid | Model p |\n|---|---|---|---|---|");
    let mut cells: BTreeMap<String, Vec<(f64, f64, bool)>> = BTreeMap::new();
    for w in &test {
        let Some(yes) = w.yes else { continue };
        let mut seen: Vec<String> = vec![];
        for f in &w.samples {
            let k = regime_key(f, &cuts);
            if seen.contains(&k) {
                continue;
            }
            cells.entry(k.clone()).or_default().push((f.mid, model.predict(&f.vector()), yes));
            seen.push(k);
        }
    }
    for (k, v) in &cells {
        if v.len() < min_windows {
            continue;
        }
        let n = v.len() as f64;
        let _ = writeln!(r, "| {} | {} | {:.1}% | {:.1}% | {:.1}% |", k, v.len(), v.iter().filter(|x| x.2).count() as f64 / n * 100.0, v.iter().map(|x| x.0).sum::<f64>() / n * 100.0, v.iter().map(|x| x.1).sum::<f64>() / n * 100.0);
    }

    // 3. gate
    let approved = pick_regimes(&val, &model, &gate, &cuts, min_windows, 1.0);
    let _ = writeln!(r, "\n## 3. Trade vs skip gate\n");
    let _ = writeln!(r, "Gate: trade the side whose calibrated chance minus price, minus Kalshi's taker fee (0.07 x P x (1-P) on {:.0} contracts, rounded up to the cent), minus {:.1}c slippage, minus a {:.1}c buffer is above zero; price {:.0}-{:.0}c, spread at most {:.0}c. One trade per window, at the first checkpoint that qualifies.\n", gate.contracts, gate.slippage * 100.0, gate.buffer * 100.0, gate.min_price * 100.0, gate.max_price * 100.0, gate.max_spread * 100.0);
    let _ = writeln!(r, "Regimes approved on VALIDATION (at least {} windows and mean PnL more than 1 standard error above zero): {}\n", min_windows, if approved.is_empty() { "**none**".into() } else { approved.join(", ") });

    let report = |name: &str, ws: &[&WindowData], appr: Option<&[String]>, r: &mut String| -> (usize, f64) {
        let t = simulate(ws, &model, &gate, &cuts, appr);
        let pnl: Vec<f64> = t.iter().map(|x| x.pnl).collect();
        let (m, se) = stats(&pnl);
        let skipped = ws.len() - t.len();
        let _ = writeln!(r, "| {} | {} | {} | {} ({:.0}%) | {:.1}% | {:+.2}c | {:.2}c | ${:+.2} at 1 contract per trade |", name, ws.len(), t.len(), skipped, skipped as f64 / ws.len().max(1) as f64 * 100.0, if t.is_empty() { 0.0 } else { t.iter().filter(|x| x.win).count() as f64 / t.len() as f64 * 100.0 }, m * 100.0, se * 100.0, pnl.iter().sum::<f64>());
        (t.len(), m)
    };
    let hdr = "| Policy / split | Windows | Traded | Skipped | Win rate | Mean PnL / contract after fee+slip | Std. error | Total |\n|---|---|---|---|---|---|---|---|";
    let _ = writeln!(r, "{}", hdr);
    report("EV gate only, validation", &val, None, &mut r);
    report("EV gate + approved regimes, validation (in sample for the regime pick)", &val, Some(&approved), &mut r);
    report("EV gate only, **test**", &test, None, &mut r);
    let (n_test, m_test) = report("EV gate + approved regimes, **test**", &test, Some(&approved), &mut r);

    // baseline: trade every window
    let mut base = vec![];
    for w in &test {
        let Some(yes) = w.yes else { continue };
        if let Some(f) = w.samples.iter().find(|f| f.secs_left <= 600.0) {
            let (a, price) = if f.mid >= 0.5 { (Action::TradeYes, f.yes_ask) } else { (Action::TradeNo, 1.0 - f.yes_bid) };
            base.push(pnl_per_contract(a, price, yes, &gate));
        }
    }
    let (bm, bse) = stats(&base);
    let _ = writeln!(r, "\nFor reference, buying the favourite at its ask in every test window at about 10 minutes left (the trade-everything alternative): {} windows, {:+.2}c per contract after fee and slippage, std. error {:.2}c.\n", base.len(), bm * 100.0, bse * 100.0);

    // regime table of candidates on test
    let _ = writeln!(r, "### Which regimes clear fees (test set, EV-gated trades per regime)\n");
    let _ = writeln!(r, "| Regime | Trades | Win rate | Mean PnL after fee+slip | Std. error | Approved on validation |\n|---|---|---|---|---|---|");
    let mut by: BTreeMap<String, Vec<(f64, bool)>> = BTreeMap::new();
    for w in &test {
        let Some(yes) = w.yes else { continue };
        let mut seen: Vec<String> = vec![];
        for f in &w.samples {
            let d = decide(model.predict(&f.vector()), f.yes_bid, f.yes_ask, f.secs_left, &gate);
            if d.action == Action::Skip {
                continue;
            }
            let k = regime_key(f, &cuts);
            if seen.contains(&k) {
                continue;
            }
            by.entry(k.clone()).or_default().push((pnl_per_contract(d.action, d.price, yes, &gate), (d.action == Action::TradeYes) == yes));
            seen.push(k);
        }
    }
    let mut any = false;
    for (k, v) in &by {
        if v.len() < 5 {
            continue;
        }
        any = true;
        let (m, se) = stats(&v.iter().map(|x| x.0).collect::<Vec<_>>());
        let _ = writeln!(r, "| {} | {} | {:.0}% | {:+.2}c | {:.2}c | {} |", k, v.len(), v.iter().filter(|x| x.1).count() as f64 / v.len() as f64 * 100.0, m * 100.0, se * 100.0, if approved.contains(k) { "yes" } else { "no" });
    }
    if !any {
        let _ = writeln!(r, "| (no regime has 5+ gated trades on the test set) | | | | | |");
    }
    let verdict = if n_test >= 30 && m_test > 0.0 { "The approved-regime policy is positive on the untouched test set." } else { "The approved-regime policy does NOT show positive edge on the untouched test set (too few trades or mean PnL at or below zero); keep it in shadow." };
    let _ = writeln!(r, "\n**Verdict:** {}\n", verdict);

    let cfg = RegimeConfig {
        version: CONFIG_VERSION,
        model_id: format!("regime-{}-{}w", chrono::Utc::now().format("%Y%m%d"), ws.len()),
        created_utc: chrono::Utc::now().to_rfc3339(),
        shadow_only: true,
        enable_live: false,
        grid_step_secs: step,
        features: params,
        calibrator: model.clone(),
        gate,
        cuts,
        approved_regimes: approved,
        notes: format!("Trained on {} windows, validated on {}, tested on {}. Shadow only.", train.len(), val.len(), test.len()),
    };
    cfg.validate().expect("exported config must validate");
    let _ = std::fs::create_dir_all(&out_dir);
    cfg.save(&format!("{}/regime_config.json", out_dir)).expect("write config");
    std::fs::write(format!("{}/REPORT.md", out_dir), &r).expect("write report");
    println!("{}", r);
}
