#!/usr/bin/env python3
"""Reads lag_log.jsonl, written by the bot when Coinbase BTC jumps, and reports whether the Kalshi
quote trails the jump long enough to trade.

  python3 lag_study.py [lag_log.jsonl]

For each jump it buys the side the jump favours at the ask quoted at the jump, pays the taker fee,
and values it at the bid at each later mark. A positive average at 2 to 5 seconds, over a few hundred
jumps, is an edge; a negative one means the book had already moved.
"""
import sys, json, collections

def main():
    path = sys.argv[1] if len(sys.argv) > 1 else 'lag_log.jsonl'
    events = []
    for line in open(path):
        try: events.append(json.loads(line))
        except Exception: pass
    if not events:
        print('no events'); return
    marks = collections.defaultdict(list)
    unmoved = collections.Counter()
    for e in events:
        up = e['move'] > 0
        cost = e['ask'] if up else 1 - e['bid']
        fee = 0.07 * cost * (1 - cost)
        for i, s in enumerate(e['samples']):
            value = s['bid'] if up else 1 - s['ask']
            marks[i].append((value - cost - fee) * 100)
            if (s['bid'], s['ask']) == (e['bid'], e['ask']): unmoved[i] += 1
    n = len(events)
    print(f"{n} jumps of ${min(abs(e['move']) for e in events):.0f} or more, book {sum(e['book_age_ms'] for e in events) / n:.0f} ms old on average at the jump")
    print('after      quote unchanged   profit per contract, bought at the jump and sold at the bid')
    for i in sorted(marks):
        ms = sorted(s['ms'] for e in events for s in e['samples'][i:i + 1])
        v = marks[i]
        mean = sum(v) / len(v)
        se = (sum((x - mean) ** 2 for x in v) / max(len(v) - 1, 1) / len(v)) ** 0.5
        print(f"{ms[len(ms) // 2]:>5} ms   {100 * unmoved[i] / n:>6.1f}%          {mean:+.2f}c  (+/- {1.96 * se:.2f}c)")

if __name__ == '__main__':
    main()
