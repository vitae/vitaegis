#!/usr/bin/env python3
"""Paper review of Learn, Chart and Analog (owner, Dec 24): all three left real money and run on the $100 paper account under their
Dec 24 settings. Counts each rule's settled paper bets since then and gives a verdict at 100 (Analog at 30). Reads trades only; changes nothing.
  python3 rule_review.py history.jsonl
"""
import json, sys

START = 1798137000  # Dec 24 18:30 UTC, after the restart that installed the settings
RULES = (("learn", "0.6+ sigmas ahead, 70-79c", 100), ("chart", "50-59c or 80-89c, calm market; also real money since Dec 24 (paper bets counted here)", 100), ("analog", "1.0+ sigmas ahead, unchanged; on the Risk account since Dec 27", 30))


def main(src):
    rows = {}
    for line in open(src):
        try:
            r = json.loads(line)
        except ValueError:
            continue
        cid = r.get("client_order_id") or ""
        for rule, _, _ in RULES:
            if cid.startswith((f"sim-{rule}-", f"risk-{rule}-")) and (r.get("placed_ts") or 0) >= START:
                rows[cid] = (rule, r)
    print("Paper only, $100 a bet, counted from Dec 24 08:30 HST. Verdict at 100 settled bets for Learn and Chart, 30 for Analog. No trade is changed.")
    print("rule | settings | settled | won-lost | win% | avg price (win% needed) | profit after fees | open | verdict")
    for rule, what, TARGET in RULES:
        v = [r for k, r in rows.values() if k == rule]
        done = [r for r in v if r.get("result") is not None and r.get("pnl") is not None]
        n = len(done)
        w = sum(r["result"] == r["side"] for r in done)
        pnl = sum(float(r["pnl"]) for r in done)
        price = sum(float(r["price"]) for r in done) / n if n else 0.0
        if n < TARGET:
            verdict = f"too early ({n} of {TARGET})"
        else:
            verdict = ("PROFITABLE" if pnl > 0 else "NOT PROFITABLE") + f" over {n} bets; the owner decides what happens next"
        rate = f"{100 * w / n:.0f}%" if n else "-"
        print(f"{rule} | {what} | {n} | {w}-{n - w} | {rate} | {100 * price:.0f}c | ${pnl:+.2f} | {len(v) - n} | {verdict}")


if __name__ == "__main__":
    main(sys.argv[1])
