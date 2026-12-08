//! The bot's learning log for the HUD: what changed in what it has learned, as `kind: "learn"` rows.
//! Dec 8, the owner: the Hermes section should "document the bot learning and evolving to make our trades more
//! profitable based on the data gathered in real time". Each window the bot hands `Journal::notes` the tuner's file
//! (adaptive.json, rewritten hourly from the bot's journal), Hermes's tune and the rules this build runs, and gets back
//! rows for what is new: a tuner decision that was not in the last run, a rule that became proven or stopped being, the
//! scorecard of every rule once a run, a tune Hermes put in force, and the rules line when it differs from the last one
//! sent. `title` is the kind of note, `subtitle` the headline, `message` the evidence. Nothing here trades.

use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Default)]
pub struct Journal {
    run: Option<i64>,
    decisions: HashSet<String>,
    proven: HashSet<String>,
    tune: Option<String>,
    rules: Option<String>,
}

fn row(title: &str, subtitle: &str, message: &str) -> Value {
    json!({ "kind": "learn", "source": "bot", "title": title, "subtitle": subtitle, "message": message })
}

fn evidence(score: &Value) -> String {
    format!(
        "{} entries in {} windows, {:.0}% won at {:.0}c, ${:+.2}",
        score["entries"].as_i64().unwrap_or(0),
        score["windows"].as_i64().unwrap_or(0),
        score["win_rate"].as_f64().unwrap_or(0.0) * 100.0,
        score["avg_price"].as_f64().unwrap_or(0.0) * 100.0,
        score["pnl"].as_f64().unwrap_or(0.0)
    )
}

impl Journal {
    /// The rows for what is new since the last call. Unreadable input is no news.
    pub fn notes(&mut self, adaptive: Option<&str>, tune: Option<&str>, rules: &str) -> Vec<Value> {
        let mut out = Vec::new();
        if self.rules.as_deref() != Some(rules) {
            out.push(row("rules", "Rules in force", rules));
            self.rules = Some(rules.to_string());
        }
        if let Some(v) = adaptive.and_then(|t| serde_json::from_str::<Value>(t).ok()) {
            self.tuner(&v, &mut out);
        }
        if let Some(v) = tune.and_then(|t| serde_json::from_str::<Value>(t).ok()) {
            if let Some(version) = v["version"].as_str().filter(|s| self.tune.as_deref() != Some(*s)) {
                out.push(row("hermes", &format!("Hermes tune {} in force", version), &v["params"].to_string()));
                self.tune = Some(version.to_string());
            }
        }
        out
    }

