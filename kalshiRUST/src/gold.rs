//! Paper record of Kalshi's 15-minute gold market (KXGOLD15M): quotes and results, never an order.
//! Dec 8, the owner: "start paper record gold because I want to start combo trading". Every QUOTE_SECS the open
//! window's top of book is a line in `gold_quotes.jsonl`, and once a window settles its result is a line in
//! `gold_closes.jsonl`, both in the bot's working directory. A window's strike is the last window's settle, so the
//! closes file is also gold's 15-minute price series. There is no gold price inside the window: Pyth's gold feed, which
//! Kalshi settles on, needs a paid key. Read through Kalshi's public market endpoints, so it needs no balance.

use serde_json::{json, Value};
use std::io::Write;
use std::time::Duration;

pub const SERIES: &str = "KXGOLD15M";
pub const QUOTES: &str = "gold_quotes.jsonl";
pub const CLOSES: &str = "gold_closes.jsonl";
const QUOTE_SECS: u64 = 5;
/// A closed window is asked for its result this often, and given up on after this long.
const CLOSE_CHECK_SECS: i64 = 20;
const CLOSE_GIVE_UP_SECS: i64 = 3_600;

fn dollars(m: &Value, key: &str) -> Option<f64> {
    m[key].as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| m[key].as_f64())
}

fn close_ts(m: &Value) -> Option<i64> {
    m["close_time"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|d| d.timestamp())
}

/// One line of the quote file from Kalshi's market object, or None without a ticker, strike and close time.
pub fn quote_row(m: &Value, now: i64) -> Option<Value> {
    let ticker = m["ticker"].as_str().filter(|t| !t.is_empty())?;
    let strike = m["floor_strike"].as_f64()?;
    let close = close_ts(m)?;
    Some(json!({
        "t": now, "ticker": ticker, "strike": strike, "close_ts": close, "secs_left": close - now,
        "yes_bid": dollars(m, "yes_bid_dollars"), "yes_ask": dollars(m, "yes_ask_dollars"),
        "no_bid": dollars(m, "no_bid_dollars"), "no_ask": dollars(m, "no_ask_dollars"),
        "volume": dollars(m, "volume_fp"),
    }))
}

/// One line of the closes file once Kalshi has a result for the market, or None while it has none.
pub fn close_row(m: &Value) -> Option<Value> {
    let result = m["result"].as_str().filter(|r| *r == "yes" || *r == "no")?;
    Some(json!({
        "ticker": m["ticker"].as_str()?, "strike": m["floor_strike"].as_f64()?, "close_ts": close_ts(m)?,
        "result": result, "settle": dollars(m, "expiration_value"),
    }))
}

/// Windows whose result is still owed. `seen` is the window just quoted (None when no window is open); the one
/// before it joins the list once a different window is quoted or its close has passed.
pub fn roll(open: &mut Option<(String, i64)>, owed: &mut Vec<(String, i64)>, seen: Option<(String, i64)>, now: i64) {
    let moved_on = match (&*open, &seen) {
        (Some((was, _)), Some((is, _))) => was != is,
        (Some((_, close)), None) => now >= *close,
        (None, _) => false,
    };
    if moved_on {
        owed.extend(open.take());
    }
    if seen.is_some() {
        *open = seen;
    }
}

fn append(path: &str, row: &Value) -> std::io::Result<()> {
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    writeln!(f, "{}", row)
}

async fn get(client: &reqwest::Client, url: &str) -> Result<Value, String> {
    let r = client.get(url).send().await.map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        return Err(r.status().to_string());
    }
    r.json().await.map_err(|e| e.to_string())
}

