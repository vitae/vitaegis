#!/usr/bin/env python3
"""Hourly tuner for the KXBTC15M bot.

Re-scores the live rules on the bot's own recent quotes and its settled live trades, then writes
adaptive.json, which the bot reads before every window. It switches a rule off or on, moves the early
favourite's skipped hours and reports the favourite's measured win rate, which the bot trades and sizes on.
It never invents a rule.

  journalctl -u kalshi-bot -o short-unix --since "-30 days" | python3 tuner.py DATA_DIR
"""
import sys, re, json, math, time, bisect, collections, datetime as dt

DAYS = 30               # quotes scored
STAKE = 5.0
BLOCK_MIN_TRADES = 25   # replay trades a 6-hour block needs before its default can change
BLOCK_OFF_LOSSES = 2    # a block goes off on this many losses and a loss paying 1c more
RULE_MIN_TRADES = 30    # replay trades a rule needs before it can be switched off
LIVE_DAYS = 14          # live trades counted
LIVE_MIN_FAV = 30
LIVE_MIN_SHARP = 20
LIVE_MIN_DIP = 15
LIVE_MIN_CHART = 15
SHARP_REMOVED = True    # the owner removed the sharp rise rule on Dec 5 2026; it is still scored for the record
FAV_DEFAULT_OFF = {12}  # 12:00-18:00 UTC

RX = re.compile(r'^(\d+\.\d+) \S+ \S+ \[TICK\] (\S+) \| (\d+)s left \| spot ([\d.]+) vs strike ([\d.]+) .*? \| yes (\S+)c/(\S+)c')

def pnl(price_c, win):
    p = price_c / 100.0
    if not 0 < p < 1: return 0.0
    n = math.floor(STAKE / p)
    fee = math.ceil(0.07 * n * p * (1 - p) * 100 - 1e-9) / 100
    return (n * (1 - p) - fee) if win else (-n * p - fee)

SPOTS = []              # (time, BTC spot) from every tick, for the chart rule's volatility

def load_windows(lines, calib_path, now):
    W = {}
    for line in lines:
        m = RX.match(line)
        if not m: continue
        ts, tk, secs, spot, strike, yb, ya = m.groups()
        ts = float(ts); secs = int(secs)
        if ts < now - DAYS * 86400: continue
        SPOTS.append((ts, float(spot)))
        if yb == '-' or ya == '-': continue
        w = W.setdefault(tk, {'close': round((ts + secs) / 900) * 900, 'ticks': [], 'full': []})
        w['strike'] = float(strike)
        w['ticks'].append((secs, int(yb), int(ya)))
        w['full'].append((secs, int(yb), int(ya), float(spot), ts))
    out = {}
    try:
        for line in open(calib_path):
            try: j = json.loads(line)
            except Exception: continue
            out[j['ticker']] = j['settled'] >= j['strike']
    except OSError: pass
    byclose = {w['close']: w for w in W.values()}
    L = []
    for tk, w in W.items():
        nxt = byclose.get(w['close'] + 900)
        if tk in out: w['yes'] = out[tk]
        elif nxt: w['yes'] = nxt['strike'] >= w['strike']
        else: continue
        if len(w['ticks']) >= 20: L.append(w)
    L.sort(key=lambda w: w['close'])
    return L, byclose

