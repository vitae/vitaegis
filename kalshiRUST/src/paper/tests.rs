use super::*;

/// A trades.jsonl in the format the bot wrote at commit 0cf69983, made up by hand: live and paper rows,
/// settled and open. Rows dated in 2100 always count as placed today.
const PRE_MISSION_BOOK: &[u8] = include_bytes!("../../tests/fixtures/trades.jsonl");

/// The `Trade` struct exactly as it stood at commit 0cf69983, kept here so a later change to the real
/// one shows up. Unknown fields are rejected and no field may be missing.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PreMissionTrade {
    mode: String,
    source: String,
    ticker: String,
    title: String,
    side: String,
    price: f64,
    count: u32,
    cost: f64,
    fee: f64,
    model_prob: f64,
    gbm_prob: f64,
    momentum: f64,
    edge_cents: f64,
    spot: f64,
    strike: f64,
    placed_ts: i64,
    close_ts: i64,
    client_order_id: String,
    order_id: Option<String>,
    result: Option<String>,
    pnl: Option<f64>,
    note: String,
}

fn scratch(name: &str) -> String {
    std::env::temp_dir().join(format!("kalshirust-book-test-{}-{}", std::process::id(), name)).to_string_lossy().to_string()
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-9
}

#[test]
fn a_pre_mission_trade_book_loads_with_the_same_figures_and_saves_back_byte_identical() {
    let path = scratch("load-save.jsonl");
    fs::write(&path, PRE_MISSION_BOOK).unwrap();
    let mut book = TradeBook::load(&path, 7, 2);

    assert_eq!(book.trades.len(), 9, "a row was dropped on load");
    assert_eq!((book.count_source("bot"), book.count_source("sniper"), book.count_source("shadow"), book.count_source("ufc")), (6, 1, 1, 1));
    assert_eq!(book.trades.iter().filter(|t| t.live()).count(), 6);
    assert_eq!(book.trades.iter().filter(|t| t.result.is_none()).count(), 3);

    assert!(close(book.live_pnl_total(), 1.71 - 4.47 - 4.29 + 1.5), "{}", book.live_pnl_total());
    assert!(close(book.live_pnl_today(), -4.29 + 1.5), "{}", book.live_pnl_today());
    assert!(book.daily_stopped(2.5) && !book.daily_stopped(3.0) && !book.daily_stopped(0.0));
    book.exchange_pnl_today = Some(-3.5);
    assert!(book.daily_stopped(3.0) && !book.daily_stopped(4.0));
    book.exchange_pnl_today = None;

    assert!(book.can_record("bot") && book.can_record("sniper"));
    assert!(!TradeBook::load(&path, 6, 1).can_record("bot") && !TradeBook::load(&path, 6, 1).can_record("sniper"));
    assert_eq!(book.open_on("KXBTC15M-00JAN010045-45"), 1, "the shadow row takes no room");
    assert_eq!(book.open_on("KXBTCD-00JAN0117-T150999.99"), 1);
    assert_eq!(book.open_on("KXBTC15M-26NOV121030-30"), 0);
    book.exchange_open.insert("KXBTC15M-26NOV121030-30".to_string());
    assert_eq!(book.open_on("KXBTC15M-26NOV121030-30"), 1);
    assert_eq!((book.pending(), book.settled_bot_count()), (2, 5));

    book.save();
    assert!(fs::read(&path).unwrap() == PRE_MISSION_BOOK, "the saved book differs from the one loaded");
    let _ = fs::remove_file(&path);
}

#[test]
fn every_pre_mission_row_is_a_complete_row_of_the_pre_mission_struct() {
    let text = std::str::from_utf8(PRE_MISSION_BOOK).unwrap();
    assert!(!text.contains('\r'));
    for line in text.lines() {
        let old: PreMissionTrade = serde_json::from_str(line).unwrap_or_else(|e| panic!("{}: {}", e, line));
        assert_eq!(serde_json::to_string(&old).unwrap(), line);
    }
}

#[test]
fn a_row_written_by_this_build_parses_with_the_pre_mission_trade_struct() {
    let path = scratch("head-row.jsonl");
    let _ = fs::remove_file(&path);
    let mut book = TradeBook::load(&path, usize::MAX, 0);
    book.record(
        Trade {
            mode: "LIVE-NORMAL".into(),
            source: "bot".into(),
            ticker: "KXBTC15M-26DEC041215-15".into(),
            title: "BTC 15 min (sharp rise)".into(),
            side: "yes".into(),
            price: 0.51,
            count: 9,
            cost: 4.59,
            fee: 0.18,
            model_prob: 0.55,
            gbm_prob: 0.55,
            momentum: 0.27,
            edge_cents: 3.25,
            spot: 91_300.0,
            strike: 91_250.0,
            placed_ts: 1_796_400_000,
            close_ts: 1_796_400_900,
            client_order_id: "sharp-KXBTC15M-26DEC041215-15-1796400000123".into(),
            order_id: Some("ord-full".into()),
            result: None,
            pnl: None,
            note: String::new(),
        },
        None,
        "sharp-rise slot | test",
    );
    let written = fs::read_to_string(&path).unwrap();
    assert_eq!(written.lines().count(), 1);
    let line = written.lines().next().unwrap();
    let old: PreMissionTrade = serde_json::from_str(line).unwrap_or_else(|e| panic!("{}: {}", e, line));
    assert_eq!(serde_json::to_string(&old).unwrap(), line, "same fields, same order, same values");
    assert_eq!((old.note.as_str(), old.count, old.order_id.as_deref()), ("sharp-rise slot | test", 9, Some("ord-full")));
    let _ = fs::remove_file(&path);
}
