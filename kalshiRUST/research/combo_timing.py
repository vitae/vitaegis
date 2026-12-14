"""When to enter the best-8 combo: for the last 7 days of settled 15-minute windows, each market's favourite at every
minute left (14..1), and how often all 8 legs landed versus what the legs' asks multiplied cost. Public Kalshi data
only (markets + one-minute candles). Run on the VPS: python3 combo_timing.py [days]. Prints one table."""
import json, sys, time, urllib.request
from collections import defaultdict

BASE = "https://api.elections.kalshi.com/trade-api/v2"
SERIES = {"ETH": "KXETH15M", "SOL": "KXSOL15M", "XRP": "KXXRP15M", "DOGE": "KXDOGE15M", "BNB": "KXBNB15M",
          "HYPE": "KXHYPE15M", "ZEC": "KXZEC15M", "NEAR": "KXNEAR15M", "GOLD": "KXGOLD15M", "SILVER": "KXSILVER15M",
          "COPPER": "KXCOPPER15M", "PLATINUM": "KXPLATINUM15M"}
# 7-day ranking at 2 min left (kalshirust_combo_pick_stats, Dec 14 23:00 UTC), BTC and oil left out.
RANK = ["PLATINUM", "ZEC", "DOGE", "NEAR", "XRP", "HYPE", "SILVER", "BNB", "COPPER", "ETH", "SOL", "GOLD"]


def get(path):
    for i in range(5):
        try:
            with urllib.request.urlopen(BASE + path, timeout=20) as r:
                return json.load(r)
        except Exception as e:  # noqa: BLE001
            time.sleep(1 + i * 2)
    return {}


def f(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def main():
    days = int(sys.argv[1]) if len(sys.argv) > 1 else 7
    now = int(time.time())
    since = now - days * 86400
    windows = defaultdict(dict)
    for name, s in SERIES.items():
        cursor = ""
        for _ in range(20):
            v = get(f"/markets?series_ticker={s}&status=settled&min_close_ts={since}&limit=1000" + (f"&cursor={cursor}" if cursor else ""))
            for m in v.get("markets", []):
                if m.get("result") not in ("yes", "no") or not m.get("floor_strike"):
                    continue
                c = int(time.mktime(time.strptime(m["close_time"][:19], "%Y-%m-%dT%H:%M:%S"))) - time.timezone
                windows[c][name] = (m["ticker"], m["result"])
            cursor = v.get("cursor") or ""
            if not cursor:
                break
            time.sleep(0.15)
    mins = list(range(14, 0, -1))
    stats = {m: [0, 0, 0.0, 0.0] for m in mins}  # windows, all right, sum price, sum mid-product
    strict = {m: [0, 0, 0.0] for m in mins}  # only when every leg's favourite is 85c+ mid
    for close in sorted(windows):
        legs = windows[close]
        best = [n for n in RANK if n in legs][:8]
        if len(best) < 8:
            continue
        tick = {legs[n][0]: n for n in best}
        v = get(f"/markets/candlesticks?market_tickers={','.join(tick)}&start_ts={close - 900}&end_ts={close}&period_interval=1")
        candles = {mk["market_ticker"]: mk.get("candlesticks", []) for mk in v.get("markets", [])}
        for m in mins:
            t_dec = close - 60 * m
            ok, right, price, mid, minp = True, True, 1.0, 1.0, 1.0
            for t, n in tick.items():
                cs = [c for c in candles.get(t, []) if c.get("end_period_ts", 0) <= t_dec]
                pick = None
                for c in reversed(cs):
                    b, a = f(c.get("yes_bid", {}).get("close_dollars")), f(c.get("yes_ask", {}).get("close_dollars"))
                    if b is not None and a is not None and 0 < b <= a < 1:
                        pick = (b, a)
                        break
                if not pick:
                    ok = False
                    break
                b, a = pick
                yes = (b + a) / 2 >= 0.5
                p = (b + a) / 2 if yes else 1 - (b + a) / 2
                price *= a if yes else 1 - b
                mid *= p
                minp = min(minp, p)
                right &= (legs[n][1] == "yes") == yes
            if not ok:
                continue
            st = stats[m]
            st[0] += 1; st[1] += right; st[2] += price; st[3] += mid
            if minp >= 0.85:
                sr = strict[m]
                sr[0] += 1; sr[1] += right; sr[2] += price
        time.sleep(0.12)
    print(f"best 8 (no BTC, no oil), {days} days, favourite of each leg at each minute left; price = legs' asks multiplied")
    print("min_left windows all8_right% avg_price avg_mid_product profit_per_$1 | every_leg_85c+: windows right% avg_price profit_per_$1")
    for m in mins:
        w, r, p, mp = stats[m]
        sw, sr_, sp = strict[m]
        line = f"{m:>3} {w:>6} {100*r/w if w else 0:6.1f}% {p/w if w else 0:6.3f} {mp/w if w else 0:6.3f} {(r/p - 1) if p else 0:+6.3f}"
        line += f" | {sw:>5} {100*sr_/sw if sw else 0:6.1f}% {sp/sw if sw else 0:6.3f} {(sr_/sp - 1) if sp else 0:+6.3f}"
        print(line)


if __name__ == "__main__":
    main()
