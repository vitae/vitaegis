#!/usr/bin/env python3
"""Choppy-filter test (owner, Dec 24): which Forecast bets a "BTC is choppier than its last hour" filter would have skipped.
Logging only: it reads settled and open trades and changes nothing in the bot. A bet is choppy when the 5-minute volatility in its
own note is at or above the 1-hour one ("volatility 5m/1h"). Runs in the Hermes box's kalshi-optimization-report data pull.
  python3 choppy.py history.jsonl choppy_log.jsonl
"""
import json, re, sys, time

NEW_RULE = 1798132945  # Dec 24 17:22:25 UTC: Forecast from 14 minutes left and up to 2 strike crosses
MIN_BETS, MIN_SKIPS = 50, 10
VOL = re.compile(r"volatility ([0-9.]+)/([0-9.]+)")
HST = lambda ts: time.strftime("%b %d %H:%M", time.gmtime(ts - 36000))


def load(path):
    seen = {}
    for line in open(path):
        try:
            r = json.loads(line)
        except ValueError:
            continue
        cid = r.get("client_order_id") or ""
        real = cid.startswith("forecast-") and str(r.get("mode", "")).startswith("LIVE")
        if not (real or cid.startswith("sim-forecast-")):
            continue
        m = VOL.search(r.get("note") or "")
        if not m:
            continue
        s5, s60 = float(m[1]), float(m[2])
        done = r.get("result") is not None and r.get("pnl") is not None
        seen[cid] = dict(id=cid, account="real" if real else "paper", placed_ts=r["placed_ts"], ticker=r["ticker"], side=r["side"],
                         price=r["price"], cost=r.get("cost"), vol_5m=s5, vol_1h=s60, would_skip=s5 >= s60,
                         won=(r["result"] == r["side"]) if done else None, pnl=r["pnl"] if done else None)
    return sorted(seen.values(), key=lambda r: r["placed_ts"])


def cell(v):
    w = sum(r["won"] for r in v)
    return f"{w}-{len(v) - w} | ${sum(r['pnl'] for r in v):+.2f}"


def main(src, out):
    rows = load(src)
    with open(out, "w") as f:
        for r in rows:
            f.write(json.dumps(r) + "\n")
    print("Forecast bets only. 'would skip' = 5-minute volatility at or above the 1-hour one at entry. Logging only: no trade is changed.")
    print("period | account | settled bets | filter would skip (won-lost | profit) | filter would keep (won-lost | profit) | total (won-lost | profit)")
    for name, a, b in (("since the new rule (Dec 24 07:22 HST), THE TEST", NEW_RULE, 9e12), ("before it, background only", 0, NEW_RULE)):
        for acct in ("paper", "real"):
            v = [r for r in rows if a <= r["placed_ts"] < b and r["account"] == acct and r["won"] is not None]
            s, k = [r for r in v if r["would_skip"]], [r for r in v if not r["would_skip"]]
            print(f"{name} | {acct} | {len(v)} | {cell(s)} | {cell(k)} | {cell(v)}")
    t = [r for r in rows if r["placed_ts"] >= NEW_RULE and r["account"] == "paper" and r["won"] is not None]
    s = [r for r in t if r["would_skip"]]
    if len(t) < MIN_BETS or len(s) < MIN_SKIPS:
        print(f"VERDICT: too early. {len(t)} of {MIN_BETS} paper bets and {len(s)} of {MIN_SKIPS} would-skip bets since the new rule.")
    else:
        p = sum(r["pnl"] for r in s)
        print(f"VERDICT: the bets it would skip {'LOST' if p < 0 else 'MADE'} ${abs(p):.2f}, so the filter would have {'helped' if p < 0 else 'hurt'}. Small sample; the owner decides.")
    day = [r for r in rows if r["would_skip"] and r["placed_ts"] >= time.time() - 86400]
    print(f"would-skip bets in the last 24 h: {len(day)}")
    for r in day:
        res = "open" if r["won"] is None else ("won" if r["won"] else "lost") + f" ${r['pnl']:+.2f}"
        print(f"  {HST(r['placed_ts'])} HST | {r['account']} | {'UP' if r['side'] == 'yes' else 'DOWN'} at {r['price'] * 100:.0f}c | volatility {r['vol_5m']}/{r['vol_1h']} | {res}")


if __name__ == "__main__":
    main(*sys.argv[1:3])