/// Runs for the life of the bot. Prints when the record starts, stops or resumes, not on every read.
pub async fn run(client: reqwest::Client, rest_base: &'static str) {
    println!("[GOLD] Paper record of {} on: {} every {}s, results in {}", SERIES, QUOTES, QUOTE_SECS, CLOSES);
    let mut open: Option<(String, i64)> = None;
    let mut owed: Vec<(String, i64)> = Vec::new();
    let mut last_close_check = 0i64;
    let mut state = String::new();
    loop {
        tokio::time::sleep(Duration::from_secs(QUOTE_SECS)).await;
        let now = chrono::Utc::now().timestamp();
        let next = match get(&client, &format!("{}/markets?series_ticker={}&status=open&limit=1", rest_base, SERIES)).await {
            Ok(v) => {
                let row = v["markets"].as_array().and_then(|a| a.first()).and_then(|m| quote_row(m, now));
                let seen = row.as_ref().and_then(|r| Some((r["ticker"].as_str()?.to_string(), r["close_ts"].as_i64()?)));
                roll(&mut open, &mut owed, seen, now);
                match row.map(|r| append(QUOTES, &r)) {
                    Some(Ok(())) => "recording".to_string(),
                    Some(Err(e)) => format!("could not write {}: {}", QUOTES, e),
                    None => "no open window".to_string(),
                }
            }
            Err(e) => format!("market read failed: {}", e),
        };
        if next != state {
            println!("[GOLD] {}", next);
            state = next;
        }
        if now - last_close_check >= CLOSE_CHECK_SECS {
            last_close_check = now;
            let mut still = Vec::new();
            for (ticker, close) in owed.drain(..) {
                let row = get(&client, &format!("{}/markets/{}", rest_base, ticker)).await.ok().and_then(|v| close_row(&v["market"]));
                match row {
                    Some(row) => {
                        if let Err(e) = append(CLOSES, &row) {
                            eprintln!("[GOLD] could not write {}: {}", CLOSES, e);
                        }
                    }
                    None if now - close < CLOSE_GIVE_UP_SECS => still.push((ticker, close)),
                    None => eprintln!("[GOLD] {} had no result an hour after its close, dropped", ticker),
                }
            }
            owed = still;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn market(result: &str) -> Value {
        json!({
            "ticker": "KXGOLD15M-26DEC080330-30", "floor_strike": 3781.06, "close_time": "2026-12-08T08:30:00Z",
            "yes_bid_dollars": "0.6700", "yes_ask_dollars": "0.6800", "no_bid_dollars": "0.3200", "no_ask_dollars": "0.3300",
            "volume_fp": "29028.77", "result": result, "expiration_value": if result.is_empty() { "" } else { "3781.44" },
        })
    }

    #[test]
    fn a_quote_line_carries_the_book_the_strike_and_the_time_left() {
        let close = chrono::DateTime::parse_from_rfc3339("2026-12-08T08:30:00Z").unwrap().timestamp();
        let row = quote_row(&market(""), close - 600).unwrap();
        assert_eq!(row["ticker"], "KXGOLD15M-26DEC080330-30");
        assert_eq!(row["strike"], 3781.06);
        assert_eq!(row["close_ts"], close);
        assert_eq!(row["secs_left"], 600);
        assert_eq!(row["yes_ask"], 0.68);
        assert_eq!(row["no_ask"], 0.33);
        assert!(quote_row(&json!({ "ticker": "KXGOLD15M-X" }), 0).is_none(), "no strike or close time, no line");
    }

    #[test]
    fn a_window_is_closed_only_once_kalshi_has_a_result() {
        assert!(close_row(&market("")).is_none());
        let row = close_row(&market("yes")).unwrap();
        assert_eq!(row["result"], "yes");
        assert_eq!(row["settle"], 3781.44);
        assert_eq!(row["strike"], 3781.06);
    }

    #[test]
    fn a_window_is_owed_its_result_once_the_next_one_opens_or_the_market_shuts() {
        let (mut open, mut owed) = (None, Vec::new());
        roll(&mut open, &mut owed, Some(("A".into(), 900)), 10);
        roll(&mut open, &mut owed, Some(("A".into(), 900)), 15);
        assert!(owed.is_empty() && open == Some(("A".into(), 900)));
        roll(&mut open, &mut owed, Some(("B".into(), 1800)), 905);
        assert_eq!(owed, vec![("A".to_string(), 900)]);
        roll(&mut open, &mut owed, None, 1700);
        assert_eq!(owed.len(), 1, "B is still open, a missed read owes nothing");
        roll(&mut open, &mut owed, None, 1800);
        assert_eq!(owed, vec![("A".to_string(), 900), ("B".to_string(), 1800)]);
        assert!(open.is_none());
    }
}