def fav_trades(L):
    tr = []
    for w in L:
        hour = dt.datetime.fromtimestamp(w['close'] - 900, dt.timezone.utc).hour
        for secs, yb, ya in w['ticks']:
            if secs < 480: continue
            hit = None
            lo = 93 if secs > 600 else 95
            if lo <= ya <= 98: hit = ('yes', ya)
            elif lo <= 100 - yb <= 98: hit = ('no', 100 - yb)
            if hit:
                win = w['yes'] if hit[0] == 'yes' else not w['yes']
                tr.append({'block': hour // 6 * 6, 'win': win, 'pnl': pnl(hit[1], win), 'pnl1': pnl(min(hit[1] + 1, 99), win)})
                break
    return tr

def dip_trades(L):
    tr = []
    for w in L:
        tks = sorted(w['ticks'], reverse=True)
        for i, (secs, yb, ya) in enumerate(tks):
            if secs < 180: break
            if 70 <= ya <= 75: side, px = 'yes', ya
            elif 70 <= 100 - yb <= 75: side, px = 'no', 100 - yb
            else: continue
            prev = [(a2 if side == 'yes' else 100 - b2) for s2, b2, a2 in tks[:i] if 45 <= s2 - secs <= 90]
            if prev and prev[-1] - px >= 1:
                win = w['yes'] if side == 'yes' else not w['yes']
                tr.append({'win': win, 'pnl': pnl(px, win), 'pnl1': pnl(min(px + 1, 99), win)})
            break
    return tr

def chart_trades(L):
    """First tick with 8+ minutes left where a side asks 50c to 89c and the walk rates it 10c+ above the ask."""
    sp = sorted(SPOTS); st = [s[0] for s in sp]
    def spot_at(ts):
        i = bisect.bisect_right(st, ts) - 1
        return sp[i][1] if i >= 0 and ts - st[i] < 120 else None
    cache = {}
    def vol(ts):
        k = int(ts // 30)
        if k not in cache:
            r, p = [], None
            for j in range(60, 0, -1):
                s = spot_at(ts - j * 60)
                if s and p: r.append(math.log(s / p))
                p = s
            cache[k] = math.sqrt(sum(x * x for x in r) / len(r) / 60) if len(r) >= 30 else None
        return cache[k]
    tr = []
    for w in L:
        for secs, yb, ya, spot, ts in w.get('full', ()):
            if secs < 480 or spot <= 0 or w['strike'] <= 0: continue
            v = vol(ts)
            if not v: continue
            pu = 50 * (1 + math.erf(math.log(spot / w['strike']) / (v * math.sqrt(secs)) / math.sqrt(2)))
            if 50 <= ya <= 89 and pu - ya >= 10: side, px = 'yes', ya
            elif 50 <= 100 - yb <= 89 and yb - pu >= 10: side, px = 'no', 100 - yb
            else: continue
            win = w['yes'] if side == 'yes' else not w['yes']
            tr.append({'win': win, 'pnl': pnl(px, win), 'pnl1': pnl(min(px + 1, 99), win)})
            break
    return tr

def sharp_trades(L, byclose):
    def at(w, target):
        c = [t for t in w['ticks'] if target - 15 < t[0] <= target]
        return c[0] if c else None
    mid = lambda t: (t[1] + t[2]) / 2
    tr = []
    for w in L:
        prev = byclose.get(w['close'] - 3600)
        if not prev: continue
        hour_move = w['strike'] - prev['strike']
        if abs(hour_move) / w['strike'] >= 0.004: continue
        for target in (300, 240, 180, 60):
            now_, before, half = at(w, target), at(w, target + 60), at(w, target + 30)
            if not now_ or not before: continue
            rise = mid(now_) - mid(before); done = False
            for side, r in (('yes', rise), ('no', -rise)):
                if r < 25 or (side == 'yes') != (hour_move > 0): continue
                ask = now_[2] if side == 'yes' else 100 - now_[1]
                if not (30 <= ask <= 49 or 66 <= ask <= 82): continue
                if half and (mid(now_) - mid(half)) * (1 if side == 'yes' else -1) <= -1: continue
                win = w['yes'] if side == 'yes' else not w['yes']
                tr.append({'win': win, 'pnl': pnl(ask, win), 'pnl1': pnl(min(ask + 1, 99), win)}); done = True; break
            if done: break
    return tr

def live_trades(path, now):
    fav, sharp, dip, chart = [], [], [], []
    try:
        for line in open(path):
            try: t = json.loads(line)
            except Exception: continue
            if t.get('source', 'bot') != 'bot' or not str(t.get('mode', '')).startswith('LIVE') or t.get('pnl') is None: continue
            if t.get('placed_ts', 0) < now - LIVE_DAYS * 86400: continue
            note = t.get('note', '')
            if 'early favourite' in note: fav.append(t['pnl'])
            elif 'sharp-rise' in note: sharp.append(t['pnl'])
            elif 'dip rule' in note: dip.append(t['pnl'])
            elif 'chart rule' in note: chart.append(t['pnl'])
    except OSError: pass
    return fav, sharp, dip, chart

def wilson_lower(wins, n, z=1.645):
    """Lower bound of the win rate, 95% one-sided."""
    if n == 0: return 0.0
    p = wins / n
    return (p + z * z / (2 * n) - z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / (1 + z * z / n)

def stat(tr):
    n = len(tr)
    return {'n': n, 'wins': sum(t['win'] for t in tr), 'pnl': round(sum(t['pnl'] for t in tr), 2), 'pnl1': round(sum(t['pnl1'] for t in tr), 2)}

def decide(L, byclose, live_fav, live_sharp, live_dip=(), live_chart=()):
    reasons = []
    fav = fav_trades(L)
    skip, blocks = [], {}
    for b in (0, 6, 12, 18):
        s = stat([t for t in fav if t['block'] == b]); blocks[str(b)] = s
        on = b not in FAV_DEFAULT_OFF
        if s['n'] >= BLOCK_MIN_TRADES:
            on = not (s['n'] - s['wins'] >= BLOCK_OFF_LOSSES and s['pnl1'] < 0)
        if not on: skip += list(range(b, b + 6))
        reasons.append(f"favourite {b:02d}-{b+6:02d} UTC {'on' if on else 'off'}: {s['n']} trades, {s['wins']} wins, ${s['pnl1']:+.2f} paying 1c more")
    kept = stat([t for t in fav if t['block'] not in {h // 6 * 6 for h in skip}])
    fav_lower = wilson_lower(kept['wins'], kept['n'])
    reasons.append(f"favourite measured win rate: {kept['wins']} of {kept['n']} replay trades, at least {fav_lower * 100:.1f}%; it bids only where that beats the price plus a fee")
    fav_on = True
    if kept['n'] >= RULE_MIN_TRADES and kept['pnl1'] < 0:
        fav_on = False; reasons.append(f"favourite off: its kept hours lost ${-kept['pnl1']:.2f} over {kept['n']} replay trades")
    if len(live_fav) >= LIVE_MIN_FAV and sum(live_fav) < 0:
        fav_on = False; reasons.append(f"favourite off: {len(live_fav)} live trades in {LIVE_DAYS} days lost ${-sum(live_fav):.2f}")
    sharp = stat(sharp_trades(L, byclose))
    sharp_on = True
    if sharp['n'] >= RULE_MIN_TRADES and sharp['pnl1'] < 0:
        sharp_on = False
    if len(live_sharp) >= LIVE_MIN_SHARP and sum(live_sharp) < 0:
        sharp_on = False; reasons.append(f"sharp rise off: {len(live_sharp)} live trades in {LIVE_DAYS} days lost ${-sum(live_sharp):.2f}")
    if SHARP_REMOVED: sharp_on = False
    reasons.append(f"sharp rise {'removed by the owner' if SHARP_REMOVED else 'on' if sharp_on else 'off'}: {sharp['n']} replay trades, {sharp['wins']} wins, ${sharp['pnl1']:+.2f} paying 1c more")
    dip = stat(dip_trades(L))
    dip_on = True
    if dip['n'] >= RULE_MIN_TRADES and dip['pnl1'] < 0:
        dip_on = False
    if len(live_dip) >= LIVE_MIN_DIP and sum(live_dip) < 0:
        dip_on = False; reasons.append(f"dip off: {len(live_dip)} live trades in {LIVE_DAYS} days lost ${-sum(live_dip):.2f}")
    reasons.append(f"dip {'on' if dip_on else 'off'}: {dip['n']} replay trades, {dip['wins']} wins, ${dip['pnl1']:+.2f} paying 1c more")
    chart = stat(chart_trades(L))
    chart_on = True
    if chart['n'] >= RULE_MIN_TRADES and chart['pnl1'] < 0:
        chart_on = False
    if len(live_chart) >= LIVE_MIN_CHART and sum(live_chart) < 0:
        chart_on = False; reasons.append(f"chart off: {len(live_chart)} live trades in {LIVE_DAYS} days lost ${-sum(live_chart):.2f}")
    reasons.append(f"chart {'on' if chart_on else 'off'}: {chart['n']} replay trades, {chart['wins']} wins, ${chart['pnl1']:+.2f} paying 1c more")
    return {'fav_enabled': fav_on, 'fav_n': kept['n'], 'fav_p_win': round(kept['wins'] / kept['n'], 4) if kept['n'] else None, 'fav_p_win_lower': round(fav_lower, 4), 'fav_skip_hours': sorted(skip), 'sharp_enabled': sharp_on, 'dip_enabled': dip_on, 'chart_enabled': chart_on, 'reasons': reasons,
            'stats': {'windows': len(L), 'fav_blocks': blocks, 'fav_kept': kept, 'sharp': sharp, 'dip': dip, 'chart': chart, 'live_chart': {'n': len(live_chart), 'pnl': round(sum(live_chart), 2)}, 'live_dip': {'n': len(live_dip), 'pnl': round(sum(live_dip), 2)},
                      'live_fav': {'n': len(live_fav), 'pnl': round(sum(live_fav), 2)}, 'live_sharp': {'n': len(live_sharp), 'pnl': round(sum(live_sharp), 2)}}}

def main():
    d = sys.argv[1] if len(sys.argv) > 1 else '.'
    now = time.time()
    L, byclose = load_windows(sys.stdin, d + '/settle_calib.jsonl', now)
    live_fav, live_sharp, live_dip, live_chart = live_trades(d + '/trades.jsonl', now)
    out = decide(L, byclose, live_fav, live_sharp, live_dip, live_chart)
    out['generated_ts'] = int(now)
    tmp = d + '/adaptive.json.tmp'
    with open(tmp, 'w') as f: json.dump(out, f, indent=1)
    import os; os.replace(tmp, d + '/adaptive.json')
    print(f"[TUNER] {len(L)} windows | favourite {'ON' if out['fav_enabled'] else 'OFF'}, skipping hours {out['fav_skip_hours']} | sharp rise {'ON' if out['sharp_enabled'] else 'OFF'} | dip {'ON' if out['dip_enabled'] else 'OFF'} | chart {'ON' if out['chart_enabled'] else 'OFF'}")
    for r in out['reasons']: print("[TUNER]  ", r)

if __name__ == '__main__':
    main()