    /// One tuner run, told once. A decision is the text before the colon ("favourite 18-24 UTC on"), so the counts
    /// behind it growing every hour is not news but the decision flipping is.
    fn tuner(&mut self, v: &Value, out: &mut Vec<Value>) {
        let Some(run) = v["generated_ts"].as_i64().filter(|r| self.run != Some(*r)) else { return };
        self.run = Some(run);
        let mut decisions = HashSet::new();
        for reason in v["reasons"].as_array().into_iter().flatten().filter_map(|r| r.as_str()).filter(|r| !r.starts_with("score ")) {
            let (head, why) = reason.split_once(": ").unwrap_or((reason, ""));
            if !self.decisions.contains(head) {
                out.push(row("tuner", head, why));
            }
            decisions.insert(head.to_string());
        }
        self.decisions = decisions;
        let scores = v["rule_scores"].as_array().cloned().unwrap_or_default();
        let mut proven = HashSet::new();
        for s in &scores {
            let name = format!("{} ({})", s["rule"].as_str().unwrap_or("?"), s["kind"].as_str().unwrap_or("?"));
            if s["proven"].as_bool() == Some(true) {
                if !self.proven.contains(&name) {
                    out.push(row("proven", &format!("{} is proven", name), &evidence(s)));
                }
                proven.insert(name);
            } else if self.proven.contains(&name) {
                out.push(row("proven", &format!("{} is no longer proven", name), &evidence(s)));
            }
        }
        self.proven = proven;
        if !scores.is_empty() {
            out.push(row("scorecard", &format!("{} windows replayed", v["stats"]["windows"].as_i64().unwrap_or(0)), &Value::Array(scores).to_string()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tuner(run: i64, fav: &str, proven: bool) -> String {
        json!({
            "generated_ts": run,
            "reasons": [format!("favourite 00-06 UTC {}: {} trades, 32 wins, $-3.42 paying 1c more", fav, 30 + run), "chart on: 110 replay trades, 82 wins", "score pullback (live): 19 entries in 4 windows"],
            "rule_scores": [{ "rule": "pullback", "kind": "live", "entries": 19, "windows": 4, "win_rate": 1.0, "avg_price": 0.7389, "pnl": 45.12, "proven": proven }],
            "stats": { "windows": 1220 },
        })
        .to_string()
    }

    fn heads(rows: &[Value]) -> Vec<String> {
        rows.iter().map(|r| format!("{}: {}", r["title"].as_str().unwrap(), r["subtitle"].as_str().unwrap())).collect()
    }

    #[test]
    fn the_first_look_tells_everything_and_the_same_run_is_told_once() {
        let mut j = Journal::default();
        let tune = r#"{"version":"20261207-2105","params":{"min_edge_c":10}}"#;
        let rows = j.notes(Some(&tuner(1, "off", false)), Some(tune), "live bar 75% | stake flat");
        assert_eq!(heads(&rows), ["rules: Rules in force", "tuner: favourite 00-06 UTC off", "tuner: chart on", "scorecard: 1220 windows replayed", "hermes: Hermes tune 20261207-2105 in force"]);
        assert!(rows.iter().all(|r| r["kind"] == "learn" && r["source"] == "bot"));
        assert_eq!(rows[1]["message"], "31 trades, 32 wins, $-3.42 paying 1c more");
        assert_eq!(rows[4]["message"], r#"{"min_edge_c":10}"#);
        assert!(j.notes(Some(&tuner(1, "off", false)), Some(tune), "live bar 75% | stake flat").is_empty());
    }

    #[test]
    fn a_new_run_tells_only_the_decisions_that_changed() {
        let mut j = Journal::default();
        j.notes(Some(&tuner(1, "off", false)), None, "r");
        assert_eq!(heads(&j.notes(Some(&tuner(2, "off", false)), None, "r")), ["scorecard: 1220 windows replayed"], "more trades behind the same decision is not news");
        assert_eq!(heads(&j.notes(Some(&tuner(3, "on", false)), None, "r")), ["tuner: favourite 00-06 UTC on", "scorecard: 1220 windows replayed"]);
        assert_eq!(heads(&j.notes(Some(&tuner(4, "off", false)), None, "r")), ["tuner: favourite 00-06 UTC off", "scorecard: 1220 windows replayed"], "flipping back is news again");
    }

    #[test]
    fn a_rule_is_announced_when_it_becomes_proven_and_when_it_stops() {
        let mut j = Journal::default();
        j.notes(Some(&tuner(1, "off", false)), None, "r");
        let rows = j.notes(Some(&tuner(2, "off", true)), None, "r");
        assert_eq!(heads(&rows)[0], "proven: pullback (live) is proven");
        assert_eq!(rows[0]["message"], "19 entries in 4 windows, 100% won at 74c, $+45.12");
        assert_eq!(heads(&j.notes(Some(&tuner(3, "off", true)), None, "r")), ["scorecard: 1220 windows replayed"]);
        assert_eq!(heads(&j.notes(Some(&tuner(4, "off", false)), None, "r"))[0], "proven: pullback (live) is no longer proven");
    }

    #[test]
    fn a_changed_tune_or_rules_line_is_told_and_bad_files_are_not() {
        let mut j = Journal::default();
        j.notes(None, Some(r#"{"version":"a","params":{}}"#), "live bar 75%");
        assert!(j.notes(Some("not json"), Some("{"), "live bar 75%").is_empty());
        assert_eq!(heads(&j.notes(None, Some(r#"{"version":"b","params":{}}"#), "live bar 80%")), ["rules: Rules in force", "hermes: Hermes tune b in force"]);
    }
}
